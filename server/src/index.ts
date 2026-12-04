import { serve } from "@hono/node-server";
import { GrammyError } from "grammy";
import { config } from "./config.js";
import { createBot, registerCommands, sendText } from "./bot.js";
import { createHttpApp } from "./http.js";
import {
  allSessions,
  currentFriendMessage,
  ensureDevSession,
  expireIfEnded,
  migrateLegacyPairings,
  restoreSessions,
  sweepExpiredSessions,
} from "./sessions.js";

process.on("unhandledRejection", (err) => console.error("ERROR unhandled rejection:", err instanceof Error ? err.message : err));

restoreSessions(); // logs "SESSIONS loaded N" (no chat ids, no keys)

const bot = createBot(config.token);

// Telegram connection state, reported by GET /health. The HTTP server starts first so the
// platform can always reach /health; the API refuses requests until Telegram is connected.
type TelegramState = "starting" | "ok" | "token_rejected" | "unreachable";
let telegram: TelegramState = "starting";
let username: string | null = null;
const friendLink = (code: string) => `https://t.me/${username}?start=${code}`;

const app = createHttpApp({
  friendLink,
  sendToFriend: (chatId, text) => sendText(bot.api, chatId, text),
  notifyFriend: (chatId, text) => {
    sendText(bot.api, chatId, text).catch(() => undefined);
  },
  allowedOrigins: config.allowedOrigins,
  allowDevOrigins: config.allowDevOrigins,
  trustProxy: config.trustProxy,
  status: () => ({ ok: telegram === "ok", telegram }),
});
const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  console.log(`HTTP API on http://${config.host}:${info.port}`);
});
server.on("error", (err) => {
  console.error(`HTTP server error (is port ${config.port} already in use?):`, err.message);
  process.exit(1);
});

let fastSweep: ReturnType<typeof setInterval> | null = null;
let slowSweep: ReturnType<typeof setInterval> | null = null;
let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.log(`${signal}: shutting down`);
  if (fastSweep) clearInterval(fastSweep);
  if (slowSweep) clearInterval(slowSweep);
  const force = setTimeout(() => process.exit(0), 5_000); // never hang
  force.unref();
  server.close();
  try {
    if (telegram === "ok") await bot.stop();
  } catch {
    // ignore
  }
  process.exit(0);
}
process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

/**
 * getMe. A token Telegram rejects (401/404) is reported once and not retried: the process
 * keeps serving /health (503, telegram "token_rejected") until the variable is fixed and the
 * service restarts. Network problems are retried with a growing delay.
 */
async function connectTelegram(): Promise<boolean> {
  for (let attempt = 1; !stopping; attempt++) {
    try {
      await bot.init();
      return true;
    } catch (err) {
      if (err instanceof GrammyError && (err.error_code === 401 || err.error_code === 404)) {
        telegram = "token_rejected";
        console.error(
          "Telegram rejected the bot token (getMe failed). Check TELEGRAM_BOT_TOKEN " +
            `(environment variable, or ${config.envPath} locally). /health reports 503 until it is fixed.`,
        );
        return false;
      }
      telegram = "unreachable";
      const wait = Math.min(60, 5 * attempt);
      console.error(`Telegram not reachable (attempt ${attempt}): ${err instanceof Error ? err.message : err}. Retrying in ${wait} s.`);
      await new Promise((r) => setTimeout(r, wait * 1000));
    }
  }
  return false;
}

if (await connectTelegram()) {
  username = bot.botInfo.username ?? null;
  if (!username) {
    console.error("getMe returned no bot username; cannot build the friend link.");
    process.exit(1);
  }
  if (config.devSession) {
    const dev = ensureDevSession(config.devCode, config.devWearerName, config.devWearerKey);
    console.log(`DEV session ${dev.code} enabled (DEV_SESSION=1). Friend link: ${friendLink(dev.code)}`);
  } else {
    console.log("No dev session (DEV_SESSION=0). Create sessions from the app.");
  }
  migrateLegacyPairings();
  sweepExpiredSessions();

  // Stop signal (b), friend-message expiry: every 5 s. Old sessions: every 10 minutes.
  fastSweep = setInterval(() => {
    for (const session of allSessions()) {
      expireIfEnded(session);
      currentFriendMessage(session); // drops friend messages older than 10 minutes
    }
  }, 5_000);
  slowSweep = setInterval(() => sweepExpiredSessions(), 10 * 60_000);

  void registerCommands(bot.api); // not awaited: must never delay or stop startup

  telegram = "ok";
  console.log(`Bot @${username} ready.`);
  await bot.start({
    allowed_updates: ["message", "edited_message"],
    onStart: () => console.log("Bot is polling Telegram (long polling)."),
  });
}
