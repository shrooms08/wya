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

describe("Friend messages, other content, replies and rate limits, friend leaves", () => {
  it("runs the scenario", async () => {
    // Phase 4 offline simulation: friend messages, other content, replies, rate limit, friend_left.
    const SCRATCH = mkdtempSync(join(tmpdir(), "wya-server-test-")) + "/";
    rmSync(SCRATCH + "simdata4", { recursive: true, force: true });
    process.env.TELEGRAM_BOT_TOKEN = "123:fake";
    process.env.DATA_DIR = SCRATCH + "simdata4";
    process.env.DEV_SESSION = "1";
    process.env.DEV_WEARER_KEY = "dev-wearer-key-for-offline-simulation-0123456789";
    const AUTH = { authorization: "Bearer dev-wearer-key-for-offline-simulation-0123456789" };
    process.env.DEBUG_RAW = "0";

    let fake = Math.floor(Date.now() / 1000) * 1000;
    Date.now = () => fake;
    const advance = (s: number) => { fake += s * 1000; };
    const logs: string[] = [];
    const realLog = console.log;
    console.log = (...a: any[]) => { logs.push(a.join(" ")); };

    const { createBot, sendText } = await import("../src/bot.ts");
    const { createHttpApp } = await import("../src/http.ts");
    const { restoreSessions, ensureDevSession } = await import("../src/sessions.ts");

    const sent: { chat: number; text: string }[] = [];
    const bot = createBot("123:fake");
    bot.botInfo = { id: 1, is_bot: true, first_name: "Wya", username: "wya_test_bot" } as any;
    bot.api.config.use(async (_p: any, _m: string, payload: any) => {
      sent.push({ chat: payload.chat_id, text: payload.text });
      return { ok: true, result: { message_id: 999, date: 0, chat: { id: payload.chat_id, type: "private" } } } as any;
    });
    restoreSessions();
    ensureDevSession("DEMO01", "Minos", "dev-wearer-key-for-offline-simulation-0123456789");
    const app = createHttpApp({ friendLink: (c: string) => c, sendToFriend: (id: number, t: string) => sendText(bot.api, id, t), limits: { ipPerSecond: 1e6, statePerSecond: 1e6 } });

    const check = (label: string, ok: boolean, extra?: unknown) => expect.soft(ok, `${label}${extra !== undefined && !ok ? ` -> ${JSON.stringify(extra)}` : ""}`).toBe(true);
    const state = async () => (await (await app.request("/api/state", { headers: AUTH })).json()) as any;
    const reply = async (key: string) => {
      const r = await app.request("/api/reply", { method: "POST", body: JSON.stringify({ key }), headers: { "content-type": "application/json", ...AUTH } });
      return { status: r.status, body: (await r.json()) as any };
    };
    let uid = 1;
    let mid = 100;
    const feed = (u: any) => bot.handleUpdate({ update_id: uid++, ...u });
    const person = (id: number, name: string) => ({ chat: { id, type: "private", first_name: name }, from: { id, is_bot: false, first_name: name } });
    const ADA = person(42, "Ada");
    const EVE = person(77, "Eve");
    const now = () => Math.floor(fake / 1000);
    const text = (who: any, t: string, entities?: any[]) => feed({ message: { message_id: ++mid, date: now(), ...who, text: t, ...(entities ? { entities } : {}) } });
    const toAda = () => sent.filter((s) => s.chat === 42).map((s) => s.text);

    await text(ADA, "/start DEMO01", [{ type: "bot_command", offset: 0, length: 6 }]);
    sent.length = 0;

    // ---------- Friend text ----------
    await text(ADA, "  I'm   by the\n\n big   fountain  ");
    let st = await state();
    check("friend text stored, trimmed and whitespace collapsed", st.friendMessage?.text === "I'm by the big fountain");
    check("friendMessage has id and Telegram time", st.friendMessage?.id === mid && st.friendMessage?.at === new Date(now() * 1000).toISOString());
    check("friend gets the acknowledgement", toAda().at(-1) === "Shown on <b>Minos</b>'s glasses.");
    check("message text is never logged", !logs.some((l) => l.includes("fountain")) && logs.some((l) => l.startsWith("MSG") && l.includes("23 chars")));
    advance(30);
    await text(ADA, "x".repeat(200));
    st = await state();
    check("long text cut to 80 chars with an ellipsis", st.friendMessage?.text.length === 80 && st.friendMessage.text.endsWith("…"));
    check("no second acknowledgement within 60 s", toAda().filter((t) => t.startsWith("Shown on")).length === 1);
    advance(31);
    await text(ADA, "here");
    check("acknowledged again after 60 s", toAda().filter((t) => t.startsWith("Shown on")).length === 2);
    await text(ADA, "/help", [{ type: "bot_command", offset: 0, length: 5 }]);
    check("commands are not stored as messages", (await state()).friendMessage?.text === "here");
    await text(EVE, "hello from a stranger");
    check("unpaired text ignored, no reply", (await state()).friendMessage?.text === "here" && !sent.some((s) => s.chat === 77));
    advance(599);
    check("message still there at 9 min 59 s", (await state()).friendMessage?.text === "here");
    advance(2);
    check("message dropped after 10 minutes", (await state()).friendMessage === null);

    // ---------- Other content ----------
    const before = toAda().length;
    await feed({ message: { message_id: ++mid, date: now(), ...ADA, photo: [{ file_id: "p", file_unique_id: "p", width: 1, height: 1 }] } });
    check("photo -> hint", toAda().at(-1) === "Only text and live location reach the glasses." && toAda().length === before + 1);
    await feed({ message: { message_id: ++mid, date: now(), ...ADA, sticker: { file_id: "s", file_unique_id: "s", type: "regular", width: 1, height: 1, is_animated: false, is_video: false } } });
    await feed({ message: { message_id: ++mid, date: now(), ...ADA, voice: { file_id: "v", file_unique_id: "v", duration: 1 } } });
    check("sticker / voice within 10 min -> no more hints", toAda().length === before + 1);
    advance(601);
    await feed({ message: { message_id: ++mid, date: now(), ...ADA, document: { file_id: "d", file_unique_id: "d" } } });
    check("file after 10 min -> hint again", toAda().length === before + 2);
    await feed({ message: { message_id: ++mid, date: now(), ...EVE, photo: [{ file_id: "p", file_unique_id: "p", width: 1, height: 1 }] } });
    check("unpaired photo ignored", !sent.some((s) => s.chat === 77));

    // ---------- Replies and rate limit ----------
    let r = await reply("where_are_you");
    check("where_are_you sends the new text", r.status === 200 && toAda().at(-1) === "<b>Minos</b>: Where are you? Share your live location: paperclip, Location, Share My Live Location.");
    r = await reply("on_my_way");
    check("second reply within 2 s -> 429 with a clear error", r.status === 429 && r.body.error === "rate_limited" && r.body.retryAfterSeconds >= 1, r);
    advance(2);
    r = await reply("on_my_way");
    check("after 2 s -> accepted", r.status === 200 && toAda().at(-1) === "<b>Minos</b>: On my way");
    r = await reply("free text please");
    check("free text still rejected (400)", r.status === 400);
    let accepted = 2;
    for (let i = 0; i < 25; i++) {
      advance(2);
      const x = await reply("where_exactly");
      if (x.status === 200) accepted++;
      else { r = x; break; }
    }
    check("21st reply within a minute -> 429", accepted === 20 && r.status === 429, { accepted, r });
    advance(60);
    check("allowed again after the minute", (await reply("i_see_you")).status === 200);

    // ---------- Friend leaves ----------
    await text(ADA, "bye soon");
    await text(ADA, "/stop", [{ type: "bot_command", offset: 0, length: 5 }]);
    st = await state();
    check("after /stop: status friend_left with the name", st.status === "friend_left" && st.friendName === "Ada" && st.paired === false, st);
    check("after /stop: friend message dropped", st.friendMessage === null);
    advance(3);
    check("replies to a friend who left are refused (409)", (await reply("on_my_way")).status === 409);
    await text(EVE, "/start DEMO01", [{ type: "bot_command", offset: 0, length: 6 }]);
    st = await state();
    check("someone pairs again -> friend_left cleared", st.status === "waiting_for_location" && st.friendName === "Eve");
  });
});
