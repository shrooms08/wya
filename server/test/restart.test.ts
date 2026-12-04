// Offline: a server restart. The first "process" pairs a friend and receives live locations; then every
// server module is loaded fresh against the same data folder (a real restart for the code), and the
// friend's next live-location edit must be picked up again. No network, no real bot.
import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const KEY = "dev-wearer-key-for-offline-simulation-0123456789";
const AUTH = { authorization: `Bearer ${KEY}` };
process.env.TELEGRAM_BOT_TOKEN = "123:fake";
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "wya-server-test-"));
process.env.DEV_SESSION = "1";
process.env.DEV_WEARER_KEY = KEY;

const chat = { id: 42, type: "private", first_name: "Ada" };
const from = { id: 42, is_bot: false, first_name: "Ada" };
const now = Math.floor(Date.now() / 1000);
const msg = (extra: object) => ({ message_id: 10, date: now, chat, from, ...extra });
const cmd = (text: string, id: number) => ({ message: msg({ message_id: id, text, entities: [{ type: "bot_command", offset: 0, length: text.split(" ")[0].length }] }) });
const fileText = () => readFileSync(join(process.env.DATA_DIR!, "sessions.json"), "utf8");

/** One server "process": fresh modules, sessions restored from disk, a stubbed Telegram. */
async function boot() {
  vi.resetModules();
  const { createBot } = await import("../src/bot.ts");
  const { createHttpApp } = await import("../src/http.ts");
  const sessions = await import("../src/sessions.ts");
  const sent: string[] = [];
  const bot = createBot("123:fake");
  bot.botInfo = { id: 1, is_bot: true, first_name: "Wya", username: "wya_test_bot" } as never;
  bot.api.config.use(async (_prev, _method, payload) => {
    sent.push((payload as { text?: string }).text ?? "");
    return { ok: true, result: { message_id: 999, date: 0, chat: { id: (payload as { chat_id: number }).chat_id, type: "private" } } } as never;
  });
  sessions.restoreSessions();
  sessions.ensureDevSession("DEMO01", "Minos", KEY);
  const app = createHttpApp({
    friendLink: (c) => `https://t.me/wya_test_bot?start=${c}`,
    sendToFriend: (id, t) => bot.api.sendMessage(id, t),
    limits: { ipPerSecond: 1e6, statePerSecond: 1e6 },
  });
  let uid = 1;
  const feed = (u: object) => bot.handleUpdate({ update_id: uid++, ...u } as never);
  const state = async () => (await (await app.request("/api/state", { headers: AUTH })).json()) as Record<string, unknown>;
  return { sent, feed, state, sessions };
}

describe("Restart: pairings persist, live shares resume", () => {
  it("before the restart: pairing and live location, nothing location-related on disk", async () => {
    const quiet = vi.spyOn(console, "log").mockImplementation(() => {});
    const s = await boot();
    await s.feed({ message: msg({ message_id: 1, location: { latitude: 1, longitude: 2, live_period: 900 } }) });
    expect(s.sent.at(-1), "unpaired reply text").toContain("I do not know who you are sharing with yet.");
    await s.feed(cmd("/start DEMO01", 2));
    expect(s.sent.at(-1), "pairing reply mentions /stop").toContain("send /stop to disconnect");
    await s.feed({ message: msg({ message_id: 10, location: { latitude: 52.5, longitude: 13.4, live_period: 3600, horizontal_accuracy: 12, heading: 90 } }) });
    await s.feed({ edited_message: msg({ edit_date: now + 3, location: { latitude: 52.51, longitude: 13.41, live_period: 3600, horizontal_accuracy: 8, heading: 91 } }) });
    expect((await s.state()).status, "live before restart").toBe("live");
    const text = fileText();
    expect(/52\.5|13\.4|latitude|longitude|"lat|"lon|accuracy|heading|liveUntil|lastUpdate|updatedAt/i.test(text), "file has no coordinates or location fields").toBe(false);
    expect(JSON.parse(text).sessions.some((p: { code: string; friendChatId: number }) => p.code === "DEMO01" && p.friendChatId === 42), "file has the pairing").toBe(true);
    quiet.mockRestore();
  });

  it("after the restart: pairing reused, the next edit resumes tracking, /stop unpairs", async () => {
    const quiet = vi.spyOn(console, "log").mockImplementation(() => {});
    const s = await boot();
    expect(s.sessions.getSessionByCode("DEMO01")?.friendName, "dev session reused the persisted pairing").toBe("Ada");
    expect((await s.state()).status, "waiting for location after restart").toBe("waiting_for_location");
    const before = s.sent.length;
    await s.feed({ edited_message: msg({ edit_date: now + 9, location: { latitude: 52.52, longitude: 13.42, live_period: 3600, horizontal_accuracy: 6 } }) });
    const st = await s.state();
    expect(st.status === "live" && st.lat === 52.52, "resumed edit tracked as live").toBe(true);
    expect(s.sent.length, "no 'You are sharing with' re-announcement").toBe(before);
    await s.feed({ edited_message: msg({ edit_date: now + 12, location: { latitude: 52.53, longitude: 13.43, live_period: 3600 } }) });
    expect((await s.state()).lat, "following edit tracked").toBe(52.53);
    expect(/52\.5|latitude|longitude|accuracy|heading/i.test(fileText()), "file still has no coordinates").toBe(false);
    await s.feed(cmd("/stop", 20));
    expect(s.sent.at(-1), "/stop reply").toBe("You are disconnected. <b>Minos</b> can no longer see your location.");
    const after = await s.state();
    expect(after.status === "friend_left" && after.lat === null, "/stop cleared pairing and location").toBe(true);
    expect(JSON.parse(fileText()).sessions.every((p: { friendChatId: number | null }) => p.friendChatId === null), "/stop removed the pairing from the file").toBe(true);
    await s.feed({ edited_message: msg({ edit_date: now + 15, location: { latitude: 9, longitude: 9, live_period: 3600 } }) });
    expect((await s.state()).lat, "edits after /stop ignored").toBeNull();
    quiet.mockRestore();
  });
});
