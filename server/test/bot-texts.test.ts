// Offline: what the friend reads in Telegram. Fake updates in, Telegram calls stubbed. No network, no real bot.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TELEGRAM_BOT_TOKEN = "123:fake";
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "wya-server-test-"));
process.env.DEV_SESSION = "0";
process.env.DEBUG_RAW = "0";

type Payload = { chat_id: number; text: string; parse_mode?: string; link_preview_options?: { is_disabled?: boolean } };
const sent: Payload[] = [];
let feed: (u: object) => Promise<void>;
let newLink: (wearer: string) => { code: string; wearerKey: string };
let api: (path: string, key: string, body?: object) => Promise<number>;

let id = 1;
let nextChat = 1000;
const person = () => {
  const chatId = nextChat++;
  return { chat: { id: chatId, type: "private", first_name: "Ada" }, from: { id: chatId, is_bot: false, first_name: "Ada" } };
};
type Person = ReturnType<typeof person>;
const say = (who: Person, extra: object) => feed({ message: { message_id: id++, date: Math.floor(Date.now() / 1000), ...who, ...extra } });
const command = (who: Person, text: string) =>
  say(who, { text, entities: [{ type: "bot_command", offset: 0, length: text.split(" ")[0].length }] });
const last = () => sent.at(-1)?.text;

beforeAll(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const { createBot, sendText } = await import("../src/bot.ts");
  const { createHttpApp } = await import("../src/http.ts");
  const { createSession } = await import("../src/sessions.ts");
  const bot = createBot("123:fake");
  bot.botInfo = { id: 1, is_bot: true, first_name: "Wya", username: "wya_test_bot" } as never;
  bot.api.config.use(async (_prev, _method, payload) => {
    sent.push(payload as Payload);
    return { ok: true, result: { message_id: 1, date: 0, chat: { id: 1, type: "private" } } } as never;
  });
  const app = createHttpApp({
    friendLink: (c) => c,
    sendToFriend: (chat, text) => sendText(bot.api, chat, text),
    notifyFriend: (chat, text) => void sendText(bot.api, chat, text),
  });
  feed = (u) => bot.handleUpdate({ update_id: id++, ...u } as never);
  newLink = (wearer) => {
    const created = createSession(wearer)!;
    return { code: created.session.code, wearerKey: created.wearerKey };
  };
  api = async (path, key, body) =>
    (await app.request(path, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body ?? {}) })).status;
});
beforeEach(() => void (sent.length = 0));

describe("/start", () => {
  it("valid link, first time", async () => {
    await command(person(), `/start ${newLink("Minos").code}`);
    expect(last()).toBe(
      "<b>Minos</b> is trying to find you.\n\n" +
        "Share your live location here and their glasses will point the way:\n" +
        "1. Tap the paperclip\n2. Tap Location\n3. Tap Share My Live Location and pick how long\n\n" +
        "You can stop sharing anytime, or send /stop to disconnect. Your location is never saved. It is forgotten when you stop sharing.",
    );
  });

  it("the friend who is already paired", async () => {
    const ada = person();
    const { code } = newLink("Minos");
    await command(ada, `/start ${code}`);
    await command(ada, `/start ${code}`);
    expect(last()).toBe(
      "You are already connected to <b>Minos</b>. Share your live location here whenever you are ready: paperclip, Location, Share My Live Location.",
    );
  });

  it("no code", async () => {
    await command(person(), "/start");
    expect(last()).toBe(
      "This is Wya. It helps a friend wearing Even G2 smart glasses find you.\n\n" +
        "To use it, open the personal link your friend sent you. Nothing is shared until you choose to share it.\n\n" +
        "How it works: github.com/shrooms08/wya",
    );
  });

  it("unknown code", async () => {
    await command(person(), "/start NOPE2345");
    expect(last()).toBe("This link is not valid anymore. Ask your friend to send you a new one.");
  });
});

describe("/help and location", () => {
  it("/help works for anyone, and is never shown on the glasses", async () => {
    const help =
      "Wya in three steps:\n1. Open the link your friend sent\n2. Share your live location here\n3. They follow the arrow to you\n\n" +
      "/stop disconnects you. Text you send here shows on their glasses. Photos and voice notes do not.";
    const ada = person();
    await command(ada, "/help");
    expect(last()).toBe(help);
    await command(ada, `/start ${newLink("Minos").code}`);
    await command(ada, "/help");
    expect(last()).toBe(help);
    expect(sent.some((m) => m.text.startsWith("Shown on"))).toBe(false);
  });

  it("one-time pin, then the first live location", async () => {
    const ada = person();
    await command(ada, `/start ${newLink("Minos").code}`);
    await say(ada, { location: { latitude: 1, longitude: 2 } });
    expect(last()).toBe(
      "That was a one-time pin, which does not update as you move.\n\nPlease share live location instead: paperclip, Location, Share My Live Location.",
    );
    await say(ada, { location: { latitude: 1, longitude: 2, live_period: 900 } });
    expect(last()).toBe(
      "You are sharing with <b>Minos</b>. Their glasses are pointing to you now.\n\nYou can send a short message here and it will show on their glasses.",
    );
  });
});

describe("formatting", () => {
  it("a wearer name with <, > and & is escaped in every message, all HTML with link previews off", async () => {
    const ada = person();
    const { code, wearerKey } = newLink("<i>A&B</i>");
    await command(ada, `/start ${code}`);
    await command(ada, `/start ${code}`);
    await command(person(), `/start ${code}`); // already in use
    await say(ada, { location: { latitude: 1, longitude: 2, live_period: 900 } });
    await say(ada, { text: "here" });
    expect(await api("/api/reply", wearerKey, { key: "on_my_way" })).toBe(200);
    expect(last()).toBe("<b>&lt;i&gt;A&amp;B&lt;/i&gt;</b>: On my way");
    await command(ada, "/stop");
    for (const path of ["unpair", "rotate"]) {
      const { code: c, wearerKey: key } = newLink("<i>A&B</i>");
      await command(ada, `/start ${c}`);
      expect(await api(`/api/session/${path}`, key)).toBe(200);
    }
    expect(sent).toHaveLength(11);
    for (const m of sent) {
      expect(m.text).toContain("<b>&lt;i&gt;A&amp;B&lt;/i&gt;</b>");
      expect(m.text).not.toContain("<i>");
    }
    await command(person(), "/start");
    await command(person(), "/stop");
    await say(person(), { location: { latitude: 1, longitude: 2 } });
    for (const m of sent) {
      expect(m.parse_mode).toBe("HTML");
      expect(m.link_preview_options).toEqual({ is_disabled: true });
    }
  });
});
