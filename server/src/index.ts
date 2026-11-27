import { serve } from "@hono/node-server";
import { config } from "./config.js";
import { createBot } from "./bot.js";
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

try {
  await bot.init(); // calls getMe
} catch (err) {
  console.error(
    `Telegram rejected the bot token (getMe failed). Check TELEGRAM_BOT_TOKEN in ${config.envPath}.`,
    err instanceof Error ? err.message : err,
  );
  process.exit(1);
}

const username = bot.botInfo.username;
if (!username) {
  console.error("getMe returned no bot username; cannot build the friend link.");
  process.exit(1);
}
const friendLink = (code: string) => `https://t.me/${username}?start=${code}`;

if (config.devSession) {
  const dev = ensureDevSession(config.devCode, config.devWearerName, config.devWearerKey);
  console.log(`DEV session ${dev.code} enabled (DEV_SESSION=1). Friend link: ${friendLink(dev.code)}`);
} else {
  console.log("No dev session (DEV_SESSION=0). Create sessions from the app.");
}
migrateLegacyPairings();
sweepExpiredSessions();
console.log(`Bot @${username} ready.`);

const app = createHttpApp({
  friendLink,
  sendToFriend: (chatId, text) => bot.api.sendMessage(chatId, text),
  notifyFriend: (chatId, text) => {
    bot.api.sendMessage(chatId, text).catch(() => undefined);
  },
  allowedOrigins: config.allowedOrigins,
  allowDevOrigins: config.allowDevOrigins,
  trustProxy: config.trustProxy,
});
const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  console.log(`HTTP API on http://${config.host}:${info.port}`);
});
server.on("error", (err) => {
  console.error(`HTTP server error (is port ${config.port} already in use?):`, err.message);
  process.exit(1);
});

// Stop signal (b), friend-message expiry: every 5 s. Old sessions: every 10 minutes.
const fastSweep = setInterval(() => {
  for (const session of allSessions()) {
    expireIfEnded(session);
    currentFriendMessage(session); // drops friend messages older than 10 minutes
  }
}, 5_000);
const slowSweep = setInterval(() => sweepExpiredSessions(), 10 * 60_000);

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.log(`${signal}: shutting down`);
  clearInterval(fastSweep);
  clearInterval(slowSweep);
  const force = setTimeout(() => process.exit(0), 5_000); // never hang
  force.unref();
  server.close();
  try {
    await bot.stop();
  } catch {
    // ignore
  }
  process.exit(0);
}
process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

await bot.start({
  allowed_updates: ["message", "edited_message"],
  onStart: () => console.log("Bot is polling Telegram (long polling)."),
});
