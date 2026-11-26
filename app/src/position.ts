import type { LatLon } from './geo'

/*
 * Wearer position. One interface, pluggable sources.
 *
 * Sources:
 * - "simulated" (default, and the only one implemented): set from the phone-side panel.
 * - "real": NOT implemented. The installed SDK (@evenrealities/even_hub_sdk 0.0.10) has no
 *   location API. Newer SDK versions (0.0.16) add getAppLocation / startAppLocationUpdates /
 *   onAppLocationChanged plus a "location" permission in app.json; that is the path to take
 *   after an SDK upgrade. navigator.geolocation is not documented for the Even app WebView.
 */
export type PositionSource = 'simulated'

export type Listener = (position: LatLon | null) => void

const STORAGE_KEY = 'wya.simulatedPosition'

function isLatLon(v: unknown): v is LatLon {
  const p = v as LatLon | null
  return (
    !!p &&
    typeof p.lat === 'number' &&
    typeof p.lon === 'number' &&
    Math.abs(p.lat) <= 90 &&
    Math.abs(p.lon) <= 180
  )
}

function load(): LatLon | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : null
    return isLatLon(parsed) ? { lat: parsed.lat, lon: parsed.lon } : null
  } catch {
    return null
  }
}

function save(position: LatLon | null): void {
  try {
    if (position) localStorage.setItem(STORAGE_KEY, JSON.stringify(position))
    else localStorage.removeItem(STORAGE_KEY)
  } catch {
    // Storage unavailable: keep working in memory only.
  }
}

let current: LatLon | null = load()
const listeners = new Set<Listener>()

export const source: PositionSource = 'simulated'

export function getPosition(): LatLon | null {
  return current
}

/** Calls `listener` on every change. Returns an unsubscribe function. */
export function subscribe(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Simulated source: set (or clear) the wearer position. Ignores invalid values. */
export function setSimulatedPosition(position: LatLon | null): boolean {
  if (position !== null && !isLatLon(position)) return false
  current = position
  save(position)
  for (const l of listeners) l(current)
  return true
}
