import { config } from "./config.js";

/** Local wall-clock time, e.g. 14:03:27. */
export function hhmmss(ms = Date.now()): string {
  return new Date(ms).toTimeString().slice(0, 8);
}

/** Who to name in log lines: the friend's name only with LOG_COORDS=1, otherwise "friend". */
export function who(name: string | null | undefined): string {
  return config.logCoords ? (name ?? "?") : "friend";
}

export function logStop(signal: "a" | "b", whom: string, detail: string): void {
  console.log(`STOP (${signal}) ${hhmmss()} ${whom}: ${detail}`);
}
