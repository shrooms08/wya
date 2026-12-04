// Offline: the real server entry point against a fake Telegram that refuses the command menu and,
// at first, polling (an older copy of the bot is still running, as during a deploy).
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Bot } from "grammy";

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => resolve(port));
    });
  });

const CONFLICTS = 2;
const OVERLAP = "Another copy of the bot is still polling Telegram (normal during a deploy). Retrying until it stops.";
const methods: string[] = [];
const polls = () => methods.filter((m) => m === "getUpdates").length;
const errors = vi.spyOn(console, "error").mockImplementation(() => {});
const logs = vi.spyOn(console, "log").mockImplementation(() => {});
const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
let port: number;
let bot: Bot | undefined;
let running: Promise<unknown>;

const health = async () => {
  const res = await fetch(`http://127.0.0.1:${port}/health`);
  return [res.status, await res.json()];
};

beforeAll(async () => {
  port = await freePort();
  Object.assign(process.env, {
    TELEGRAM_BOT_TOKEN: "123:fake",
    DATA_DIR: mkdtempSync(join(tmpdir(), "wya-server-test-")),
    DEV_SESSION: "0",
    HOST: "127.0.0.1",
    PORT: String(port),
  });
  vi.doMock("../src/bot.ts", async (importOriginal) => {
    const real = await importOriginal<typeof import("../src/bot.ts")>();
    return {
      ...real,
      createBot: (token: string) => {
        bot = real.createBot(token);
        bot.api.config.use(async (_prev, method, _payload, signal) => {
          methods.push(method);
          if (method === "setMyCommands") throw new Error("menu refused");
          if (method === "getMe") return { ok: true, result: { id: 1, is_bot: true, first_name: "Wya", username: "wya_test_bot" } } as never;
          if (method === "getUpdates") {
            if (polls() <= CONFLICTS) return { ok: false, error_code: 409, description: "Conflict: terminated by other getUpdates request" } as never;
            // Long polling: stay quiet until the bot stops.
            if (signal) await new Promise<void>((r) => signal.addEventListener("abort", () => r()));
            return { ok: true, result: [] } as never;
          }
          return { ok: true, result: true } as never;
        });
        return bot;
      },
    };
  });
  running = import("../src/index.ts"); // resolves when the bot stops
  running.catch(() => undefined); // a failure shows up in the tests below
  await vi.waitFor(() => expect(polls()).toBeGreaterThan(0), { timeout: 10_000 });
});

afterAll(async () => {
  await bot?.stop();
  await running;
});

it("a failing command registration is logged in one line and the server still starts", async () => {
  expect(methods).toContain("setMyCommands");
  expect(await health()).toEqual([200, { ok: true, telegram: "ok" }]);
  expect(errors.mock.calls).toEqual([["Command menu not registered: menu refused"]]);
});

it("another copy still polling: waits, retries and keeps serving, with one log line", async () => {
  expect(await health()).toEqual([200, { ok: true, telegram: "ok" }]); // during the conflict
  await vi.waitFor(() => expect(polls()).toBe(CONFLICTS + 1), { timeout: 15_000 });
  expect(bot!.isRunning()).toBe(true);
  expect(await health()).toEqual([200, { ok: true, telegram: "ok" }]);
  expect(logs.mock.calls.filter(([line]) => line === OVERLAP)).toHaveLength(1);
  expect(exit).not.toHaveBeenCalled();
});
