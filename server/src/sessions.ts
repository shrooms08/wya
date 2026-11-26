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
  /** When these coordinates were received (ms). */
  receivedAt: number;
}

export interface Fix {
  messageId: number;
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
  /** When any location update last arrived, even a rejected weak one (ms). Memory only. */
  lastHeardAt: number | null;
}

export type Status =
  | "unknown_code"
  | "waiting_for_friend"
  | "waiting_for_location"
  | "live"
  | "stale"
  | "stopped";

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
  codeByFriendChat.set(chatId, session.code);
  persist();
}

/** Remove a pairing from memory and from the file, and clear any stored location. */
export function unpairFriend(session: Session): void {
  detachFriend(session);
  persist();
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

/**
 * Record a live-location update. A weak fix (accuracy > 50 m) does not replace a good
 * fix that is less than 120 s old: we keep the held coordinates and only note that we
 * heard from the friend. Otherwise the new fix is accepted.
 */
export function recordFix(session: Session, fix: Fix, now = Date.now()): "accepted" | "held" {
  session.lastHeardAt = now;
  session.liveMessageId = fix.messageId;
  session.stopped = false;

  const held = session.location;
  const keepHeld =
    !isGoodAccuracy(fix.accuracy) &&
    held !== null &&
    isGoodAccuracy(held.accuracy) &&
    now - held.receivedAt < HOLD_GOOD_FIX_SECONDS * 1000;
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
    receivedAt: now,
  };
  return "accepted";
}

export function secondsSince(ms: number | null, now = Date.now()): number | null {
  return ms === null ? null : Math.max(0, Math.round((now - ms) / 1000));
}

export function statusOf(session: Session | undefined, now = Date.now()): Status {
  if (!session) return "unknown_code";
  if (session.friendChatId === null) return "waiting_for_friend";
  if (session.stopped) return "stopped";
  if (!session.location) return "waiting_for_location";
  const age = secondsSince(session.lastHeardAt, now) ?? 0;
  return age > config.staleSeconds ? "stale" : "live";
}
