import { API_BASE, FETCH_TIMEOUT_MS } from './config'

/*
 * Wya server API client. Every wearer call sends "Authorization: Bearer <wearerKey>".
 * The public link code is never used to read state. A 401 means the session is gone
 * (deleted, expired or the key is wrong): callers clear the stored session.
 */

export type ServerStatus =
  | 'waiting_for_friend'
  | 'waiting_for_location'
  | 'live'
  | 'stale'
  | 'stopped'
  | 'friend_left'

/** Response of GET /api/state (see server/src/http.ts). */
export interface ServerState {
  /** Current public link code and link (they change after "New link"). */
  code?: string
  link?: string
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
  /** The friend's latest text (max 80 chars) for 10 minutes after it was sent. */
  friendMessage?: { id: number; text: string; at: string } | null
}

/** A state response plus the local time it arrived, to age timestamps between polls. */
export interface Snapshot {
  state: ServerState
  receivedAtLocal: number
}

/** The server no longer knows this wearer key. */
export class UnauthorizedError extends Error {
  constructor() {
    super('unauthorized')
    this.name = 'UnauthorizedError'
  }
}

/** A failed call with the server's message (or a generic one). */
export class ApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

async function call(path: string, init: { method?: string; key?: string; body?: unknown; apiBase?: string }): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  const headers: Record<string, string> = {}
  if (init.key) headers.authorization = `Bearer ${init.key}`
  if (init.body !== undefined) headers['content-type'] = 'application/json'
  try {
    const res = await fetch(`${init.apiBase ?? API_BASE}${path}`, {
      method: init.method ?? 'GET',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: controller.signal,
      cache: 'no-store',
    })
    if (res.status === 401 && init.key) throw new UnauthorizedError()
    return res
  } finally {
    clearTimeout(timer)
  }
}

async function jsonOrThrow<T>(res: Response): Promise<T> {
  let body: unknown = null
  try {
    body = await res.json()
  } catch {
    // not JSON
  }
  if (!res.ok) {
    const message = (body as { message?: string } | null)?.message ?? `Server error (${res.status})`
    throw new ApiError(res.status, message)
  }
  return body as T
}

/** Fetch the session state. Throws UnauthorizedError on 401, other errors on network/HTTP failure. */
export async function fetchState(wearerKey: string, apiBase: string = API_BASE): Promise<Snapshot> {
  const res = await call('/api/state', { key: wearerKey, apiBase })
  const state = await jsonOrThrow<ServerState>(res)
  if (typeof state?.status !== 'string') throw new Error('bad response')
  return { state, receivedAtLocal: Date.now() }
}

export interface CreatedSession {
  code: string
  link: string
  wearerKey: string
}

/** POST /api/session. Throws ApiError with a readable message on failure. */
export async function createSession(name: string, apiBase: string = API_BASE): Promise<CreatedSession> {
  const res = await call('/api/session', { method: 'POST', body: { name }, apiBase })
  const created = await jsonOrThrow<CreatedSession>(res)
  if (!created?.code || !created.link || !created.wearerKey) throw new ApiError(500, 'Unexpected answer from the server')
  return created
}

/** Remove the friend; the link keeps working for a new friend. */
export async function unpairFriend(wearerKey: string, apiBase: string = API_BASE): Promise<void> {
  await jsonOrThrow(await call('/api/session/unpair', { method: 'POST', key: wearerKey, apiBase }))
}

/** New link (new code). The friend is unpaired and the old link stops working. */
export async function rotateLink(wearerKey: string, apiBase: string = API_BASE): Promise<{ code: string; link: string }> {
  return jsonOrThrow(await call('/api/session/rotate', { method: 'POST', key: wearerKey, apiBase }))
}

/** Delete the session on the server entirely. */
export async function deleteSession(wearerKey: string, apiBase: string = API_BASE): Promise<void> {
  await jsonOrThrow(await call('/api/session', { method: 'DELETE', key: wearerKey, apiBase }))
}

/** Seconds since a server timestamp, using server time plus local time elapsed since the poll. */
export function ageSeconds(snapshot: Snapshot, isoTime: string | null, nowLocal = Date.now()): number | null {
  if (!isoTime) return null
  const at = Date.parse(isoTime)
  const server = Date.parse(snapshot.state.serverTime)
  if (Number.isNaN(at) || Number.isNaN(server)) return null
  return Math.max(0, (server - at + (nowLocal - snapshot.receivedAtLocal)) / 1000)
}

export type ReplyKey = 'where_are_you' | 'on_my_way' | 'where_exactly' | 'i_see_you'
export type ReplyResult = 'sent' | 'rate_limited' | 'failed' | 'unauthorized'

/** POST /api/reply. Never throws: 429 "rate_limited", 401 "unauthorized", anything else failing "failed". */
export async function postReply(wearerKey: string, key: ReplyKey, apiBase: string = API_BASE): Promise<ReplyResult> {
  try {
    const res = await call('/api/reply', { method: 'POST', key: wearerKey, body: { key }, apiBase })
    if (res.status === 429) return 'rate_limited'
    return res.ok ? 'sent' : 'failed'
  } catch (err) {
    return err instanceof UnauthorizedError ? 'unauthorized' : 'failed'
  }
}
