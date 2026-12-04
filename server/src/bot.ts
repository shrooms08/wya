import { Bot, GrammyError, type Api, type Context } from "grammy";
import type { Location, Message } from "grammy/types";
import { config } from "./config.js";
import { hhmmss, logStop, who } from "./log.js";
import * as messages from "./messages.js";
import {
  LIVE_PERIOD_INDEFINITE,
  friendLeaves,
  getSessionByCode,
  getSessionByFriendChat,
  markStopped,
  pairFriend,
  recordFix,
  recordFriendMessage,
  type Session,
} from "./sessions.js";

/** Acknowledge friend text at most once per minute; hint about other content once per 10 min. */
const ACK_COOLDOWN_MS = 60 * 1000;
const OTHER_CONTENT_COOLDOWN_MS = 10 * 60 * 1000;
const lastAckAt = new Map<string, number>();
const lastOtherHintAt = new Map<string, number>();

/** Reply to an unpaired chat at most once per this window. */
const UNPAIRED_REPLY_COOLDOWN_MS = 10 * 60 * 1000;
const lastUnpairedReplyAt = new Map<number, number>();

/*
 * Bot API facts this file relies on (https://core.telegram.org/bots/api):
 * - Location.live_period: "Time relative to the message sending date, during which the
 *   location can be updated; in seconds. For active live locations only."
 * - Location.heading: "For active live locations only." horizontal_accuracy: meters, 0-1500.
 * - live_period 0x7FFFFFFF = "live locations that can be edited indefinitely".
 * - Live location updates arrive as edited_message updates for the same message.
 * Stop signal (a): an edit whose location no longer carries live_period. The docs do not
 * describe this explicitly; it was confirmed in real testing.
 *
 * PRIVACY: coordinates and raw updates from UNPAIRED chats are never logged.
 */

/** The one way a message reaches a friend: HTML, no link previews. `text` comes from messages.ts. */
export function sendText(api: Api, chatId: number, text: string) {
  return api.sendMessage(chatId, text, messages.SEND_OPTIONS);
}

const answer = (ctx: Context, text: string) => ctx.reply(text, messages.SEND_OPTIONS);

/** Telegram's command menu. Best effort: a failure is logged and never thrown. */
export async function registerCommands(api: Api): Promise<void> {
  try {
    await api.setMyCommands(messages.COMMANDS);
    console.log("Command menu registered.");
  } catch (err) {
    console.error(`Command menu not registered: ${err instanceof Error ? err.message : err}`);
  }
}

/**
 * Long polling that survives a deploy overlap. While an older copy of the bot is still polling,
 * Telegram answers 409 and grammY gives up; we wait (2, 4, 6 ... 15 s) and start again, so the
 * process and its HTTP server stay up. Logged once per overlap, again only if it drags on.
 */
export async function pollTelegram(bot: Bot, isStopping: () => boolean): Promise<void> {
  let attempt = 0;
  let announced = false;
  while (!isStopping()) {
    const startedAt = Date.now();
    try {
      await bot.start({
        allowed_updates: ["message", "edited_message"],
        onStart: () => {
          if (!announced) console.log("Bot is polling Telegram (long polling).");
          announced = true;
        },
      });
      return; // stopped on purpose
    } catch (err) {
      if (!(err instanceof GrammyError) || err.error_code !== 409) throw err;
      if (Date.now() - startedAt > 60_000) attempt = 0; // a new overlap, not the previous one
      attempt++;
      if (attempt % 10 === 1) console.log("Another copy of the bot is still polling Telegram (normal during a deploy). Retrying until it stops.");
      await new Promise((r) => setTimeout(r, Math.min(15, attempt * 2) * 1000));
    }
  }
}

export function createBot(token: string): Bot {
  const bot = new Bot(token);

  if (config.debugRaw) {
    // Dev aid only: prints raw updates (with coordinates) of PAIRED chats. Never stored.
    bot.use(async (ctx, next) => {
      const msg = ctx.update.message ?? ctx.update.edited_message;
      if (msg?.location && getSessionByFriendChat(msg.chat.id)) {
        console.log(`RAW ${JSON.stringify(ctx.update)}`);
      }
      await next();
    });
  }

  const dm = bot.chatType("private");
  dm.command("start", onStart);
  dm.command("stop", onStop);
  dm.command("help", async (ctx) => {
    await answer(ctx, messages.help());
  });
  dm.on("message:location", onNewLocation);
  dm.on("edited_message:location", onEditedLocation);
  dm.on("message:text", onFriendText);
  dm.on("message", onOtherContent); // photos, stickers, voice, files, ...

  // One bad update must never crash the process.
  bot.catch((err) => {
    console.error(`ERROR handling update ${err.ctx.update.update_id}:`, err.error);
  });

  return bot;
}

async function onStart(ctx: Context): Promise<void> {
  const code = String(ctx.match ?? "").trim().toUpperCase();
  if (!code) {
    await answer(ctx, messages.intro());
    return;
  }
  const session = getSessionByCode(code);
  if (!session || !ctx.chat) {
    await answer(ctx, messages.linkNotValid());
    return;
  }
  const friendName = ctx.from?.first_name || "Friend";
  // First Telegram user to open a link becomes the friend; nobody else can take it over.
  const result = pairFriend(session, ctx.chat.id, friendName);
  if (result === "taken") {
    console.log(`PAIR ${hhmmss()} refused: link already in use`);
    await answer(ctx, messages.linkInUse(session.wearerName));
    return;
  }
  lastUnpairedReplyAt.delete(ctx.chat.id);
  console.log(`PAIR ${hhmmss()} ${who(friendName)} ${result === "paired" ? "paired" : "reopened the link"}`);
  await answer(ctx, result === "paired" ? messages.welcome(session.wearerName) : messages.alreadyConnected(session.wearerName));
}

async function onStop(ctx: Context): Promise<void> {
  const session = ctx.chat ? getSessionByFriendChat(ctx.chat.id) : undefined;
  if (!session) {
    await answer(ctx, messages.notConnected());
    return;
  }
  const { wearerName, friendName } = session;
  friendLeaves(session);
  console.log(`UNPAIR ${hhmmss()} ${who(friendName)} sent /stop`);
  await answer(ctx, messages.disconnected(wearerName));
}

/**
 * Plain text from the paired friend: shown on the wearer's glasses for up to 10 minutes.
 * Kept in memory only and never logged (only its length is).
 */
async function onFriendText(ctx: Context): Promise<void> {
  const msg = ctx.message;
  if (!msg?.text) return;
  if (msg.entities?.some((e) => e.type === "bot_command" && e.offset === 0)) return; // unknown command
  const session = getSessionByFriendChat(msg.chat.id);
  if (!session) return;
  const at = msg.date * 1000;
  if (!recordFriendMessage(session, msg.text, at, msg.message_id)) return;
  console.log(`MSG ${hhmmss(at)} ${who(session.friendName)}: text (${session.lastFriendMessage?.text.length ?? 0} chars)`);
  const now = Date.now();
  if (now - (lastAckAt.get(session.code) ?? 0) >= ACK_COOLDOWN_MS) {
    lastAckAt.set(session.code, now);
    await answer(ctx, messages.shownOnGlasses(session.wearerName));
  }
}

/** Anything else from the paired friend (photo, sticker, voice, file...): a hint, at most once per 10 min. */
async function onOtherContent(ctx: Context): Promise<void> {
  const msg = ctx.message;
  if (!msg) return;
  const session = getSessionByFriendChat(msg.chat.id);
  if (!session) return;
  const now = Date.now();
  if (now - (lastOtherHintAt.get(session.code) ?? 0) < OTHER_CONTENT_COOLDOWN_MS) return;
  lastOtherHintAt.set(session.code, now);
  await answer(ctx, messages.onlyTextAndLocation());
}

/** Unpaired chat sent a NEW location message: hint at most once per 10 minutes. Logs nothing. */
async function replyUnpaired(ctx: Context, chatId: number): Promise<void> {
  const now = Date.now();
  const last = lastUnpairedReplyAt.get(chatId);
  if (last !== undefined && now - last < UNPAIRED_REPLY_COOLDOWN_MS) return;
  for (const [id, at] of lastUnpairedReplyAt) {
    if (now - at >= UNPAIRED_REPLY_COOLDOWN_MS) lastUnpairedReplyAt.delete(id);
  }
  lastUnpairedReplyAt.set(chatId, now);
  await answer(ctx, messages.unknownChat());
}

async function onNewLocation(ctx: Context): Promise<void> {
  const msg = ctx.message;
  const loc = msg?.location;
  if (!msg || !loc) return;

  const session = getSessionByFriendChat(msg.chat.id);
  if (!session) {
    await replyUnpaired(ctx, msg.chat.id);
    return;
  }
  if (loc.live_period === undefined) {
    await answer(ctx, messages.oneTimePin());
    return;
  }
  await applyLive(ctx, session, msg, loc, { resumed: false });
}

async function onEditedLocation(ctx: Context): Promise<void> {
  const msg = ctx.editedMessage;
  const loc = msg?.location;
  if (!msg || !loc) return;

  // Unpaired chat: ignore silently (never reply to edits, never log).
  const session = getSessionByFriendChat(msg.chat.id);
  if (!session) return;
  // Ignore edits to an older location message than the one we are tracking.
  if (session.liveMessageId !== null && msg.message_id !== session.liveMessageId) return;

  if (loc.live_period === undefined) {
    // Stop signal (a): only meaningful if we were actually tracking a live location.
    if (session.location) {
      logStop("a", who(session.friendName), "edited_message without live_period");
      markStopped(session);
    }
    return;
  }
  // Resume: an active live location we never saw start (e.g. after a server restart,
  // since message ids are memory only). Track it right away, without re-announcing.
  const resumed = session.liveMessageId === null;
  await applyLive(ctx, session, msg, loc, { resumed });
}

function liveUntilMs(msg: Message, livePeriod: number): number | null {
  if (livePeriod === LIVE_PERIOD_INDEFINITE) return null;
  // live_period is relative to the message sending date (msg.date, Unix seconds).
  return (msg.date + livePeriod) * 1000;
}

/** Arrivals later than this after their Telegram time are flagged "late=" in LOC lines. */
const LATE_AFTER_MS = 10_000;

async function applyLive(
  ctx: Context,
  session: Session,
  msg: Message,
  loc: Location,
  { resumed }: { resumed: boolean },
): Promise<void> {
  const now = Date.now();
  // The fix's time is Telegram's (edit_date, else date), not our arrival time:
  // after downtime Telegram delivers queued updates all at once.
  const at = (msg.edit_date ?? msg.date) * 1000;
  const wasLive = session.location !== null;
  const previousAt = session.lastHeardAt;

  const outcome = recordFix(
    session,
    {
      messageId: msg.message_id,
      at,
      lat: loc.latitude,
      lon: loc.longitude,
      accuracy: loc.horizontal_accuracy ?? null,
      heading: loc.heading ?? null,
      liveUntil: liveUntilMs(msg, loc.live_period ?? 0),
    },
    now,
  );

  if (outcome === "old") {
    console.log(`OLD ${hhmmss(at)} ${who(session.friendName)}: older than latest update, ignored`);
    return;
  }
  if (outcome === "expired") return; // logged as STOP (b) by recordFix

  if (resumed) console.log(`RESUME ${who(session.friendName)}`);
  const gap = previousAt === null ? "-" : `${Math.round((at - previousAt) / 1000)}s`;
  const late = now - at > LATE_AFTER_MS ? ` late=${Math.round((now - at) / 1000)}s` : "";
  console.log(
    // Coordinates and names only with LOG_COORDS=1 (local debugging).
    `LOC ${hhmmss(at)} ${who(session.friendName)} ${config.logCoords ? `${loc.latitude} ${loc.longitude} ` : ""}` +
      `acc=${loc.horizontal_accuracy ?? "?"} gap=${gap}${late}` +
      (outcome === "held" ? " weak, kept previous good fix" : ""),
  );

  if (!wasLive && !resumed) {
    await sendText(ctx.api, msg.chat.id, messages.sharing(session.wearerName));
  }
}
