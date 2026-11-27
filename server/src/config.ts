import { fileURLToPath } from "node:url";

// Load server/.env (if present) into process.env. Real environment variables win.
const envPath = fileURLToPath(new URL("../.env", import.meta.url));
try {
  process.loadEnvFile(envPath);
} catch {
  // No .env file (e.g. in Docker): use the real environment and defaults.
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const env = (name: string) => (process.env[name] ?? "").trim();

const token = env("TELEGRAM_BOT_TOKEN");
if (!token) {
  fail(`TELEGRAM_BOT_TOKEN is empty. Paste your bot token from @BotFather into ${envPath} and start again.`);
}

const port = Number(env("PORT") || 8787);
if (!Number.isInteger(port) || port <= 0 || port > 65535) {
  fail(`PORT must be a number between 1 and 65535 (got "${env("PORT")}").`);
}

const staleSeconds = Number(env("STALE_SECONDS") || 120);
if (!Number.isFinite(staleSeconds) || staleSeconds <= 0) {
  fail(`STALE_SECONDS must be a positive number (got "${env("STALE_SECONDS")}").`);
}

// Optional development session with a fixed code and wearer key. Default OFF.
const devSession = env("DEV_SESSION") === "1";
const devCode = (env("DEV_CODE") || "DEMO01").toUpperCase();
const devWearerKey = env("DEV_WEARER_KEY");
if (devSession) {
  if (!/^[A-Z0-9]{6,12}$/.test(devCode)) fail(`DEV_CODE must be 6-12 letters or digits (got "${devCode}").`);
  if (!/^[A-Za-z0-9_-]{32,200}$/.test(devWearerKey)) {
    fail("DEV_SESSION=1 needs DEV_WEARER_KEY: at least 32 characters of A-Z, a-z, 0-9, _ or -.");
  }
}

export const config = {
  token,
  port,
  /** Listen on all interfaces (needed in containers and for phones on the LAN). */
  host: env("HOST") || "0.0.0.0",
  /** Folder for sessions.json. Default: server/data. */
  dataDir: env("DATA_DIR") || fileURLToPath(new URL("../data", import.meta.url)),
  devSession,
  devCode,
  devWearerKey,
  devWearerName: env("WEARER_NAME") || "Minos",
  /** "1" = log raw location updates from PAIRED chats (dev aid; includes coordinates). */
  debugRaw: env("DEBUG_RAW") === "1",
  /** "1" = LOC and other log lines include coordinates and friend names. Default off. */
  logCoords: env("LOG_COORDS") === "1",
  /** Status becomes "stale" after this many seconds without any update. */
  staleSeconds,
  /** Extra allowed CORS origins, comma-separated. "*" allows any; "null" allows file:// pages. */
  allowedOrigins: env("ALLOWED_ORIGINS")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
  /** Allow localhost and private-LAN http origins (development). Default on; set 0 in production. */
  allowDevOrigins: env("ALLOW_DEV_ORIGINS") !== "0",
  /** "1" when behind exactly one reverse proxy: client IP = last X-Forwarded-For entry. */
  trustProxy: env("TRUST_PROXY") === "1",
  envPath,
};
