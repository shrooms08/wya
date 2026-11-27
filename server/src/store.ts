import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.js";

/*
 * PRIVACY RULE: this file persists SESSIONS ONLY: the public code, the wearer's name, the
 * SHA-256 HASH of the wearer key (never the key), timestamps, and the pairing (friend's
 * Telegram chat id and first name). NEVER write locations, accuracy, heading, location
 * times or friend messages to disk; they live in memory only (see sessions.ts).
 * StoredSession is the complete whitelist of what may be written.
 */
export interface StoredSession {
  code: string;
  wearerName: string;
  keyHash: string;
  createdAt: string;
  lastActiveAt: string;
  /** Set the first time any friend pairs; never cleared (unpaired-for-24h cleanup). */
  firstPairedAt: string | null;
  friendChatId: number | null;
  friendName: string | null;
  pairedAt: string | null;
}

/** Old (Phase 1-4) pairing record, only read once for migration. */
export interface LegacyPairing {
  code: string;
  friendChatId: number;
  friendName: string;
  pairedAt: string;
}

const file = () => join(config.dataDir, "sessions.json");
const legacyFile = () => join(config.dataDir, "pairings.json");

const isIso = (v: unknown) => typeof v === "string" && !Number.isNaN(Date.parse(v));
const isNullableIso = (v: unknown) => v === null || isIso(v);

function isStored(r: unknown): r is StoredSession {
  const x = r as Partial<StoredSession> | null;
  return (
    !!x &&
    typeof x.code === "string" &&
    typeof x.wearerName === "string" &&
    typeof x.keyHash === "string" &&
    /^[0-9a-f]{64}$/.test(x.keyHash) &&
    isIso(x.createdAt) &&
    isIso(x.lastActiveAt) &&
    isNullableIso(x.firstPairedAt ?? null) &&
    (x.friendChatId === null || typeof x.friendChatId === "number") &&
    (x.friendName === null || typeof x.friendName === "string") &&
    isNullableIso(x.pairedAt)
  );
}

/** Read sessions. Missing or unreadable file -> empty list plus one log line. Never throws. */
export function loadSessions(): StoredSession[] {
  let raw: string;
  try {
    raw = readFileSync(file(), "utf8");
  } catch {
    console.log("SESSIONS loaded 0 (no sessions file yet)");
    return [];
  }
  try {
    const parsed = JSON.parse(raw) as { sessions?: unknown };
    const list = Array.isArray(parsed.sessions) ? parsed.sessions.filter(isStored) : [];
    console.log(`SESSIONS loaded ${list.length}`);
    return list;
  } catch {
    console.log("SESSIONS loaded 0 (sessions file unreadable, starting empty)");
    return [];
  }
}

/**
 * One-time migration of the Phase 1-4 pairings file. Old sessions had no wearer key, so
 * they cannot be carried over except into the dev session. The old file is deleted.
 */
export function takeLegacyPairings(): LegacyPairing[] {
  const path = legacyFile();
  if (!existsSync(path)) return [];
  let list: LegacyPairing[] = [];
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { pairings?: unknown };
    if (Array.isArray(parsed.pairings)) {
      list = parsed.pairings.filter(
        (p): p is LegacyPairing =>
          !!p && typeof p.code === "string" && typeof p.friendChatId === "number" && typeof p.friendName === "string",
      );
    }
  } catch {
    // unreadable: discard
  }
  try {
    rmSync(path);
  } catch {
    // ignore
  }
  console.log(`MIGRATION old pairings file removed (${list.length} pairing(s) found)`);
  return list;
}

/** Atomic write: temp file in the same folder, then rename. Never throws. */
export function saveSessions(records: StoredSession[]): void {
  // Re-pick the whitelisted fields so nothing else can ever slip into the file.
  const sessions = records.map((r) => ({
    code: r.code,
    wearerName: r.wearerName,
    keyHash: r.keyHash,
    createdAt: r.createdAt,
    lastActiveAt: r.lastActiveAt,
    firstPairedAt: r.firstPairedAt,
    friendChatId: r.friendChatId,
    friendName: r.friendName,
    pairedAt: r.pairedAt,
  }));
  const tmp = `${file()}.${process.pid}.tmp`;
  try {
    mkdirSync(config.dataDir, { recursive: true });
    writeFileSync(tmp, JSON.stringify({ version: 2, sessions }, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, file());
  } catch (err) {
    console.error("ERROR saving sessions file:", err instanceof Error ? err.message : err);
  }
}
