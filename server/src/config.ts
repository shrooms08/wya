import { fileURLToPath } from "node:url";

// Load server/.env (if present) into process.env. Existing env vars win.
const envPath = fileURLToPath(new URL("../.env", import.meta.url));
try {
  process.loadEnvFile(envPath);
} catch {
  // No .env file: fall through to defaults / real environment.
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const token = (process.env.TELEGRAM_BOT_TOKEN ?? "").trim();
if (!token) {
  fail(`TELEGRAM_BOT_TOKEN is empty. Paste your bot token from @BotFather into ${envPath} and start again.`);
}

const port = Number(process.env.PORT || 8787);
if (!Number.isInteger(port) || port <= 0 || port > 65535) {
  fail(`PORT must be a number between 1 and 65535 (got "${process.env.PORT}").`);
}

const devCode = (process.env.DEV_CODE || "DEMO01").trim().toUpperCase();
if (!/^[A-Z0-9]{6}$/.test(devCode)) {
  fail(`DEV_CODE must be exactly 6 uppercase letters or digits (got "${devCode}").`);
}

const staleSeconds = Number(process.env.STALE_SECONDS || 120);
if (!Number.isFinite(staleSeconds) || staleSeconds <= 0) {
  fail(`STALE_SECONDS must be a positive number (got "${process.env.STALE_SECONDS}").`);
}

export const config = {
  token,
  port,
  wearerName: (process.env.WEARER_NAME || "Minos").trim(),
  devCode,
  /** "1" = log raw location updates from PAIRED chats (dev aid). Default off. */
  debugRaw: (process.env.DEBUG_RAW ?? "0").trim() === "1",
  /** Status becomes "stale" after this many seconds without any update. */
  staleSeconds,
  envPath,
};
