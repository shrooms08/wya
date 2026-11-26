import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

/*
 * PRIVACY RULE: this file persists PAIRINGS ONLY (which Telegram chat is the friend
 * for which session code). NEVER write latitude, longitude, accuracy, heading, or any
 * location timestamp to disk. Locations stay in memory only (see sessions.ts).
 * PairingRecord is the complete whitelist of what may be written.
 */
export interface PairingRecord {
  code: string;
  wearerName: string;
  friendChatId: number;
  friendName: string;
  /** ISO time the friend paired. A pairing time, not a location time. */
  pairedAt: string;
}

/** WYA_PAIRINGS_FILE overrides the path (used by the offline simulation). */
export const pairingsFile =
  process.env.WYA_PAIRINGS_FILE || fileURLToPath(new URL("../data/pairings.json", import.meta.url));

function isRecord(r: unknown): r is PairingRecord {
  const x = r as Partial<PairingRecord> | null;
  return (
    !!x &&
    typeof x.code === "string" &&
    /^[A-Z0-9]{6}$/.test(x.code) &&
    typeof x.wearerName === "string" &&
    typeof x.friendChatId === "number" &&
    typeof x.friendName === "string" &&
    typeof x.pairedAt === "string"
  );
}

/** Read pairings. Missing or unreadable file -> empty list plus one log line. Never throws. */
export function loadPairings(): PairingRecord[] {
  let raw: string;
  try {
    raw = readFileSync(pairingsFile, "utf8");
  } catch {
    console.log("PAIRINGS loaded 0 (no pairings file yet, starting empty)");
    return [];
  }
  try {
    const parsed = JSON.parse(raw) as { pairings?: unknown };
    const list = Array.isArray(parsed.pairings) ? parsed.pairings.filter(isRecord) : [];
    console.log(`PAIRINGS loaded ${list.length}`);
    return list;
  } catch {
    console.log("PAIRINGS loaded 0 (pairings file unreadable, starting empty)");
    return [];
  }
}

/** Atomic write: temp file in the same folder, then rename over the real file. Never throws. */
export function savePairings(records: PairingRecord[]): void {
  // Re-pick the whitelisted fields so nothing else can ever slip into the file.
  const pairings = records.map(({ code, wearerName, friendChatId, friendName, pairedAt }) => ({
    code,
    wearerName,
    friendChatId,
    friendName,
    pairedAt,
  }));
  const tmp = `${pairingsFile}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(pairingsFile), { recursive: true });
    writeFileSync(tmp, JSON.stringify({ version: 1, pairings }, null, 2) + "\n", "utf8");
    renameSync(tmp, pairingsFile);
  } catch (err) {
    console.error("ERROR saving pairings file:", err instanceof Error ? err.message : err);
  }
}
