/** Sliding-window rate limiter, in memory. `hit` records an allowed request. */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();
  private lastSweep = 0;

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  /** Returns 0 if allowed (and records it), else milliseconds to wait. */
  hit(key: string, now = Date.now()): number {
    this.sweep(now);
    const times = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (times.length >= this.limit) {
      this.hits.set(key, times);
      return this.windowMs - (now - times[0]);
    }
    times.push(now);
    this.hits.set(key, times);
    return 0;
  }

  /** Drop keys with no recent hits so the map cannot grow without bound. */
  private sweep(now: number): void {
    if (now - this.lastSweep < 60_000) return;
    this.lastSweep = now;
    for (const [key, times] of this.hits) {
      if (!times.length || now - times[times.length - 1] >= this.windowMs) this.hits.delete(key);
    }
  }
}
