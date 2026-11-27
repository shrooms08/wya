import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, createSession, deleteSession, fetchState, postReply, rotateLink, UnauthorizedError, unpairFriend } from './api'

const KEY = 'k'.repeat(43)
const BASE = 'http://api.test'

/** Replace fetch with a recorder that answers with `status` and `body`. */
function mockFetch(status: number, body: unknown = {}) {
  const calls: { url: string; init: RequestInit }[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init })
      return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    }),
  )
  return calls
}
const header = (init: RequestInit, name: string) => (init.headers as Record<string, string>)[name]

afterEach(() => vi.unstubAllGlobals())

describe('the wearer key is sent on every call', () => {
  it('state: GET /api/state with Bearer key and no code in the URL', async () => {
    const calls = mockFetch(200, { status: 'waiting_for_friend', serverTime: new Date().toISOString() })
    const snap = await fetchState(KEY, BASE)
    expect(snap.state.status).toBe('waiting_for_friend')
    expect(calls[0].url).toBe(`${BASE}/api/state`)
    expect(header(calls[0].init, 'authorization')).toBe(`Bearer ${KEY}`)
  })

  it('reply, unpair, rotate and delete all send the key', async () => {
    const calls = mockFetch(200, { ok: true, code: 'NEWCODE2', link: 'https://t.me/b?start=NEWCODE2' })
    await postReply(KEY, 'on_my_way', BASE)
    await unpairFriend(KEY, BASE)
    await rotateLink(KEY, BASE)
    await deleteSession(KEY, BASE)
    expect(calls.map((c) => `${c.init.method} ${c.url.replace(BASE, '')}`)).toEqual([
      'POST /api/reply',
      'POST /api/session/unpair',
      'POST /api/session/rotate',
      'DELETE /api/session',
    ])
    expect(calls.every((c) => header(c.init, 'authorization') === `Bearer ${KEY}`)).toBe(true)
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ key: 'on_my_way' }) // no code, no free text
  })

  it('creating a session sends only the name (no key exists yet)', async () => {
    const calls = mockFetch(200, { code: 'ABCD2345', link: 'https://t.me/b?start=ABCD2345', wearerKey: KEY })
    const created = await createSession('Minos', BASE)
    expect(created.wearerKey).toBe(KEY)
    expect(header(calls[0].init, 'authorization')).toBeUndefined()
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ name: 'Minos' })
  })
})

describe('401 handling', () => {
  it('state throws UnauthorizedError on 401', async () => {
    mockFetch(401, { ok: false, error: 'unauthorized' })
    await expect(fetchState(KEY, BASE)).rejects.toBeInstanceOf(UnauthorizedError)
  })
  it('reply reports "unauthorized" on 401, never throws', async () => {
    mockFetch(401)
    await expect(postReply(KEY, 'i_see_you', BASE)).resolves.toBe('unauthorized')
  })
  it('link management throws UnauthorizedError on 401', async () => {
    mockFetch(401)
    await expect(rotateLink(KEY, BASE)).rejects.toBeInstanceOf(UnauthorizedError)
  })
})

describe('other errors', () => {
  it('reply: 429 -> rate_limited, network error -> failed', async () => {
    mockFetch(429)
    await expect(postReply(KEY, 'i_see_you', BASE)).resolves.toBe('rate_limited')
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('network down'))))
    await expect(postReply(KEY, 'i_see_you', BASE)).resolves.toBe('failed')
  })
  it('create: the server message is passed on', async () => {
    mockFetch(429, { ok: false, error: 'rate_limited', message: 'Too many new links from here. Try again later.' })
    const err = await createSession('Minos', BASE).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).message).toBe('Too many new links from here. Try again later.')
  })
})
