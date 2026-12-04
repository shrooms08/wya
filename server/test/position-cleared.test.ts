// Offline: the friend's position is held in memory only while sharing. Every way of ending it clears it.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TELEGRAM_BOT_TOKEN = "123:fake";
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "wya-server-test-"));
process.env.DEV_SESSION = "0";
process.env.DEBUG_RAW = "0";

let sessions: typeof import("../src/sessions.ts");
let feed: (u: object) => Promise<void>;
let uid = 1;
let chatId = 500;
const now = () => Math.floor(Date.now() / 1000);

beforeAll(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const { createBot } = await import("../src/bot.ts");
  sessions = await import("../src/sessions.ts");
  const bot = createBot("123:fake");
  bot.botInfo = { id: 1, is_bot: true, first_name: "Wya", username: "wya_test_bot" } as never;
  bot.api.config.use(async () => ({ ok: true, result: { message_id: 1, date: 0, chat: { id: 1, type: "private" } } }) as never);
  feed = (u) => bot.handleUpdate({ update_id: uid++, ...u } as never);
});

/** A session whose friend is sharing a live location right now. */
async function sharing() {
  const { session } = sessions.createSession("Minos")!;
  const id = chatId++;
  const who = { chat: { id, type: "private", first_name: "Ada" }, from: { id, is_bot: false, first_name: "Ada" } };
  const command = (text: string) =>
    feed({ message: { message_id: 1, date: now(), ...who, text, entities: [{ type: "bot_command", offset: 0, length: text.split(" ")[0].length }] } });
  await command(`/start ${session.code}`);
  await feed({ message: { message_id: 2, date: now(), ...who, location: { latitude: 12.345, longitude: 67.891, live_period: 900 } } });
  expect(session.location).toMatchObject({ lat: 12.345, lon: 67.891 });
  expect(readFileSync(join(process.env.DATA_DIR!, "sessions.json"), "utf8")).not.toMatch(/12\.345|67\.891/);
  return { session, who, command };
}

describe("the position is cleared when", () => {
  it("the friend stops sharing in Telegram", async () => {
    const { session, who } = await sharing();
    await feed({ edited_message: { message_id: 2, date: now(), edit_date: now() + 1, ...who, location: { latitude: 12.345, longitude: 67.891 } } });
    expect(session.location).toBeNull();
  });

  it("the sharing time runs out", async () => {
    const { session } = await sharing();
    sessions.expireIfEnded(session, Date.now() + 901_000);
    expect(session.location).toBeNull();
  });

  it("the friend sends /stop", async () => {
    const { session, command } = await sharing();
    await command("/stop");
    expect(session.location).toBeNull();
  });

  it("the wearer unpairs, makes a new link or starts over", async () => {
    for (const end of [sessions.wearerUnpairs, sessions.rotateCode, sessions.deleteSession]) {
      const { session } = await sharing();
      end(session);
      expect(session.location).toBeNull();
    }
  });
});
