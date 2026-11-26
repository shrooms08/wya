/** Local wall-clock time, e.g. 14:03:27. */
export function hhmmss(ms = Date.now()): string {
  return new Date(ms).toTimeString().slice(0, 8);
}

export function logStop(signal: "a" | "b", who: string, detail: string): void {
  console.log(`STOP (${signal}) ${hhmmss()} ${who}: ${detail}`);
}
