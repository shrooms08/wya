// Offline: fake Telegram updates go straight into the bot, Telegram calls are stubbed, the clock is faked.
// No network, no real bot, no real data folder.
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const realNow = Date.now;
const realLogFn = console.log;
afterAll(() => {
  Date.now = realNow;
  console.log = realLogFn;
});

describe("Security: wearer keys, pairing rule, link management, expiry, limits, logs, CORS", () => {
  it("runs the scenario", async () => {
    // Phase 5A security simulation: wearer keys, pairing rule, rotate/unpair/delete, expiry, limits, logs.
    const SCRATCH = mkdtempSync(join(tmpdir(), "wya-server-test-")) + "/";
    const DATA = SCRATCH + "simdata5";
    rmSync(DATA, { recursive: true, force: true });
    mkdirSync(DATA, { recursive: true });
    // An old Phase 1-4 pairings file: must be discarded cleanly (no dev session here).
    writeFileSync(DATA + "/pairings.json", JSON.stringify({ version: 1, pairings: [{ code: "DEMO01", wearerName: "Minos", friendChatId: 5, friendName: "Old", pairedAt: new Date().toISOString() }] }));
    process.env.TELEGRAM_BOT_TOKEN = "123:fake";
    process.env.DATA_DIR = DATA;
    process.env.DEV_SESSION = "0";
    delete process.env.LOG_COORDS;
    delete process.env.DEBUG_RAW;

    let fake = Math.floor(Date.now() / 1000) * 1000;
    Date.now = () => fake;
    const advance = (s: number) => { fake += s * 1000; };
    const logs: string[] = [];
    const realLog = console.log;
    console.log = (...a: any[]) => { logs.push(a.join(" ")); };

    const { createBot } = await import("../src/bot.ts");
    const { createHttpApp } = await import("../src/http.ts");
    const sessions = await import("../src/sessions.ts");
    const { CODE_ALPHABET } = await import("../src/keys.ts");

    sessions.restoreSessions();
    sessions.migrateLegacyPairings();

    const sent: { chat: number; text: string }[] = [];
    const bot = createBot("123:fake");
    bot.botInfo = { id: 1, is_bot: true, first_name: "Wya", username: "wya_test_bot" } as any;
    bot.api.config.use(async (_p: any, _m: string, payload: any) => {
      sent.push({ chat: payload.chat_id, text: payload.text });
      return { ok: true, result: { message_id: 999, date: 0, chat: { id: payload.chat_id, type: "private" } } } as any;
    });
    const link = (c: string) => `https://t.me/wya_test_bot?start=${c}`;
    const app = createHttpApp({
      friendLink: link,
      sendToFriend: (id: number, t: string) => bot.api.sendMessage(id, t),
      notifyFriend: (id: number, t: string) => void bot.api.sendMessage(id, t),
    });

    const check = (label: string, ok: boolean, extra?: unknown) => expect.soft(ok, `${label}${extra !== undefined && !ok ? ` -> ${JSON.stringify(extra)}` : ""}`).toBe(true);
    const req = async (path: string, init: { method?: string; key?: string; body?: unknown; headers?: Record<string, string> } = {}) => {
      const headers: Record<string, string> = { ...(init.headers ?? {}) };
      if (init.key) headers.authorization = `Bearer ${init.key}`;
      if (init.body !== undefined) headers["content-type"] = "application/json";
      const r = await app.request(path, { method: init.method ?? "GET", headers, body: init.body === undefined ? undefined : typeof init.body === "string" ? init.body : JSON.stringify(init.body) });
      let json: any = null;
      try { json = await r.json(); } catch { /* not json */ }
      return { status: r.status, json, headers: r.headers };
    };
    const tick = () => advance(1); // stay under the 2 polls/s limit between state calls
    const state = async (key: string) => { tick(); return req("/api/state", { key }); };
    let uid = 1;
    let mid = 100;
    const feed = (u: any) => bot.handleUpdate({ update_id: uid++, ...u });
    const person = (id: number, name: string) => ({ chat: { id, type: "private", first_name: name }, from: { id, is_bot: false, first_name: name } });
    const ADA = person(42, "Ada");
    const BOB = person(77, "Bob");
    const start = (who: any, code: string) => feed({ message: { message_id: ++mid, date: Math.floor(fake / 1000), ...who, text: `/start ${code}`, entities: [{ type: "bot_command", offset: 0, length: 6 }] } });
    const lastTo = (chat: number) => sent.filter((s) => s.chat === chat).at(-1)?.text;

    // ---------- Migration ----------
    check("old pairings file discarded and removed", !existsSync(DATA + "/pairings.json") && sessions.allSessions().length === 0 && logs.some((l) => l.startsWith("MIGRATION")));

    // ---------- Creation ----------
    let r = await req("/api/session", { method: "POST", body: { name: "  Mi\u0007nos​  " } });
    check("create: 200 with code, link, wearerKey", r.status === 200 && !!r.json.code && !!r.json.wearerKey && r.json.link === link(r.json.code), r);
    const A = r.json as { code: string; link: string; wearerKey: string };
    check("code: 8 chars from the unambiguous alphabet", A.code.length === 8 && [...A.code].every((ch) => CODE_ALPHABET.includes(ch)));
    check("wearerKey: >= 32 random bytes, base64url", /^[A-Za-z0-9_-]{43,}$/.test(A.wearerKey));
    const disk = readFileSync(DATA + "/sessions.json", "utf8");
    check("only the key HASH is on disk, never the key", !disk.includes(A.wearerKey) && /"keyHash": "[0-9a-f]{64}"/.test(disk));
    check("name cleaned of control/invisible characters", JSON.parse(disk).sessions[0].wearerName === "Minos");
    check("empty name rejected", (await req("/api/session", { method: "POST", body: { name: "   " } })).status === 400);
    check("21-character name rejected", (await req("/api/session", { method: "POST", body: { name: "x".repeat(21) } })).status === 400);
    check("body over 4 KB rejected (413)", (await req("/api/session", { method: "POST", body: JSON.stringify({ name: "x".repeat(5000) }) })).status === 413);

    // ---------- Auth ----------
    check("state without key -> 401", (await req("/api/state")).status === 401);
    check("state with the code alone -> 401", (await req(`/api/state?code=${A.code}`)).status === 401);
    check("state with a wrong key -> 401", (await state("x".repeat(43))).status === 401);
    check("reply without key -> 401", (await req("/api/reply", { method: "POST", body: { key: "on_my_way" } })).status === 401);
    check("unpair/rotate/delete without key -> 401", (await req("/api/session/unpair", { method: "POST" })).status === 401 && (await req("/api/session/rotate", { method: "POST" })).status === 401 && (await req("/api/session", { method: "DELETE" })).status === 401);
    r = await state(A.wearerKey);
    check("state with the key -> 200, waiting_for_friend, code and link", r.status === 200 && r.json.status === "waiting_for_friend" && r.json.code === A.code && r.json.link === A.link, r.json);
    check("error responses carry no stack trace", !JSON.stringify((await req("/api/nope")).json).includes("at "));

    // ---------- Pairing rule ----------
    await start(ADA, A.code);
    r = await state(A.wearerKey);
    check("first user to open the link becomes the friend", r.json.paired === true && r.json.friendName === "Ada");
    await start(BOB, A.code);
    check("hijack: a different user is refused with the right message", lastTo(77) === "This link is already in use. Ask <b>Minos</b> for a new one.");
    r = await state(A.wearerKey);
    check("hijack: the friend is not replaced", r.json.friendName === "Ada");
    await start(ADA, A.code);
    check("the same friend reopening the link is fine", (await state(A.wearerKey)).json.friendName === "Ada" && lastTo(42)?.startsWith("You are already connected to <b>Minos</b>."));

    // ---------- Logs without coordinates or names ----------
    const now = () => Math.floor(fake / 1000);
    await feed({ message: { message_id: ++mid, date: now(), ...ADA, location: { latitude: 48.123456, longitude: 11.654321, live_period: 900, horizontal_accuracy: 9 } } });
    const loc = logs.filter((l) => l.startsWith("LOC")).at(-1) ?? "";
    check("LOC line has time, accuracy, gap but no coordinates or name", loc.includes("acc=9") && loc.includes("gap=") && !loc.includes("48.12") && !loc.includes("11.65") && !loc.includes("Ada"), loc);
    check("no log line mentions the friend's name", !logs.some((l) => l.includes("Ada")));

    // ---------- Rate limits ----------
    advance(2);
    const s1 = (await req("/api/state", { key: A.wearerKey })).status;
    const s2 = (await req("/api/state", { key: A.wearerKey })).status;
    const s3 = await req("/api/state", { key: A.wearerKey });
    check("state: 2 per second per key, the 3rd gets 429 with Retry-After", s1 === 200 && s2 === 200 && s3.status === 429 && s3.headers.get("retry-after") === "1");
    advance(2);
    let ipBlocked = 0;
    for (let i = 0; i < 25; i++) if ((await req("/health")).status === 429) ipBlocked++;
    check("global per-IP limit: 20/s", ipBlocked === 5, ipBlocked);
    advance(2);

    // ---------- Unpair ----------
    r = await req("/api/session/unpair", { method: "POST", key: A.wearerKey });
    check("unpair: ok, friend notified", r.status === 200 && (lastTo(42) ?? "").includes("ended this link"));
    r = await state(A.wearerKey);
    check("unpair: waiting_for_friend, same link kept", r.json.status === "waiting_for_friend" && r.json.code === A.code && r.json.lat === null);
    await start(BOB, A.code);
    check("after unpair a new friend can use the link", (await state(A.wearerKey)).json.friendName === "Bob");

    // ---------- Rotate ----------
    r = await req("/api/session/rotate", { method: "POST", key: A.wearerKey });
    const newCode = r.json?.code as string;
    check("rotate: new code and link, friend notified", r.status === 200 && newCode !== A.code && r.json.link === link(newCode) && (lastTo(77) ?? "").includes("made a new link"));
    check("rotate: friend unpaired", (await state(A.wearerKey)).json.status === "waiting_for_friend");
    await start(ADA, A.code);
    check("rotate: the old link no longer works", lastTo(42) === "This link is not valid anymore. Ask your friend to send you a new one.");
    await start(ADA, newCode);
    check("rotate: the new link works", (await state(A.wearerKey)).json.friendName === "Ada");
    check("rotate: same wearer key keeps working", (await state(A.wearerKey)).status === 200);

    // ---------- Delete ----------
    r = await req("/api/session", { method: "DELETE", key: A.wearerKey });
    check("delete: ok, friend notified", r.status === 200 && (lastTo(42) ?? "").includes("stopped using Wya"));
    check("delete: the key no longer works", (await state(A.wearerKey)).status === 401);
    check("delete: gone from disk", !readFileSync(DATA + "/sessions.json", "utf8").includes(newCode));
    await start(BOB, newCode);
    check("delete: its link no longer works", lastTo(77) === "This link is not valid anymore. Ask your friend to send you a new one.");

    // ---------- Creation limit ----------
    // 1 session created above (+3 rejected before the limiter); 4 more allowed this hour, then 429.
    const created: any[] = [];
    let limited: any = null;
    for (let i = 0; i < 6; i++) {
      const x = await req("/api/session", { method: "POST", body: { name: `W${i}` } });
      if (x.status === 200) created.push(x.json);
      else { limited = x; break; }
    }
    check("creation limit: 5 per hour per IP, then 429", created.length === 4 && limited?.status === 429, { n: created.length, limited });
    advance(3601);
    const late = await req("/api/session", { method: "POST", body: { name: "Later" } });
    check("creation allowed again after an hour", late.status === 200);

    // ---------- Expiry ----------
    const never = (await req("/api/session", { method: "POST", body: { name: "Never" } })).json;
    const paired = (await req("/api/session", { method: "POST", body: { name: "Paired" } })).json;
    await start(ADA, paired.code);
    advance(24 * 3600 - 60);
    await state(paired.wearerKey); // the paired one stays active
    sessions.sweepExpiredSessions();
    check("never-paired session still there just under 24 h", (await state(never.wearerKey)).status === 200);
    advance(120);
    sessions.sweepExpiredSessions();
    check("never-paired session deleted after 24 h, even though it polled", (await state(never.wearerKey)).status === 401);
    check("paired and active session kept", (await state(paired.wearerKey)).status === 200);
    advance(7 * 24 * 3600 + 60);
    sessions.sweepExpiredSessions();
    check("paired session deleted after 7 days inactive", (await state(paired.wearerKey)).status === 401);

    // ---------- CORS ----------
    const allowed = await req("/health", { headers: { origin: "http://localhost:5173" } });
    const lan = await req("/health", { headers: { origin: "http://192.168.1.20:5173" } });
    const evil = await req("/health", { headers: { origin: "https://evil.example" } });
    check("CORS: localhost and LAN dev origins allowed by default", allowed.headers.get("access-control-allow-origin") === "http://localhost:5173" && lan.headers.get("access-control-allow-origin") === "http://192.168.1.20:5173");
    check("CORS: unknown origin gets no allow header, and is logged once", evil.headers.get("access-control-allow-origin") === null && logs.filter((l) => l.includes("CORS rejected") && l.includes("evil.example")).length === 1);
    const strict = createHttpApp({ friendLink: link, sendToFriend: async () => {}, allowedOrigins: ["null", "https://app.example"], allowDevOrigins: false });
    const h = async (o: string) => (await strict.request("/health", { headers: { origin: o } })).headers.get("access-control-allow-origin");
    check("CORS: ALLOWED_ORIGINS entries (incl. \"null\") allowed, dev origins off", (await h("null")) === "null" && (await h("https://app.example")) === "https://app.example" && (await h("http://localhost:5173")) === null);
    const pre = await strict.request("/api/state", { method: "OPTIONS", headers: { origin: "https://app.example", "access-control-request-method": "GET", "access-control-request-headers": "authorization" } });
    check("CORS preflight allows the Authorization header", (pre.headers.get("access-control-allow-headers") ?? "").toLowerCase().includes("authorization"));

    // ---------- Security headers ----------
    const hh = (await req("/health")).headers;
    check("security headers present", hh.get("x-content-type-options") === "nosniff" && !!hh.get("x-frame-options") && !!hh.get("referrer-policy"));
  });
});
