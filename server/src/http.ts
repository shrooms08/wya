import { Hono } from "hono";
import { cors } from "hono/cors";
import {
  createSession,
  currentFriendMessage,
  expireIfEnded,
  getSession,
  isGoodAccuracy,
  secondsSince,
  statusOf,
} from "./sessions.js";

function iso(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString();
}

/** Preset replies. Free text is never accepted. */
const REPLIES = {
  where_are_you: "Where are you? Share your live location: paperclip, Location, Share My Live Location.",
  on_my_way: "On my way",
  where_exactly: "Where exactly?",
  i_see_you: "I can see you",
} as const;

/** Reply rate limit per session: at most one every 2 s and 20 per minute. Memory only. */
const REPLY_MIN_GAP_MS = 2000;
const REPLY_MAX_PER_MINUTE = 20;
const replyTimes = new Map<string, number[]>();

/** Returns seconds to wait if over the limit, else records this reply and returns 0. */
function replyRateLimit(code: string, now = Date.now()): number {
  const times = (replyTimes.get(code) ?? []).filter((t) => now - t < 60_000);
  const last = times[times.length - 1];
  if (last !== undefined && now - last < REPLY_MIN_GAP_MS) return Math.ceil((REPLY_MIN_GAP_MS - (now - last)) / 1000);
  if (times.length >= REPLY_MAX_PER_MINUTE) return Math.ceil((60_000 - (now - times[0])) / 1000);
  times.push(now);
  replyTimes.set(code, times);
  return 0;
}

export interface HttpDeps {
  friendLink: (code: string) => string;
  sendToFriend: (chatId: number, text: string) => Promise<unknown>;
}

async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await req.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function createHttpApp({ friendLink, sendToFriend }: HttpDeps): Hono {
  const app = new Hono();
  app.use("*", cors()); // open to all origins for now

  app.get("/health", (c) => c.json({ ok: true }));

  app.post("/api/session", async (c) => {
    const body = await readJson(c.req.raw);
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 64) {
      return c.json({ ok: false, error: "name is required (1-64 characters)" }, 400);
    }
    const session = createSession(name);
    if (!session) return c.json({ ok: false, error: "too many sessions, try again later" }, 503);
    return c.json({ code: session.code, link: friendLink(session.code) });
  });

  app.get("/api/state", (c) => {
    const now = Date.now();
    const session = getSession(c.req.query("code") ?? "");
    if (session) expireIfEnded(session, now);
    const status = statusOf(session, now);
    const loc = status === "live" || status === "stale" ? session?.location ?? null : null;
    const lastHeardAt = session?.lastHeardAt ?? null;
    const message = session && session.friendChatId !== null ? currentFriendMessage(session, now) : null;
    return c.json({
      paired: session?.friendChatId != null,
      // While "friend_left", the name of the friend who left.
      friendName: (status === "friend_left" ? session?.leftFriendName : session?.friendName) ?? null,
      status,
      lat: loc?.lat ?? null,
      lon: loc?.lon ?? null,
      /** Accuracy (m) of the returned coordinates; null if unknown. */
      accuracy: loc?.accuracy ?? null,
      heading: loc?.heading ?? null,
      /** Quality of the returned coordinates. */
      signal: loc ? (isGoodAccuracy(loc.accuracy) ? "good" : "weak") : null,
      /** Telegram time of the returned coordinates. */
      positionAt: iso(loc?.fixAt ?? null),
      /** Telegram time of the latest update (may be newer than positionAt). */
      lastHeardAt: iso(lastHeardAt),
      serverTime: iso(now),
      // Kept for compatibility: same as lastHeardAt.
      updatedAt: iso(lastHeardAt),
      secondsSinceUpdate: secondsSince(lastHeardAt, now),
      /** The friend's latest text (max 80 chars), for 10 minutes after it was sent; or null. */
      friendMessage: message ? { id: message.messageId, text: message.text, at: iso(message.at) } : null,
    });
  });

  app.post("/api/reply", async (c) => {
    const body = await readJson(c.req.raw);
    const code = typeof body?.code === "string" ? body.code : "";
    const key = typeof body?.key === "string" ? body.key : "";
    if (!Object.hasOwn(REPLIES, key)) {
      return c.json({ ok: false, error: `key must be one of: ${Object.keys(REPLIES).join(", ")}` }, 400);
    }
    const session = getSession(code);
    if (!session) return c.json({ ok: false, error: "unknown_code" }, 404);
    if (session.friendChatId === null) return c.json({ ok: false, error: "not_paired" }, 409);
    const waitSeconds = replyRateLimit(session.code);
    if (waitSeconds > 0) {
      return c.json(
        { ok: false, error: "rate_limited", message: "Too many replies. Wait a moment.", retryAfterSeconds: waitSeconds },
        429,
      );
    }

    const text = REPLIES[key as keyof typeof REPLIES];
    try {
      await sendToFriend(session.friendChatId, `${session.wearerName}: ${text}`);
    } catch (err) {
      console.error("ERROR sending reply to friend:", err);
      return c.json({ ok: false, error: "telegram_send_failed" }, 502);
    }
    return c.json({ ok: true });
  });

  app.onError((err, c) => {
    console.error("ERROR in HTTP handler:", err);
    return c.json({ ok: false, error: "internal_error" }, 500);
  });

  return app;
}
