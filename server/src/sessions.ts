import { randomInt } from "node:crypto";
import { config } from "./config.js";
import { hhmmss, logStop } from "./log.js";
import { loadPairings, savePairings, type PairingRecord } from "./pairings.js";

/*
 * PRIVACY: location state (coordinates, accuracy, heading, update times) lives in
 * memory only, on purpose. Restarting the server forgets every coordinate.
 * Only pairings (code <-> friend chat) are persisted, via pairings.ts, so a dev
 * restart does not unpair the friend. Never add location fields to that file.
 */

/** Telegram's special live_period meaning "can be edited indefinitely" (Bot API: 0x7FFFFFFF). */
export const LIVE_PERIOD_INDEFINITE = 0x7fffffff;

/** A fix is "good" if its accuracy is at most this many metres, or unknown. */
export const GOOD_FIX_MAX_ACCURACY_M = 50;
/** A weak fix does not replace a good fix younger than this. */
export const HOLD_GOOD_FIX_SECONDS = 120;

const MAX_SESSIONS = 1000;
const CODE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

export interface LiveLocation {
  lat: number;
  lon: number;
  accuracy: number | null;
  heading: number | null;
  /** When the live period ends, in ms since epoch. null = indefinite. */
  liveUntil: number | null;
  /** Telegram time of these coordinates (ms): edit_date, else date. */
  fixAt: number;
}

export interface Fix {
  messageId: number;
  /** Telegram time of the fix (ms): edit_date if present, otherwise date. Not arrival time. */
  at: number;
  lat: number;
  lon: number;
  accuracy: number | null;
  heading: number | null;
  liveUntil: number | null;
}

export interface Session {
  code: string;
  wearerName: string;
  friendChatId: number | null;
  friendName: string | null;
  /** When the friend paired (ms). Persisted. */
  pairedAt: number | null;
  /** Message id of the friend's current live-location message. Memory only. */
  liveMessageId: number | null;
  location: LiveLocation | null;
  stopped: boolean;
  /** Telegram time of the latest update, even a held weak or expired one (ms). Memory only. */
  lastHeardAt: number | null;
  /** Latest plain text from the friend. Memory only, never persisted; expires after 10 min. */
  lastFriendMessage: FriendMessage | null;
  /** Name of the friend who sent /stop, until someone pairs again (status "friend_left"). Memory only. */
  leftFriendName: string | null;
}

export interface FriendMessage {
  text: string;
  /** Telegram date of the message (ms). */
  at: number;
  messageId: number;
}

/** Friend messages are shown for at most this long after they were sent. */
export const FRIEND_MESSAGE_TTL_MS = 10 * 60 * 1000;
export const FRIEND_MESSAGE_MAX_CHARS = 80;

export type Status =
  | "unknown_code"
  | "waiting_for_friend"
  | "waiting_for_location"
  | "live"
  | "stale"
  | "stopped"
  | "friend_left";

const sessionsByCode = new Map<string, Session>();
const codeByFriendChat = new Map<number, string>();

function blankSession(code: string, wearerName: string): Session {
  return {
    code,
    wearerName,
    friendChatId: null,
    friendName: null,
    pairedAt: null,
    liveMessageId: null,
    location: null,
    stopped: false,
    lastHeardAt: null,
    lastFriendMessage: null,
    leftFriendName: null,
  };
}

function clearLocation(session: Session): void {
  session.liveMessageId = null;
  session.location = null;
  session.stopped = false;
  session.lastHeardAt = null;
}

/** Write every paired session to disk (pairing fields only). */
function persist(): void {
  const records: PairingRecord[] = [];
  for (const s of sessionsByCode.values()) {
    if (s.friendChatId === null) continue;
    records.push({
      code: s.code,
      wearerName: s.wearerName,
      friendChatId: s.friendChatId,
      friendName: s.friendName ?? "Friend",
      pairedAt: new Date(s.pairedAt ?? Date.now()).toISOString(),
    });
  }
  savePairings(records);
}

/** Startup: rebuild paired sessions from the pairings file. Returns how many were loaded. */
export function restorePairings(): number {
  const records = loadPairings();
  for (const r of records) {
    const session = blankSession(r.code, r.wearerName);
    session.friendChatId = r.friendChatId;
    session.friendName = r.friendName;
    const pairedAt = Date.parse(r.pairedAt);
    session.pairedAt = Number.isNaN(pairedAt) ? Date.now() : pairedAt;
    sessionsByCode.set(r.code, session);
    codeByFriendChat.set(r.friendChatId, r.code);
  }
  return records.length;
}

function newCode(): string {
  for (;;) {
    let code = "";
    for (let i = 0; i < 6; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    if (!sessionsByCode.has(code)) return code;
  }
}

/** Create a new unpaired session. Returns null if the in-memory cap is reached. */
export function createSession(wearerName: string): Session | null {
  if (sessionsByCode.size >= MAX_SESSIONS) return null;
  const session = blankSession(newCode(), wearerName);
  sessionsByCode.set(session.code, session);
  return session;
}

/** The startup dev session: reuse a persisted pairing for this code if there is one. */
export function ensureDevSession(code: string, wearerName: string): Session {
  const existing = sessionsByCode.get(code);
  if (existing) {
    if (existing.wearerName !== wearerName) {
      existing.wearerName = wearerName;
      persist();
    }
    return existing;
  }
  const session = blankSession(code, wearerName);
  sessionsByCode.set(code, session);
  return session;
}

export function getSession(code: string): Session | undefined {
  return sessionsByCode.get(code.trim().toUpperCase());
}

export function getSessionByFriendChat(chatId: number): Session | undefined {
  const code = codeByFriendChat.get(chatId);
  return code ? sessionsByCode.get(code) : undefined;
}

export function allSessions(): IterableIterator<Session> {
  return sessionsByCode.values();
}

function detachFriend(session: Session): void {
  if (session.friendChatId !== null) codeByFriendChat.delete(session.friendChatId);
  session.friendChatId = null;
  session.friendName = null;
  session.pairedAt = null;
  session.lastFriendMessage = null;
  clearLocation(session);
}

/** Bind a Telegram chat as the friend of a session. A chat is the friend of at most one session. */
export function pairFriend(session: Session, chatId: number, friendName: string): void {
  const previous = getSessionByFriendChat(chatId);
  if (previous && previous !== session) detachFriend(previous);
  if (session.friendChatId !== chatId) detachFriend(session);
  session.friendChatId = chatId;
  session.friendName = friendName;
  session.pairedAt = Date.now();
  session.leftFriendName = null;
  codeByFriendChat.set(chatId, session.code);
  persist();
}

/** Remove a pairing from memory and from the file, and clear any stored location. */
export function unpairFriend(session: Session): void {
  const name = session.friendName;
  detachFriend(session);
  session.leftFriendName = name ?? "Friend"; // status "friend_left" until someone pairs again
  persist();
}

/** Normalise friend text for the glasses: trimmed, whitespace collapsed, max 80 chars with an ellipsis. */
export function cleanFriendText(text: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length <= FRIEND_MESSAGE_MAX_CHARS ? t : `${t.slice(0, FRIEND_MESSAGE_MAX_CHARS - 1).trimEnd()}…`;
}

/** Keep the friend's latest text (memory only). Returns false if it was empty after cleaning. */
export function recordFriendMessage(session: Session, text: string, at: number, messageId: number): boolean {
  const clean = cleanFriendText(text);
  if (!clean) return false;
  session.lastFriendMessage = { text: clean, at, messageId };
  return true;
}

/** The friend's message if still within its 10 minutes; drops it otherwise. */
export function currentFriendMessage(session: Session, now = Date.now()): FriendMessage | null {
  const m = session.lastFriendMessage;
  if (m && now - m.at > FRIEND_MESSAGE_TTL_MS) session.lastFriendMessage = null;
  return session.lastFriendMessage;
}

/** Stop sharing: wipe coordinates, keep only the "stopped" status (and the last update time). */
export function markStopped(session: Session): void {
  session.location = null;
  session.liveMessageId = null;
  session.stopped = true;
}

/** Stop signal (b): the live period end time has passed. Returns true if it just stopped. */
export function expireIfEnded(session: Session, now = Date.now()): boolean {
  const until = session.location?.liveUntil;
  if (until == null || now < until) return false;
  logStop("b", session.friendName ?? "?", `live period ended at ${hhmmss(until)}`);
  markStopped(session);
  return true;
}

export function isGoodAccuracy(accuracy: number | null): boolean {
  return accuracy === null || accuracy <= GOOD_FIX_MAX_ACCURACY_M;
}

export type FixOutcome = "accepted" | "held" | "old" | "expired";

/**
 * Record a live-location update. All times are TELEGRAM times (edit_date/date), never
 * arrival times: after downtime Telegram delivers a backlog all at once.
 * - "old": the fix is older than the latest one we heard; ignored.
 * - "expired": its live period (date + live_period) has already ended; the session is
 *   marked stopped and coordinates cleared (stop signal b, logged here once).
 * - "held": a weak fix (accuracy > 50 m) arrived while we hold a good fix less than 120 s
 *   older than it; we keep the held coordinates and only note that we heard from the friend.
 * - "accepted": the new fix replaces the held one.
 */
export function recordFix(session: Session, fix: Fix, now = Date.now()): FixOutcome {
  if (session.lastHeardAt !== null && fix.at < session.lastHeardAt) return "old";
  session.lastHeardAt = fix.at;

  if (fix.liveUntil !== null && fix.liveUntil <= now) {
    if (!session.stopped || session.location) {
      logStop("b", session.friendName ?? "?", `update from ${hhmmss(fix.at)} arrived after its live period ended at ${hhmmss(fix.liveUntil)}`);
    }
    markStopped(session);
    return "expired";
  }

  session.liveMessageId = fix.messageId;
  session.stopped = false;

  const held = session.location;
  const keepHeld =
    !isGoodAccuracy(fix.accuracy) &&
    held !== null &&
    isGoodAccuracy(held.accuracy) &&
    fix.at - held.fixAt < HOLD_GOOD_FIX_SECONDS * 1000;
  if (keepHeld) {
    held.liveUntil = fix.liveUntil;
    return "held";
  }
  session.location = {
    lat: fix.lat,
    lon: fix.lon,
    accuracy: fix.accuracy,
    heading: fix.heading,
    liveUntil: fix.liveUntil,
    fixAt: fix.at,
  };
  return "accepted";
}

export function secondsSince(ms: number | null, now = Date.now()): number | null {
  return ms === null ? null : Math.max(0, Math.round((now - ms) / 1000));
}

export function statusOf(session: Session | undefined, now = Date.now()): Status {
  if (!session) return "unknown_code";
  if (session.friendChatId === null) return session.leftFriendName ? "friend_left" : "waiting_for_friend";
  if (session.stopped) return "stopped";
  if (!session.location) return "waiting_for_location";
  const age = secondsSince(session.lastHeardAt, now) ?? 0;
  return age > config.staleSeconds ? "stale" : "live";
}
