import { haversineMeters, initialBearingDeg, type LatLon } from './geo'
import { getPosition, getStatus, subscribe as subscribePosition } from './position'

/*
 * Wearer heading in degrees from true north, or none.
 * The hardware has no compass, so heading means DIRECTION OF TRAVEL:
 *  A. phone: the location payload's heading, while speed > 0.5 m/s (Phone position source);
 *  B. derived: bearing from the most recent earlier position >= 8 m away and <= 20 s old;
 *  C. simulated: set from the phone-side panel (turn buttons, steps, walking).
 * A heading expires 20 s after the wearer last moved.
 */
export type HeadingSource = 'phone' | 'derived' | 'simulated'

export interface Heading {
  deg: number
  source: HeadingSource
  /** When the wearer last moved in this heading (ms). */
  at: number
}

export const MIN_PHONE_SPEED = 0.5 // m/s
export const DERIVE_MIN_METERS = 8
export const DERIVE_MAX_AGE_MS = 20_000
export const HEADING_TTL_MS = 20_000
/** A derived heading does not replace a phone/simulated heading this fresh (it only refreshes it). */
const EXPLICIT_PRIORITY_MS = 3_000

/** Pure, clock-injected heading logic (unit tested). */
export class HeadingTracker {
  private history: { p: LatLon; t: number }[] = []
  private current: Heading | null = null

  /** A new wearer position. May derive a heading from the recent history. */
  addPosition(p: LatLon, t: number): void {
    for (let i = this.history.length - 1; i >= 0; i--) {
      const q = this.history[i]
      if (t - q.t > DERIVE_MAX_AGE_MS) break
      if (haversineMeters(q.p, p) >= DERIVE_MIN_METERS) {
        this.set(initialBearingDeg(q.p, p), 'derived', t)
        break
      }
    }
    this.history.push({ p, t })
    while (this.history.length && t - this.history[0].t > DERIVE_MAX_AGE_MS) this.history.shift()
    if (this.history.length > 300) this.history.shift()
  }

  /** Source A: a phone fix's heading counts only while actually moving. */
  addPhoneFix(heading: number | null | undefined, speed: number | null | undefined, t: number): void {
    if (heading == null || speed == null || !Number.isFinite(heading) || speed <= MIN_PHONE_SPEED) return
    this.set(heading, 'phone', t)
  }

  /** Source C: simulated heading from the panel. */
  setSimulated(deg: number, t: number): void {
    this.set(deg, 'simulated', t)
  }

  /** A jump that is not movement (e.g. a typed test position): forget the position history. */
  resetHistory(): void {
    this.history = []
  }

  clear(): void {
    this.history = []
    this.current = null
  }

  get(now: number): Heading | null {
    if (!this.current || now - this.current.at > HEADING_TTL_MS) return null
    return this.current
  }

  private set(deg: number, source: HeadingSource, t: number): void {
    const cur = this.current
    if (source === 'derived' && cur && cur.source !== 'derived' && t - cur.at < EXPLICIT_PRIORITY_MS) {
      cur.at = t // moving confirms the explicit heading
      return
    }
    this.current = { deg: ((deg % 360) + 360) % 360, source, at: t }
  }
}

// ---------- App wiring ----------

const tracker = new HeadingTracker()
const listeners = new Set<() => void>()
let lastPos: LatLon | null = null
let lastPhoneFixAt: number | null = null
let lastSource = getStatus().source
let started = false

function notify(): void {
  for (const l of listeners) l()
}

function onPositionChange(): void {
  const st = getStatus()
  const now = Date.now()
  if (st.source !== lastSource) {
    tracker.clear() // never mix headings from different sources
    lastSource = st.source
    lastPos = null
  }
  const p = getPosition()
  if (st.source === 'phone') {
    if (st.phoneFix && st.phoneFixAt !== lastPhoneFixAt && p) {
      lastPhoneFixAt = st.phoneFixAt
      tracker.addPosition(p, now)
      tracker.addPhoneFix(st.phoneFix.heading, st.phoneFix.speed, now)
    }
  } else if (p && (!lastPos || p.lat !== lastPos.lat || p.lon !== lastPos.lon)) {
    tracker.addPosition(p, now)
  }
  lastPos = p
  notify()
}

/** Start following the position module (idempotent). */
export function initHeading(): void {
  if (started) return
  started = true
  subscribePosition(onPositionChange)
}

export function getHeading(now = Date.now()): Heading | null {
  return tracker.get(now)
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Simulated heading (panel). Ignored while the position source is the phone. */
export function setSimulatedHeading(deg: number): void {
  if (getStatus().source !== 'simulated') return
  tracker.setSimulated(deg, Date.now())
  notify()
}

/** Call before a test-position jump that is not a step, so it is not read as movement. */
export function noteTeleport(): void {
  tracker.resetHistory()
}
