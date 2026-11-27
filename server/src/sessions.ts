import { config } from "./config.js";
import { generateCode, generateWearerKey, hashKey, normalizeCode } from "./keys.js";
import { hhmmss, logStop, who } from "./log.js";
import { loadSessions, saveSessions, takeLegacyPairings, type StoredSession } from "./store.js";

/*
 * PRIVACY: location state (coordinates, accuracy, heading, update times) and friend
 * messages live in memory only, on purpose. Only sessions and pairings are persisted
 * (see store.ts), and only a HASH of each wearer key. Never add location or message
 * fields to the stored record.
 *
 * SECURITY: the code is public (it is in the friend's link). Wearer endpoints find the
 * session by the secret wearer key, never by the code.
 */

/** Telegram's special live_period meaning "can be edited indefinitely" (Bot API: 0x7FFFFFFF). */
export const LIVE_PERIOD_INDEFINITE = 0x7fffffff;

/** A fix is "good" if its accuracy is at most this many metres, or unknown. */
export const GOOD_FIX_MAX_ACCURACY_M = 50;
/** A weak fix does not replace a good fix younger than this. */
export const HOLD_GOOD_FIX_SECONDS = 120;

const MAX_SESSIONS = 5000;
/** Sessions never paired are deleted after this long. */
export const UNPAIRED_TTL_MS = 24 * 60 * 60 * 1000;
/** Sessions with no activity are deleted after this long. */
export const INACTIVE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** lastActiveAt is written to disk at most this often (state polls every 3 s). */
const ACTIVE_PERSIST_EVERY_MS = 60 * 60 * 1000;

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

export interface FriendMessage {
  text: string;
  /** Telegram date of the message (ms). */
  at: number;
  messageId: number;
}

/** Friend messages are shown for at most this long after they were sent. */
export const FRIEND_MESSAGE_TTL_MS = 10 * 60 * 1000;
export const FRIEND_MESSAGE_MAX_CHARS = 80;

export interface Session {
  code: string;
  wearerName: string;
  keyHash: string;
  createdAt: number;
  lastActiveAt: number;
  firstPairedAt: number | null;
  friendChatId: number | null;
  friendName: string | null;
  pairedAt: number | null;
  // ---- memory only ----
  /** Message id of the friend's current live-location message. */
  liveMessageId: number | null;
  location: LiveLocation | null;
  stopped: boolean;
  /** Telegram time of the latest update, even a held weak or expired one (ms). */
  lastHeardAt: number | null;
  /** Latest plain text from the friend; expires after 10 min. */
  lastFriendMessage: FriendMessage | null;
  /** Name of the friend who sent /stop, until someone pairs again (status "friend_left"). */
  leftFriendName: string | null;
  /** When lastActiveAt was last written to disk. */
  activePersistedAt: number;
}

export type Status =
  | "waiting_for_friend"
  | "waiting_for_location"
  | "live"
  | "stale"
  | "stopped"
  | "friend_left";

const byCode = new Map<string, Session>();
const byKeyHash = new Map<string, Session>();
const codeByFriendChat = new Map<number, string>();

// ---------- Persistence ----------

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
const ms = (s: string | null) => (s === null ? null : Date.parse(s));

function toStored(s: Session): StoredSession {
  return {
    code: s.code,
    wearerName: s.wearerName,
    keyHash: s.keyHash,
    createdAt: new Date(s.createdAt).toISOString(),
    lastActiveAt: new Date(s.lastActiveAt).toISOString(),
    firstPairedAt: iso(s.firstPairedAt),
    friendChatId: s.friendChatId,
    friendName: s.friendName,
    pairedAt: iso(s.pairedAt),
  };
}

/** Write every session to disk (session and pairing fields only). */
function persist(): void {
  const now = Date.now();
  for (const s of byCode.values()) s.activePersistedAt = now;
  saveSessions([...byCode.values()].map(toStored));
}

function blank(code: string, wearerName: string, keyHash: string, now: number): Session {
  return {
    code,
    wearerName,
    keyHash,
    createdAt: now,
    lastActiveAt: now,
    firstPairedAt: null,
    friendChatId: null,
    friendName: null,
    pairedAt: null,
    liveMessageId: null,
    location: null,
    stopped: false,
    lastHeardAt: null,
    lastFriendMessage: null,
    leftFriendName: null,
    activePersistedAt: now,
  };
}

function index(s: Session): void {
  byCode.set(s.code, s);
  byKeyHash.set(s.keyHash, s);
  if (s.friendChatId !== null) codeByFriendChat.set(s.friendChatId, s.code);
}

/** Startup: load sessions from disk (and migrate the old pairings file). Returns how many. */
export function restoreSessions(): number {
  for (const r of loadSessions()) {
    const s = blank(r.code, r.wearerName, r.keyHash, Date.parse(r.createdAt));
    s.lastActiveAt = Date.parse(r.lastActiveAt);
    s.firstPairedAt = ms(r.firstPairedAt);
    s.friendChatId = r.friendChatId;
    s.friendName = r.friendName;
    s.pairedAt = ms(r.pairedAt);
    index(s);
  }
  return byCode.size;
}

/**
 * Old Phase 1-4 pairings had no wearer key, so only a pairing of the dev session code can
 * be carried over (when DEV_SESSION=1). Everything else is discarded; the old file is removed.
 */
export function migrateLegacyPairings(): void {
  const legacy = takeLegacyPairings();
  const dev = config.devSession ? byCode.get(config.devCode) : undefined;
  const match = legacy.find((p) => normalizeCode(p.code) === config.devCode);
  if (dev && match && dev.friendChatId === null) {
    pairFriend(dev, match.friendChatId, match.friendName);
    console.log("MIGRATION dev session pairing carried over");
  }
}

// ---------- Lifecycle ----------

function uniqueCode(): string {
  for (;;) {
    const code = generateCode();
    if (!byCode.has(code)) return code;
  }
}

/** Create a session. Returns the session and its wearer key (shown once), or null if full. */
export function createSession(wearerName: string, now = Date.now()): { session: Session; wearerKey: string } | null {
  if (byCode.size >= MAX_SESSIONS) return null;
  const wearerKey = generateWearerKey();
  const session = blank(uniqueCode(), wearerName, hashKey(wearerKey), now);
  index(session);
  persist();
  return { session, wearerKey };
}

/** The optional development session (DEV_SESSION=1) with a fixed code and wearer key. */
export function ensureDevSession(code: string, wearerName: string, wearerKey: string): Session {
  const keyHash = hashKey(wearerKey);
  let s = byCode.get(code);
  if (s) {
    byKeyHash.delete(s.keyHash);
    s.keyHash = keyHash;
    s.wearerName = wearerName;
    byKeyHash.set(keyHash, s);
  } else {
    s = blank(code, wearerName, keyHash, Date.now());
    index(s);
  }
  persist();
  return s;
}

/** Wearer endpoints: the session for a wearer key, or undefined. */
export function getSessionByKey(wearerKey: string): Session | undefined {
  return byKeyHash.get(hashKey(wearerKey));
}

/** Bot only: the session for a public link code. */
export function getSessionByCode(code: string): Session | undefined {
  return byCode.get(normalizeCode(code));
}

export function getSessionByFriendChat(chatId: number): Session | undefined {
  const code = codeByFriendChat.get(chatId);
  return code ? byCode.get(code) : undefined;
}

export function allSessions(): Session[] {
  return [...byCode.values()];
}

/** Activity: kept in memory, written to disk at most once an hour. */
export function touch(session: Session, now = Date.now()): void {
  session.lastActiveAt = now;
  if (now - session.activePersistedAt > ACTIVE_PERSIST_EVERY_MS) persist();
}

function detachFriend(session: Session): void {
  if (session.friendChatId !== null) codeByFriendChat.delete(session.friendChatId);
  session.friendChatId = null;
  session.friendName = null;
  session.pairedAt = null;
  session.lastFriendMessage = null;
  session.liveMessageId = null;
  session.location = null;
  session.stopped = false;
  session.lastHeardAt = null;
}

export type PairResult = "paired" | "already_paired" | "taken";

/**
 * The first Telegram user to open a link becomes the friend. A different user opening a
 * link that is already paired is refused ("taken"); the same friend reopening it is fine.
 * A chat is the friend of at most one session: pairing elsewhere leaves the old one.
 */
export function pairFriend(session: Session, chatId: number, friendName: string, now = Date.now()): PairResult {
  if (session.friendChatId !== null && session.friendChatId !== chatId) return "taken";
  if (session.friendChatId === chatId) {
    session.friendName = friendName;
    persist();
    return "already_paired";
  }
  const previous = getSessionByFriendChat(chatId);
  if (previous && previous !== session) detachFriend(previous);
  session.friendChatId = chatId;
  session.friendName = friendName;
  session.pairedAt = now;
  session.firstPairedAt ??= now;
  session.leftFriendName = null;
  session.lastActiveAt = now;
  codeByFriendChat.set(chatId, session.code);
  persist();
  return "paired";
}

/** The friend sent /stop: unpaired, status "friend_left" until someone pairs again. */
export function friendLeaves(session: Session): void {
  const name = session.friendName;
  detachFriend(session);
  session.leftFriendName = name ?? "Friend";
  persist();
}

/** The wearer removed the friend: unpaired, the link keeps working for a new friend. */
export function wearerUnpairs(session: Session): void {
  detachFriend(session);
  session.leftFriendName = null;
  persist();
}

/** New code (new link). Unpairs the friend; the old link stops working. */
export function rotateCode(session: Session): string {
  detachFriend(session);
  session.leftFriendName = null;
  byCode.delete(session.code);
  session.code = uniqueCode();
  byCode.set(session.code, session);
  persist();
  return session.code;
}

export function deleteSession(session: Session): void {
  detachFriend(session);
  byCode.delete(session.code);
  byKeyHash.delete(session.keyHash);
  persist();
}

/** Delete sessions never paired after 24 h and sessions inactive for 7 days. Returns the count. */
export function sweepExpiredSessions(now = Date.now()): number {
  let removed = 0;
  for (const s of [...byCode.values()]) {
    const neverPaired = s.firstPairedAt === null && now - s.createdAt > UNPAIRED_TTL_MS;
    const inactive = now - s.lastActiveAt > INACTIVE_TTL_MS;
    if (!neverPaired && !inactive) continue;
    if (s.friendChatId !== null) codeByFriendChat.delete(s.friendChatId);
    byCode.delete(s.code);
    byKeyHash.delete(s.keyHash);
    removed++;
  }
  if (removed) {
    persist();
    console.log(`SESSIONS expired ${removed}`);
  }
  return removed;
}

// ---------- Friend messages ----------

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
  touch(session);
  return true;
}

/** The friend's message if still within its 10 minutes; drops it otherwise. */
export function currentFriendMessage(session: Session, now = Date.now()): FriendMessage | null {
  const m = session.lastFriendMessage;
  if (m && now - m.at > FRIEND_MESSAGE_TTL_MS) session.lastFriendMessage = null;
  return session.lastFriendMessage;
}

// ---------- Locations ----------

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
  logStop("b", who(session.friendName), `live period ended at ${hhmmss(until)}`);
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
  touch(session, now);

  if (fix.liveUntil !== null && fix.liveUntil <= now) {
    if (!session.stopped || session.location) {
      logStop("b", who(session.friendName), `update from ${hhmmss(fix.at)} arrived after its live period ended at ${hhmmss(fix.liveUntil)}`);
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

export function statusOf(session: Session, now = Date.now()): Status {
  if (session.friendChatId === null) return session.leftFriendName ? "friend_left" : "waiting_for_friend";
  if (session.stopped) return "stopped";
  if (!session.location) return "waiting_for_location";
  const age = secondsSince(session.lastHeardAt, now) ?? 0;
  return age > config.staleSeconds ? "stale" : "live";
}
