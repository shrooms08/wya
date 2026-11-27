import { Bot, type Context } from "grammy";
import type { Location, Message } from "grammy/types";
import { config } from "./config.js";
import { hhmmss, logStop } from "./log.js";
import {
  LIVE_PERIOD_INDEFINITE,
  getSession,
  getSessionByFriendChat,
  markStopped,
  pairFriend,
  recordFix,
  unpairFriend,
  type Session,
} from "./sessions.js";

const UNPAIRED_REPLY =
  "I do not know who you are sharing with yet. Open the link you were sent and tap Start, " +
  "then share your live location again.";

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
  dm.on("message:location", onNewLocation);
  dm.on("edited_message:location", onEditedLocation);

  // One bad update must never crash the process.
  bot.catch((err) => {
    console.error(`ERROR handling update ${err.ctx.update.update_id}:`, err.error);
  });

  return bot;
}

async function onStart(ctx: Context): Promise<void> {
  const code = String(ctx.match ?? "").trim().toUpperCase();
  const session = code ? getSession(code) : undefined;
  if (!session || !ctx.chat) {
    await ctx.reply("This link is invalid or has expired. Ask for a new one.");
    return;
  }
  const friendName = ctx.from?.first_name || "Friend";
  pairFriend(session, ctx.chat.id, friendName);
  lastUnpairedReplyAt.delete(ctx.chat.id);
  console.log(`PAIR ${hhmmss()} ${friendName} -> session ${session.code} (${session.wearerName})`);
  await ctx.reply(
    `${session.wearerName} is trying to find you. Share your LIVE location here: ` +
      "tap the attach (paperclip) icon, Location, then Share My Live Location, " +
      "and pick a duration. You can stop anytime. Send /stop to unpair.",
  );
}

async function onStop(ctx: Context): Promise<void> {
  const session = ctx.chat ? getSessionByFriendChat(ctx.chat.id) : undefined;
  if (!session) {
    await ctx.reply("You are not paired with anyone.");
    return;
  }
  const { wearerName, friendName, code } = session;
  unpairFriend(session);
  console.log(`UNPAIR ${hhmmss()} ${friendName} from session ${code}`);
  await ctx.reply(`You are unpaired. ${wearerName} can no longer see your location.`);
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
  await ctx.reply(UNPAIRED_REPLY);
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
    await ctx.reply("That is a one-time pin. Please choose Share My Live Location instead.");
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
      logStop("a", session.friendName ?? "?", "edited_message without live_period");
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
    console.log(`OLD ${hhmmss(at)} ${session.friendName}: older than latest update, ignored`);
    return;
  }
  if (outcome === "expired") return; // logged as STOP (b) by recordFix

  if (resumed) console.log(`RESUME ${session.friendName}`);
  const gap = previousAt === null ? "-" : `${Math.round((at - previousAt) / 1000)}s`;
  const late = now - at > LATE_AFTER_MS ? ` late=${Math.round((now - at) / 1000)}s` : "";
  console.log(
    `LOC ${hhmmss(at)} ${session.friendName} ${loc.latitude} ${loc.longitude} ` +
      `acc=${loc.horizontal_accuracy ?? "?"} gap=${gap}${late}` +
      (outcome === "held" ? " weak, kept previous good fix" : ""),
  );

  if (!wasLive && !resumed) {
    await ctx.api.sendMessage(msg.chat.id, `Sharing with ${session.wearerName}. Stop anytime from this chat.`);
  }
}
