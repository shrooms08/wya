import { describe, expect, it, vi } from 'vitest'
import { ApiError, UnauthorizedError } from './api'
import { memoryStore, SessionController, validName, type SessionApi } from './session'

const KEY = 'w'.repeat(43)
const CREATED = { code: 'ABCD2345', link: 'https://t.me/wya_bot?start=ABCD2345', wearerKey: KEY }

function fakeApi(overrides: Partial<SessionApi> = {}): SessionApi {
  return {
    create: vi.fn(async () => CREATED),
    unpair: vi.fn(async () => {}),
    rotate: vi.fn(async () => ({ code: 'EFGH6789', link: 'https://t.me/wya_bot?start=EFGH6789' })),
    remove: vi.fn(async () => {}),
    ...overrides,
  }
}

async function setup(api = fakeApi(), stored?: unknown) {
  const store = memoryStore()
  if (stored !== undefined) await store.set('wya.session', typeof stored === 'string' ? stored : JSON.stringify(stored))
  const onChange = vi.fn()
  const c = new SessionController(store, api, onChange)
  await c.init()
  return { c, store, api, onChange }
}

describe('onboarding state', () => {
  it('no stored session -> onboarding (session null)', async () => {
    const { c } = await setup()
    expect(c.session).toBeNull()
  })

  it('corrupt or incomplete stored data counts as no session', async () => {
    expect((await setup(fakeApi(), '{not json')).c.session).toBeNull()
    expect((await setup(fakeApi(), { code: 'X', link: 'y' })).c.session).toBeNull()
  })

  it('a stored session is loaded on start', async () => {
    expect((await setup(fakeApi(), CREATED)).c.session).toEqual(CREATED)
  })

  it('create: valid name -> session stored, including the wearer key', async () => {
    const { c, store, api } = await setup()
    expect(await c.create('  Minos  ')).toEqual({ ok: true })
    expect(api.create).toHaveBeenCalledWith('Minos')
    expect(c.session).toEqual(CREATED)
    expect(JSON.parse((await store.get('wya.session')) ?? '')).toEqual(CREATED)
  })

  it('create: invalid names are refused before calling the server', async () => {
    const { c, api } = await setup()
    expect((await c.create('   ')).ok).toBe(false)
    expect((await c.create('x'.repeat(21))).ok).toBe(false)
    expect(api.create).not.toHaveBeenCalled()
    expect(validName('Ana María')).toBe('Ana María')
  })

  it('create: server errors keep onboarding and show a message', async () => {
    const { c } = await setup(fakeApi({ create: vi.fn(async () => Promise.reject(new ApiError(429, 'Too many new links from here. Try again later.'))) }))
    expect(await c.create('Minos')).toEqual({ ok: false, message: 'Too many new links from here. Try again later.' })
    expect(c.session).toBeNull()
    const net = await setup(fakeApi({ create: vi.fn(async () => Promise.reject(new TypeError('fetch failed'))) }))
    expect(await net.c.create('Minos')).toEqual({ ok: false, message: 'Could not reach the Wya server. Try again.' })
  })
})

describe('with a session', () => {
  it('401 -> stored session cleared, back to onboarding', async () => {
    const { c, store } = await setup(fakeApi(), CREATED)
    await c.unauthorized()
    expect(c.session).toBeNull()
    expect(await store.get('wya.session')).toBeNull()
  })

  it('new link: code and link replaced, key kept', async () => {
    const { c } = await setup(fakeApi(), CREATED)
    expect((await c.newLink()).ok).toBe(true)
    expect(c.session).toEqual({ code: 'EFGH6789', link: 'https://t.me/wya_bot?start=EFGH6789', wearerKey: KEY })
  })

  it('an action that gets 401 returns to onboarding', async () => {
    const { c } = await setup(fakeApi({ unpair: vi.fn(async () => Promise.reject(new UnauthorizedError())) }), CREATED)
    const r = await c.unpair()
    expect(r.ok).toBe(false)
    expect(c.session).toBeNull()
  })

  it('start over: deleted on the server and forgotten locally (even if already gone there)', async () => {
    const a = await setup(fakeApi(), CREATED)
    expect((await a.c.startOver()).ok).toBe(true)
    expect(a.api.remove).toHaveBeenCalledWith(KEY)
    expect(a.c.session).toBeNull()
    const gone = await setup(fakeApi({ remove: vi.fn(async () => Promise.reject(new UnauthorizedError())) }), CREATED)
    expect((await gone.c.startOver()).ok).toBe(true)
    expect(gone.c.session).toBeNull()
  })

  it('start over with the server unreachable keeps the session (nothing lost silently)', async () => {
    const { c } = await setup(fakeApi({ remove: vi.fn(async () => Promise.reject(new TypeError('fetch failed'))) }), CREATED)
    expect((await c.startOver()).ok).toBe(false)
    expect(c.session).toEqual(CREATED)
  })

  it('sync: picks up a link changed elsewhere', async () => {
    const { c } = await setup(fakeApi(), CREATED)
    await c.sync('ZZZZ2222', 'https://t.me/wya_bot?start=ZZZZ2222')
    expect(c.session?.code).toBe('ZZZZ2222')
    expect(c.session?.wearerKey).toBe(KEY)
  })
})

describe('one stored session per server', () => {
  const LOCAL = 'http://localhost:8787'
  const LIVE = 'https://wya-production-1804698f.up.railway.app'

  it('keys differ per server, and the server kind is labelled', async () => {
    const { sessionKey, serverKind } = await import('./session')
    expect(sessionKey(LOCAL)).toBe('wya.session@http://localhost:8787')
    expect(sessionKey(`${LIVE}/`)).toBe(`wya.session@${LIVE}`)
    expect(sessionKey(LOCAL)).not.toBe(sessionKey(LIVE))
    expect(serverKind(LOCAL)).toBe('local')
    expect(serverKind('http://192.168.1.20:8787')).toBe('local')
    expect(serverKind(LIVE)).toBe('live')
  })

  it('a local and a live session on the same phone never overwrite each other', async () => {
    const { sessionKey } = await import('./session')
    const store = memoryStore()
    const local = new SessionController(store, fakeApi({ create: vi.fn(async () => ({ ...CREATED, code: 'LOCAL222' })) }), () => {}, { key: sessionKey(LOCAL) })
    const live = new SessionController(store, fakeApi({ create: vi.fn(async () => ({ ...CREATED, code: 'LIVE3333', wearerKey: 'L'.repeat(43) })) }), () => {}, { key: sessionKey(LIVE) })
    await local.init()
    await live.init()
    await local.create('Minos')
    await live.create('Minos')
    const reloadedLocal = new SessionController(store, fakeApi(), () => {}, { key: sessionKey(LOCAL) })
    const reloadedLive = new SessionController(store, fakeApi(), () => {}, { key: sessionKey(LIVE) })
    await reloadedLocal.init()
    await reloadedLive.init()
    expect(reloadedLocal.session?.code).toBe('LOCAL222')
    expect(reloadedLive.session?.code).toBe('LIVE3333')
    await reloadedLive.startOver()
    await reloadedLocal.init()
    expect(reloadedLocal.session?.code).toBe('LOCAL222') // starting over on live leaves local alone
  })

  it('an old shared-key session moves to the local server only, never to live', async () => {
    const { sessionKey, LEGACY_SESSION_KEY } = await import('./session')
    const store = memoryStore()
    await store.set(LEGACY_SESSION_KEY, JSON.stringify(CREATED))
    const live = new SessionController(store, fakeApi(), () => {}, { key: sessionKey(LIVE), adoptLegacy: false })
    await live.init()
    expect(live.session).toBeNull()
    const local = new SessionController(store, fakeApi(), () => {}, { key: sessionKey(LOCAL), adoptLegacy: true })
    await local.init()
    expect(local.session).toEqual(CREATED)
    expect(await store.get(LEGACY_SESSION_KEY)).toBeNull()
    expect(await store.get(sessionKey(LOCAL))).not.toBeNull()
  })
})
