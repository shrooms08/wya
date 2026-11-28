import { getConnInfo } from "@hono/node-server/conninfo";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { bearerToken } from "./keys.js";
import { RateLimiter } from "./ratelimit.js";
import {
  createSession,
  currentFriendMessage,
  deleteSession,
  expireIfEnded,
  getSessionByKey,
  isGoodAccuracy,
  rotateCode,
  secondsSince,
  statusOf,
  touch,
  wearerUnpairs,
  type Session,
} from "./sessions.js";

/*
 * HTTP API. Wearer endpoints require "Authorization: Bearer <wearerKey>" and find the
 * session from that key; the public code alone never returns anything. CORS is a second
 * layer only; the bearer key is the real protection.
 */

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

export interface HttpDeps {
  friendLink: (code: string) => string;
  sendToFriend: (chatId: number, text: string) => Promise<unknown>;
  /** Best-effort notice to the friend (never throws). */
  notifyFriend?: (chatId: number, text: string) => void;
  allowedOrigins?: string[];
  allowDevOrigins?: boolean;
  trustProxy?: boolean;
  /** Per-second limits (defaults 20 per IP, 2 state polls per key). Tests may raise them. */
  limits?: { ipPerSecond?: number; statePerSecond?: number };
  /** Readiness (Telegram connected). While not ok, /health answers 503 and /api/* is refused. */
  status?: () => { ok: boolean; telegram: string };
}

const BODY_LIMIT_BYTES = 4 * 1024;

const DEV_ORIGIN =
  /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(:\d{1,5})?$/;

/** 1-20 characters after trimming; control and invisible formatting characters removed. */
export function cleanName(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const name = input
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "") // control, invisible formatting, line/paragraph separators
    .replace(/\s+/g, " ")
    .trim();
  return name.length >= 1 && [...name].length <= 20 ? name : null;
}

async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await req.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

type Env = { Variables: { session: Session } };

export function createHttpApp(deps: HttpDeps): Hono<Env> {
  const { friendLink, sendToFriend, notifyFriend, allowedOrigins = [], allowDevOrigins = true, trustProxy = false } = deps;
  const app = new Hono<Env>();
  const limits = {
    ip: new RateLimiter(deps.limits?.ipPerSecond ?? 20, 1000), // modest global limit per IP: 20 requests/s
    state: new RateLimiter(deps.limits?.statePerSecond ?? 2, 1000), // GET /api/state: 2/s per wearer key
    create: new RateLimiter(5, 60 * 60 * 1000), // POST /api/session: 5/h per IP
    replyGap: new RateLimiter(1, 2000), // replies: one every 2 s ...
    replyMinute: new RateLimiter(20, 60_000), // ... and 20 per minute
  };
  const rejectedOrigins = new Set<string>();

  const clientIp = (c: Context): string => {
    if (trustProxy) {
      const last = c.req
        .header("x-forwarded-for")
        ?.split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .pop();
      if (last) return last; // the entry added by our own proxy
    }
    try {
      return getConnInfo(c).remote.address ?? "unknown";
    } catch {
      return "unknown"; // e.g. in-process requests during tests
    }
  };

  const tooMany = (c: Context, waitMs: number, message = "Too many requests. Wait a moment.") => {
    const retryAfterSeconds = Math.max(1, Math.ceil(waitMs / 1000));
    c.header("Retry-After", String(retryAfterSeconds));
    return c.json({ ok: false, error: "rate_limited", message, retryAfterSeconds }, 429);
  };

  // ---------- Middleware ----------
  app.use("*", secureHeaders({ crossOriginResourcePolicy: "cross-origin" }));
  app.use(
    "*",
    cors({
      origin: (origin) => {
        if (!origin) return null;
        if (allowedOrigins.includes("*") || allowedOrigins.includes(origin)) return origin;
        if (allowDevOrigins && DEV_ORIGIN.test(origin)) return origin;
        if (!rejectedOrigins.has(origin) && rejectedOrigins.size < 50) {
          rejectedOrigins.add(origin);
          console.log(`CORS rejected origin ${JSON.stringify(origin)} (add it to ALLOWED_ORIGINS if it is your app)`);
        }
        return null;
      },
      allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
      allowHeaders: ["Authorization", "Content-Type"],
      maxAge: 600,
    }),
  );
  app.use("*", async (c, next) => {
    const wait = limits.ip.hit(clientIp(c));
    if (wait > 0) return tooMany(c, wait);
    await next();
  });
  app.use(
    "/api/*",
    bodyLimit({ maxSize: BODY_LIMIT_BYTES, onError: (c) => c.json({ ok: false, error: "body_too_large" }, 413) }),
  );

  /** Wearer auth: Bearer key -> session. Unknown or missing key: 401. */
  const wearer = async (c: Context<Env>, next: () => Promise<void>) => {
    const key = bearerToken(c.req.header("authorization"));
    const session = key ? getSessionByKey(key) : undefined;
    if (!session) return c.json({ ok: false, error: "unauthorized" }, 401);
    c.set("session", session);
    touch(session);
    await next();
  };

  const notify = (s: Session, text: string) => {
    if (s.friendChatId !== null) notifyFriend?.(s.friendChatId, text);
  };

  // ---------- Routes ----------
  const readiness = deps.status ?? (() => ({ ok: true, telegram: "ok" }));
  app.get("/health", (c) => {
    const s = readiness();
    return c.json({ ok: s.ok, telegram: s.telegram }, s.ok ? 200 : 503);
  });
  app.use("/api/*", async (c, next) => {
    if (!readiness().ok) return c.json({ ok: false, error: "not_ready", message: "The server is starting. Try again shortly." }, 503);
    await next();
  });

  app.post("/api/session", async (c) => {
    const body = await readJson(c.req.raw);
    const name = cleanName(body?.name);
    if (!name) return c.json({ ok: false, error: "invalid_name", message: "Name must be 1 to 20 characters." }, 400);
    const wait = limits.create.hit(clientIp(c));
    if (wait > 0) return tooMany(c, wait, "Too many new links from here. Try again later.");
    const created = createSession(name);
    if (!created) return c.json({ ok: false, error: "server_full" }, 503);
    const { session, wearerKey } = created;
    // The wearer key is returned exactly once, here. The server keeps only its hash.
    return c.json({ code: session.code, link: friendLink(session.code), wearerKey });
  });

  app.get("/api/state", wearer, (c) => {
    const session = c.get("session");
    const wait = limits.state.hit(session.keyHash);
    if (wait > 0) return tooMany(c, wait);
    const now = Date.now();
    expireIfEnded(session, now);
    const status = statusOf(session, now);
    const loc = status === "live" || status === "stale" ? session.location : null;
    const lastHeardAt = session.lastHeardAt;
    const message = session.friendChatId !== null ? currentFriendMessage(session, now) : null;
    return c.json({
      code: session.code,
      link: friendLink(session.code),
      paired: session.friendChatId !== null,
      // While "friend_left", the name of the friend who left.
      friendName: (status === "friend_left" ? session.leftFriendName : session.friendName) ?? null,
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

  app.post("/api/reply", wearer, async (c) => {
    const session = c.get("session");
    const body = await readJson(c.req.raw);
    const key = typeof body?.key === "string" ? body.key : "";
    if (!Object.hasOwn(REPLIES, key)) {
      return c.json({ ok: false, error: `key must be one of: ${Object.keys(REPLIES).join(", ")}` }, 400);
    }
    if (session.friendChatId === null) return c.json({ ok: false, error: "not_paired" }, 409);
    const gap = limits.replyGap.hit(session.keyHash);
    if (gap > 0) return tooMany(c, gap, "Too many replies. Wait a moment.");
    const minute = limits.replyMinute.hit(session.keyHash);
    if (minute > 0) return tooMany(c, minute, "Too many replies. Wait a moment.");

    try {
      await sendToFriend(session.friendChatId, `${session.wearerName}: ${REPLIES[key as keyof typeof REPLIES]}`);
    } catch (err) {
      console.error("ERROR sending reply to friend:", err instanceof Error ? err.message : err);
      return c.json({ ok: false, error: "telegram_send_failed" }, 502);
    }
    return c.json({ ok: true });
  });

  app.post("/api/session/unpair", wearer, (c) => {
    const session = c.get("session");
    notify(session, `${session.wearerName} ended this link. You are unpaired and can stop sharing your live location.`);
    wearerUnpairs(session);
    return c.json({ ok: true });
  });

  app.post("/api/session/rotate", wearer, (c) => {
    const session = c.get("session");
    notify(session, `${session.wearerName} made a new link. You are unpaired and can stop sharing your live location.`);
    const code = rotateCode(session);
    return c.json({ code, link: friendLink(code) });
  });

  app.delete("/api/session", wearer, (c) => {
    const session = c.get("session");
    notify(session, `${session.wearerName} stopped using Wya. You are unpaired and can stop sharing your live location.`);
    deleteSession(session);
    return c.json({ ok: true });
  });

  app.notFound((c) => c.json({ ok: false, error: "not_found" }, 404));
  // Never leak stack traces or internals.
  app.onError((err, c) => {
    console.error("ERROR in HTTP handler:", err instanceof Error ? err.message : err);
    return c.json({ ok: false, error: "internal_error" }, 500);
  });

  return app;
}
