import { API_BASE, FETCH_TIMEOUT_MS } from './config'

export type ServerStatus =
  | 'unknown_code'
  | 'waiting_for_friend'
  | 'waiting_for_location'
  | 'live'
  | 'stale'
  | 'stopped'

/** Response of GET /api/state (see server/src/http.ts). */
export interface ServerState {
  paired: boolean
  friendName: string | null
  status: ServerStatus
  lat: number | null
  lon: number | null
  accuracy: number | null
  heading: number | null
  signal: 'good' | 'weak' | null
  positionAt: string | null
  lastHeardAt: string | null
  serverTime: string
  secondsSinceUpdate: number | null
}

/** A state response plus the local time it arrived, to age timestamps between polls. */
export interface Snapshot {
  state: ServerState
  receivedAtLocal: number
}

/** Fetch the session state. Throws on network error, timeout, or non-2xx. */
export async function fetchState(code: string, apiBase: string = API_BASE): Promise<Snapshot> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const res = await fetch(`${apiBase}/api/state?code=${encodeURIComponent(code)}`, {
      signal: controller.signal,
      cache: 'no-store',
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const state = (await res.json()) as ServerState
    if (typeof state?.status !== 'string') throw new Error('bad response')
    return { state, receivedAtLocal: Date.now() }
  } finally {
    clearTimeout(timer)
  }
}

/** Seconds since a server timestamp, using server time plus local time elapsed since the poll. */
export function ageSeconds(snapshot: Snapshot, isoTime: string | null, nowLocal = Date.now()): number | null {
  if (!isoTime) return null
  const at = Date.parse(isoTime)
  const server = Date.parse(snapshot.state.serverTime)
  if (Number.isNaN(at) || Number.isNaN(server)) return null
  return Math.max(0, (server - at + (nowLocal - snapshot.receivedAtLocal)) / 1000)
}
