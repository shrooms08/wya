import { AppLocationAccuracy, type AppLocation, type EvenAppBridge } from '@evenrealities/even_hub_sdk'
import type { LatLon } from './geo'

/*
 * Wearer position. One interface (getPosition, subscribe), two sources:
 * - "simulated" (default): set from the phone-side panel, persisted in localStorage.
 * - "phone": the phone's location via the SDK (getAppLocation + startAppLocationUpdates +
 *   onAppLocationChanged, SDK >= 0.0.11; needs the "location" permission in app.json).
 * If the phone source fails or is unavailable we record the reason, fall back to
 * "simulated", and never throw.
 */
export type PositionSource = 'simulated' | 'phone'
export type PhoneState = 'off' | 'starting' | 'active' | 'failed'

export interface PositionStatus {
  source: PositionSource
  phoneState: PhoneState
  /** Why the phone source failed (shown in the panel), or null. */
  phoneError: string | null
  /** Latest phone fix with every field the SDK delivered, or null. */
  phoneFix: AppLocation | null
  /** Local time (ms) the latest phone fix arrived. */
  phoneFixAt: number | null
}

export type Listener = () => void

const SIM_KEY = 'wya.simulatedPosition'
const SOURCE_KEY = 'wya.positionSource'
const BRIDGE_WAIT_MS = 5000
const FIRST_FIX_TIMEOUT_MS = 15000

function isLatLon(v: unknown): v is LatLon {
  const p = v as LatLon | null
  return (
    !!p &&
    typeof p.lat === 'number' &&
    typeof p.lon === 'number' &&
    Number.isFinite(p.lat) &&
    Number.isFinite(p.lon) &&
    Math.abs(p.lat) <= 90 &&
    Math.abs(p.lon) <= 180
  )
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStorage(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // Storage unavailable: keep working in memory only.
  }
}

function loadSimulated(): LatLon | null {
  try {
    const parsed: unknown = JSON.parse(readStorage(SIM_KEY) ?? 'null')
    return isLatLon(parsed) ? { lat: parsed.lat, lon: parsed.lon } : null
  } catch {
    return null
  }
}

let simulated: LatLon | null = loadSimulated()
let bridge: EvenAppBridge | null = null
let unsubscribePhone: (() => void) | null = null
let bridgeTimer: ReturnType<typeof setTimeout> | null = null
let firstFixTimer: ReturnType<typeof setTimeout> | null = null
let attempt = 0

const status: PositionStatus = {
  source: 'simulated',
  phoneState: 'off',
  phoneError: null,
  phoneFix: null,
  phoneFixAt: null,
}
const listeners = new Set<Listener>()

function notify(): void {
  for (const l of listeners) {
    try {
      l()
    } catch (err) {
      console.warn('Position listener failed:', err)
    }
  }
}

// ---------- Public interface ----------

/** The wearer's position from the active source, or null if unknown. */
export function getPosition(): LatLon | null {
  if (status.source === 'phone') {
    const f = status.phoneFix
    return f ? { lat: f.latitude, lon: f.longitude } : null
  }
  return simulated
}

/** Calls `listener` on every change of position or source state. Returns an unsubscribe function. */
export function subscribe(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getStatus(): Readonly<PositionStatus> {
  return status
}

export function getSimulatedPosition(): LatLon | null {
  return simulated
}

/** Simulated source: set (or clear) the test position. Ignores invalid values. */
export function setSimulatedPosition(position: LatLon | null): boolean {
  if (position !== null && !isLatLon(position)) return false
  simulated = position ? { lat: position.lat, lon: position.lon } : null
  writeStorage(SIM_KEY, simulated ? JSON.stringify(simulated) : null)
  notify()
  return true
}

/** Switch source. "phone" starts the SDK location feed; failure falls back to "simulated". */
export function setSource(source: PositionSource): void {
  if (source === status.source && !(source === 'phone' && status.phoneState === 'failed')) return
  writeStorage(SOURCE_KEY, source)
  if (source === 'simulated') {
    stopPhone()
    status.source = 'simulated'
    status.phoneState = 'off'
    status.phoneError = null
    notify()
    return
  }
  status.source = 'phone'
  status.phoneError = null
  status.phoneState = 'starting'
  notify()
  if (bridge) void startPhone()
  else {
    clearTimer('bridge')
    bridgeTimer = setTimeout(() => {
      if (!bridge && status.source === 'phone') fail('Even app bridge not available (not running inside the Even app or simulator).')
    }, BRIDGE_WAIT_MS)
  }
}

/** Called once the glasses bridge is ready. Restores the saved source choice. */
export function attachBridge(b: EvenAppBridge): void {
  bridge = b
  clearTimer('bridge')
  if (status.source === 'phone') void startPhone()
}

/** Restore the saved source choice at startup (phone starts when the bridge attaches). */
export function restoreSource(): void {
  if (readStorage(SOURCE_KEY) === 'phone') setSource('phone')
}

// ---------- Phone source ----------

function clearTimer(which: 'bridge' | 'fix'): void {
  if (which === 'bridge' && bridgeTimer) {
    clearTimeout(bridgeTimer)
    bridgeTimer = null
  }
  if (which === 'fix' && firstFixTimer) {
    clearTimeout(firstFixTimer)
    firstFixTimer = null
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} did not answer within ${Math.round(ms / 1000)} s`)), ms)
    promise.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e)),
    )
  })
}

function acceptPhoneFix(loc: AppLocation | null | undefined, myAttempt: number): void {
  if (myAttempt !== attempt || status.source !== 'phone') return
  if (!loc || !isLatLon({ lat: loc.latitude, lon: loc.longitude })) return
  clearTimer('fix')
  status.phoneFix = { ...loc }
  status.phoneFixAt = Date.now()
  status.phoneState = 'active'
  status.phoneError = null
  notify()
}

async function startPhone(): Promise<void> {
  const b = bridge
  if (!b) return
  stopPhone({ tellHost: false })
  const myAttempt = ++attempt
  status.phoneState = 'starting'
  notify()

  if (typeof b.startAppLocationUpdates !== 'function' || typeof b.onAppLocationChanged !== 'function') {
    return fail('This SDK build has no location API.')
  }
  try {
    unsubscribePhone = b.onAppLocationChanged((loc) => acceptPhoneFix(loc, myAttempt))
    firstFixTimer = setTimeout(() => {
      if (myAttempt === attempt && status.phoneState === 'starting') {
        fail(`No location from the phone within ${FIRST_FIX_TIMEOUT_MS / 1000} s (permission denied, location off, or not supported here).`)
      }
    }, FIRST_FIX_TIMEOUT_MS)

    const started = await withTimeout(
      b.startAppLocationUpdates({ accuracy: AppLocationAccuracy.High, intervalMs: 1000, distanceFilter: 0 }),
      8000,
      'startAppLocationUpdates',
    )
    if (myAttempt !== attempt) return
    if (!started) return fail('The phone refused location updates (permission denied or location services off).')

    const first = await withTimeout(
      b.getAppLocation({ accuracy: AppLocationAccuracy.High, timeoutMs: 8000 }),
      10000,
      'getAppLocation',
    ).catch(() => null) // continuous updates may still deliver
    acceptPhoneFix(first, myAttempt)
  } catch (err) {
    if (myAttempt === attempt) fail(`Phone location failed: ${err instanceof Error ? err.message : String(err)}`)
  }
}

function stopPhone({ tellHost = true }: { tellHost?: boolean } = {}): void {
  clearTimer('fix')
  if (unsubscribePhone) {
    try {
      unsubscribePhone()
    } catch {
      /* ignore */
    }
    unsubscribePhone = null
  }
  if (tellHost && bridge && status.phoneState !== 'off') {
    bridge.stopAppLocationUpdates().catch(() => undefined)
  }
}

/** Phone source failed: remember why, fall back to simulated. */
function fail(reason: string): void {
  attempt++
  stopPhone()
  console.warn('Phone position source:', reason)
  status.source = 'simulated'
  status.phoneState = 'failed'
  status.phoneError = reason
  writeStorage(SOURCE_KEY, 'simulated')
  notify()
}
