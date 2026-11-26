import { randomInt } from "node:crypto";
import { hhmmss, logStop } from "./log.js";

/*
 * PRIVACY: all session and location state lives in memory only (plain Maps).
 * Nothing is written to disk or to a database, on purpose. Restarting the
 * server forgets every session and every coordinate. Keep it that way unless
 * there is a deliberate decision to change it.
 */

/** Telegram's special live_period meaning "can be edited indefinitely" (Bot API: 0x7FFFFFFF). */
export const LIVE_PERIOD_INDEFINITE = 0x7fffffff;

/** No update for longer than this means the location is "stale". */
export const STALE_AFTER_SECONDS = 60;

const MAX_SESSIONS = 1000;
const CODE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

export interface LiveLocation {
  lat: number;
  lon: number;
  accuracy: number | null;
  heading: number | null;
  /** When the live period ends, in ms since epoch. null = indefinite. */
  liveUntil: number | null;
}

export interface Session {
  code: string;
  wearerName: string;
  friendChatId: number | null;
  friendName: string | null;
  /** Message id of the friend's current live-location message. */
  liveMessageId: number | null;
  location: LiveLocation | null;
  stopped: boolean;
  /** When we last received a location update (ms). Kept after stop so the API can report it. */
  lastUpdateAt: number | null;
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

function newCode(): string {
  for (;;) {
    let code = "";
    for (let i = 0; i < 6; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    if (!sessionsByCode.has(code)) return code;
  }
}

/** Create a session. Returns null if the in-memory cap is reached. */
export function createSession(wearerName: string, code?: string): Session | null {
  if (sessionsByCode.size >= MAX_SESSIONS) return null;
  const session: Session = {
    code: code ?? newCode(),
    wearerName,
    friendChatId: null,
    friendName: null,
    liveMessageId: null,
    location: null,
    stopped: false,
    lastUpdateAt: null,
  };
  sessionsByCode.set(session.code, session);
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

/** Bind a Telegram chat as the friend of a session. Re-pairing replaces the previous friend. */
export function pairFriend(session: Session, chatId: number, friendName: string): void {
  if (session.friendChatId !== null) codeByFriendChat.delete(session.friendChatId);
  session.friendChatId = chatId;
  session.friendName = friendName;
  session.liveMessageId = null;
  session.location = null;
  session.stopped = false;
  session.lastUpdateAt = null;
  codeByFriendChat.set(chatId, session.code);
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

export function secondsSince(ms: number | null, now = Date.now()): number | null {
  return ms === null ? null : Math.max(0, Math.round((now - ms) / 1000));
}

export function statusOf(session: Session | undefined, now = Date.now()): Status {
  if (!session) return "unknown_code";
  if (session.friendChatId === null) return "waiting_for_friend";
  if (session.stopped) return "stopped";
  if (!session.location) return "waiting_for_location";
  const age = secondsSince(session.lastUpdateAt, now) ?? 0;
  return age > STALE_AFTER_SECONDS ? "stale" : "live";
}
