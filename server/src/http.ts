import { Hono } from "hono";
import { cors } from "hono/cors";
import { createSession, expireIfEnded, getSession, isGoodAccuracy, secondsSince, statusOf } from "./sessions.js";

function iso(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString();
}

/** Preset replies. Free text is never accepted. */
const REPLIES = {
  where_are_you: "Where are you?",
  on_my_way: "On my way",
  where_exactly: "Where exactly?",
  i_see_you: "I can see you",
} as const;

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
    return c.json({
      paired: session?.friendChatId != null,
      friendName: session?.friendName ?? null,
      status,
      lat: loc?.lat ?? null,
      lon: loc?.lon ?? null,
      /** Accuracy (m) of the returned coordinates; null if unknown. */
      accuracy: loc?.accuracy ?? null,
      heading: loc?.heading ?? null,
      /** Quality of the returned coordinates. */
      signal: loc ? (isGoodAccuracy(loc.accuracy) ? "good" : "weak") : null,
      /** When the returned coordinates were received. */
      positionAt: iso(loc?.receivedAt ?? null),
      /** When any update last arrived (may be newer than positionAt). */
      lastHeardAt: iso(lastHeardAt),
      serverTime: iso(now),
      // Kept for compatibility: same as lastHeardAt.
      updatedAt: iso(lastHeardAt),
      secondsSinceUpdate: secondsSince(lastHeardAt, now),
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
