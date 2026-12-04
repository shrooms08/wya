// Offline: fake Telegram updates go straight into the bot, Telegram calls are stubbed, the clock is faked.
// No network, no real bot, no real data folder.
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmSync } from "node:fs";

const realNow = Date.now;
const realLogFn = console.log;
afterAll(() => {
  Date.now = realNow;
  console.log = realLogFn;
});

describe("Live locations: weak fixes, stale threshold, backlog after downtime, unpaired chats", () => {
  it("runs the scenario", async () => {
    // Phase 2 offline simulation: weak-fix filter, stale threshold, unpaired-chat rules.
    const SCRATCH = mkdtempSync(join(tmpdir(), "wya-server-test-")) + "/";
    rmSync(SCRATCH + "simdata2", { recursive: true, force: true });
    process.env.TELEGRAM_BOT_TOKEN = "123:fake";
    process.env.DATA_DIR = SCRATCH + "simdata2";
    process.env.DEV_SESSION = "1";
    process.env.DEV_WEARER_KEY = "dev-wearer-key-for-offline-simulation-0123456789";
    const AUTH = { authorization: "Bearer dev-wearer-key-for-offline-simulation-0123456789" };
    process.env.DEBUG_RAW = "1";
    process.env.LOG_COORDS = "1"; // these checks read coordinates in LOC lines
    delete process.env.STALE_SECONDS;

    // Fake clock + captured logs
    let fake = Math.floor(Date.now() / 1000) * 1000; // whole second, like Telegram
    Date.now = () => fake;
    const advance = (s: number) => { fake += s * 1000; };
    const logs: string[] = [];
    const realLog = console.log;
    console.log = (...a: any[]) => { logs.push(a.join(" ")); };

    const { createBot } = await import("../src/bot.ts");
    const { createHttpApp } = await import("../src/http.ts");
    const { restoreSessions, ensureDevSession } = await import("../src/sessions.ts");

    const sent: string[] = [];
    const bot = createBot("123:fake");
    bot.botInfo = { id: 1, is_bot: true, first_name: "Wya", username: "wya_test_bot" } as any;
    bot.api.config.use(async (_p: any, method: string, payload: any) => {
      sent.push(`${payload.chat_id}: ${payload.text}`);
      return { ok: true, result: { message_id: 999, date: 0, chat: { id: payload.chat_id, type: "private" } } } as any;
    });
    restoreSessions();
    ensureDevSession("DEMO01", "Minos", "dev-wearer-key-for-offline-simulation-0123456789");
    const app = createHttpApp({ friendLink: (c: string) => c, sendToFriend: (id: number, t: string) => bot.api.sendMessage(id, t), limits: { ipPerSecond: 1e6, statePerSecond: 1e6 } });

    const check = (label: string, ok: boolean) => expect.soft(ok, label).toBe(true);
    const state = async () => (await (await app.request("/api/state", { headers: AUTH })).json()) as any;
    let uid = 1;
    const feed = (u: any) => bot.handleUpdate({ update_id: uid++, ...u });
    const person = (id: number, name: string) => ({ chat: { id, type: "private", first_name: name }, from: { id, is_bot: false, first_name: name } });
    const ADA = person(42, "Ada 🦊");
    const EVE = person(77, "Eve");
    const sentDate = () => Math.floor(fake / 1000);
    const msgDates = new Map<number, number>(); // message_id -> original send date (s)
    const live = (who: any, mid: number, lat: number, lon: number, acc?: number, edited = false, atSec = sentDate(), period = 3600) => {
      const location: any = { latitude: lat, longitude: lon, live_period: period };
      if (acc !== undefined) location.horizontal_accuracy = acc;
      if (!edited) msgDates.set(mid, atSec);
      const date = msgDates.get(mid) ?? atSec;
      const m = { message_id: mid, date, ...who, location, ...(edited ? { edit_date: atSec } : {}) };
      return edited ? { edited_message: m } : { message: m };
    };
    const START = Math.floor(fake / 1000);

    // ---------- Unpaired rules ----------
    const logsBefore = logs.length;
    await feed(live(EVE, 1, 11.111, 22.222, 10));
    check("unpaired: first new location gets the hint", sent.filter((s) => s.startsWith("77:")).length === 1);
    advance(60);
    await feed(live(EVE, 2, 11.111, 22.222, 10));
    check("unpaired: second within 10 min gets no reply", sent.filter((s) => s.startsWith("77:")).length === 1);
    await feed(live(EVE, 2, 11.112, 22.223, 10, true));
    check("unpaired: edited_message never gets a reply", sent.filter((s) => s.startsWith("77:")).length === 1);
    advance(10 * 60);
    await feed(live(EVE, 3, 11.111, 22.222, 10));
    check("unpaired: hint again after 10 min", sent.filter((s) => s.startsWith("77:")).length === 2);
    const unpairedLogs = logs.slice(logsBefore).join("\n");
    check("unpaired: no coordinates or RAW in logs", !/11\.11|22\.22|RAW/.test(unpairedLogs));

    // ---------- Pair + weak-fix filter ----------
    await feed({ message: { message_id: 10, date: sentDate(), ...ADA, text: "/start DEMO01", entities: [{ type: "bot_command", offset: 0, length: 6 }] } });
    await feed(live(ADA, 20, 52.5, 13.4)); // first message: no accuracy -> counts as good
    let st = await state();
    check("first fix without accuracy accepted, signal good", st.status === "live" && st.lat === 52.5 && st.signal === "good" && st.accuracy === null);
    check("RAW logged for paired chat (DEBUG_RAW=1)", logs.some((l) => l.startsWith("RAW") && l.includes('"message_id":20')));
    const firstPositionAt = st.positionAt;

    advance(30);
    await feed(live(ADA, 20, 52.505, 13.4, 100, true)); // weak, held good fix is 30 s old
    st = await state();
    check("weak fix ignored while good fix < 120 s old", st.lat === 52.5 && st.signal === "good" && st.positionAt === firstPositionAt);
    check("...but lastHeardAt advanced", st.lastHeardAt === st.serverTime && st.lastHeardAt !== st.positionAt);
    check("log marks the held fix", logs.at(-1)!.includes("weak, kept previous good fix"));

    advance(30);
    await feed(live(ADA, 20, 52.501, 13.401, 8, true)); // good fix accepted
    st = await state();
    check("good fix accepted", st.lat === 52.501 && st.accuracy === 8 && st.signal === "good" && st.positionAt === st.serverTime);

    advance(100);
    await feed(live(ADA, 20, 52.6, 13.5, 90, true)); // weak, held is 100 s old -> still held
    check("weak fix at 100 s still held", (await state()).lat === 52.501);
    advance(25);
    await feed(live(ADA, 20, 52.61, 13.51, 90, true)); // held now 125 s old -> accept weak
    st = await state();
    check("weak fix accepted once good fix is >= 120 s old", st.lat === 52.61 && st.signal === "weak" && st.accuracy === 90);
    advance(30);
    await feed(live(ADA, 20, 52.62, 13.52, 95, true)); // weak replaces weak
    check("weak replaces weak", (await state()).lat === 52.62);

    // ---------- Stale threshold (120 s default) ----------
    advance(119);
    check("still live at 119 s", (await state()).status === "live");
    advance(2);
    st = await state();
    check("stale at 121 s, coords still returned", st.status === "stale" && st.lat === 52.62 && st.secondsSinceUpdate === 121);

    // ---------- Stop ----------
    await feed({ edited_message: { message_id: 20, date: START, edit_date: sentDate(), ...ADA, location: { latitude: 52.62, longitude: 13.52 } } });
    st = await state();
    check("stop (a) clears coords + signal + positionAt", st.status === "stopped" && st.lat === null && st.signal === null && st.positionAt === null && st.lastHeardAt !== null);
    check("emoji name kept server-side", st.friendName === "Ada 🦊");

    // ---------- Backlog after downtime: Telegram delivers queued updates all at once ----------
    const created = await (await app.request("/api/session", { method: "POST", body: JSON.stringify({ name: "Minos" }), headers: { "content-type": "application/json" } })).json() as any;
    const BOB = person(55, "Bob");
    const stateB = async () => (await (await app.request("/api/state", { headers: { authorization: `Bearer ${created.wearerKey}` } })).json()) as any;
    await feed({ message: { message_id: 300, date: sentDate(), ...BOB, text: `/start ${created.code}`, entities: [{ type: "bot_command", offset: 0, length: 6 }] } });
    const T = sentDate();
    const sentBefore = sent.filter((x) => x.startsWith("55:")).length;
    const logMark = logs.length;
    // Old share from 3 h ago (15 min live period, long expired), then the current share from 5 min ago.
    await feed(live(BOB, 400, 40.0, -3.0, 10, false, T - 3 * 3600, 900));
    await feed(live(BOB, 400, 40.001, -3.0, 10, true, T - 3 * 3600 + 60, 900));
    await feed(live(BOB, 400, 40.002, -3.0, 10, true, T - 3 * 3600 + 120, 900));
    check("backlog: old expired share is not live", (await stateB()).status === "stopped");
    await feed(live(BOB, 500, 41.0, -4.0, 9, false, T - 300));
    await feed(live(BOB, 500, 41.001, -4.0, 8, true, T - 60));
    await feed(live(BOB, 500, 41.002, -4.0, 7, true, T - 20));
    await feed(live(BOB, 500, 41.0015, -4.0, 7, true, T - 90)); // out of order: older than held
    let b = await stateB();
    const backlogLogs = logs.slice(logMark);
    check("backlog: final state is the current share, live", b.status === "live" && b.lat === 41.002 && b.accuracy === 7);
    check("backlog: positionAt and lastHeardAt are Telegram times", b.positionAt === new Date((T - 20) * 1000).toISOString() && b.lastHeardAt === b.positionAt);
    check("backlog: secondsSinceUpdate from Telegram time (20 s)", b.secondsSinceUpdate === 20);
    check("backlog: STOP (b) logged exactly once", backlogLogs.filter((l) => l.startsWith("STOP (b)")).length === 1);
    check("backlog: older out-of-order fix ignored", backlogLogs.some((l) => l.startsWith("OLD")) && b.lat === 41.002);
    check("backlog: LOC lines show Telegram time and late=", backlogLogs.some((l) => l.startsWith("LOC") && l.includes("late=300s")) && backlogLogs.some((l) => l.includes("late=20s")));
    check("backlog: no LOC line for the expired share", !backlogLogs.some((l) => l.startsWith("LOC") && l.includes(" 40.0")));
    check("backlog: gap uses Telegram times", backlogLogs.some((l) => l.includes("41.001 -4 acc=8 gap=240s")));
    check("backlog: 'You are sharing with' sent once for the current share", sent.filter((x) => x.startsWith("55:")).length === sentBefore + 1);
    advance(101);
    check("backlog: stale 121 s after the last Telegram time", (await stateB()).status === "stale");
  });
});
