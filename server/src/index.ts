import { serve } from "@hono/node-server";
import { config } from "./config.js";
import { createBot } from "./bot.js";
import { createHttpApp } from "./http.js";
import { allSessions, currentFriendMessage, ensureDevSession, expireIfEnded, restorePairings } from "./sessions.js";

process.on("unhandledRejection", (err) => console.error("ERROR unhandled rejection:", err));

restorePairings(); // logs "PAIRINGS loaded N" (no chat ids)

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

const dev = ensureDevSession(config.devCode, config.wearerName);
console.log(
  `Bot @${username} ready. Dev session ${dev.code} for ${dev.wearerName} ` +
    `(${dev.friendChatId === null ? "not paired yet" : `paired with ${dev.friendName}`}).`,
);
console.log(`Friend link: ${friendLink(config.devCode)}`);

const app = createHttpApp({
  friendLink,
  sendToFriend: (chatId, text) => bot.api.sendMessage(chatId, text),
});
const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`HTTP API on http://localhost:${info.port}`);
});
server.on("error", (err) => {
  console.error(`HTTP server error (is port ${config.port} already in use?):`, err.message);
  process.exit(1);
});

// Stop signal (b): sweep for live periods that have ended.
setInterval(() => {
  for (const session of allSessions()) {
    expireIfEnded(session);
    currentFriendMessage(session); // drops friend messages older than 10 minutes
  }
}, 5_000);

async function shutdown(): Promise<void> {
  await bot.stop();
  process.exit(0);
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

await bot.start({
  allowed_updates: ["message", "edited_message"],
  onStart: () => console.log("Bot is polling Telegram (long polling)."),
});
