// Offline: the real server entry point against a fake Telegram that refuses the command menu.
import { expect, it, vi } from "vitest";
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

it("a failing command registration is logged in one line and the server still starts", async () => {
  const port = await freePort();
  Object.assign(process.env, {
    TELEGRAM_BOT_TOKEN: "123:fake",
    DATA_DIR: mkdtempSync(join(tmpdir(), "wya-server-test-")),
    DEV_SESSION: "0",
    HOST: "127.0.0.1",
    PORT: String(port),
  });
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});

  const methods: string[] = [];
  let bot: Bot | undefined;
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

  const running = import("../src/index.ts"); // resolves when the bot stops
  await vi.waitFor(() => expect(methods).toContain("getUpdates"), { timeout: 10_000 });
  expect(methods).toContain("setMyCommands");
  const health = await fetch(`http://127.0.0.1:${port}/health`);
  expect([health.status, await health.json()]).toEqual([200, { ok: true, telegram: "ok" }]);
  expect(errors.mock.calls).toEqual([["Command menu not registered: menu refused"]]);
  await bot!.stop();
  await running;
});
