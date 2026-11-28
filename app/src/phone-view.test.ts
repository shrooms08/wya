import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ServerState, Snapshot } from './api'
import { destinationPoint } from './geo'
import type { ReplyAttempt } from './interaction'
import { clockTime, glassesPreview, phoneView, splitDistance, terrainState, type PhoneViewInput } from './phone-view'
import type { Frame } from './screens'
import { friendPoint, separation, STATES, TERRAIN_DEFAULTS } from './terrain'

const NOW = Date.parse('2026-11-28T14:00:00Z')
const FRIEND = { lat: 52.37, lon: 4.89 }
const PLAIN: Frame = { layout: 'plain', texts: ['WYA', 'Send your link'], image: null }
const ARROW: Frame = { layout: 'arrow', texts: ['ADA', '240 m', 'updated just now'], image: 2 }

function snap(patch: Partial<ServerState>): Snapshot {
  const state: ServerState = {
    paired: true,
    friendName: 'Ada',
    status: 'live',
    lat: FRIEND.lat,
    lon: FRIEND.lon,
    accuracy: 8,
    heading: null,
    signal: 'good',
    positionAt: new Date(NOW - 12_000).toISOString(),
    lastHeardAt: new Date(NOW - 12_000).toISOString(),
    serverTime: new Date(NOW).toISOString(),
    secondsSinceUpdate: 12,
    ...patch,
  }
  return { state, receivedAtLocal: NOW }
}

function view(over: Partial<PhoneViewInput> = {}) {
  return phoneView({
    hasSession: true,
    snapshot: snap({}),
    connected: true,
    wearer: destinationPoint(FRIEND, 212, 240), // friend is 240 m away, bearing 32 deg from the wearer
    nowLocal: NOW,
    frame: ARROW,
    message: null,
    attempts: [],
    ...over,
  })
}

const titleText = (v: ReturnType<typeof view>) => (v.title ?? []).map((p) => p.text).join('')

describe('terrain state follows the real state', () => {
  it('maps every page state', () => {
    expect(terrainState(false, null, true)).toBe('search')
    expect(terrainState(true, null, true)).toBe('search')
    expect(terrainState(true, snap({ status: 'waiting_for_friend', paired: false }), true)).toBe('search')
    expect(terrainState(true, snap({ status: 'waiting_for_location' }), true)).toBe('paired')
    expect(terrainState(true, snap({}), true)).toBe('live')
    expect(terrainState(true, snap({ signal: 'weak' }), true)).toBe('weak')
    expect(terrainState(true, snap({ status: 'stale' }), true)).toBe('stale')
    expect(terrainState(true, snap({ status: 'stopped' }), true)).toBe('gone')
    expect(terrainState(true, snap({ status: 'friend_left' }), true)).toBe('gone')
    expect(terrainState(true, snap({}), false)).toBe('offline')
    expect(terrainState(true, null, false)).toBe('offline')
  })

  it('uses the real distance and compass bearing wearer -> friend', () => {
    const t = view().terrain
    expect(t.distance).toBeGreaterThan(235)
    expect(t.distance).toBeLessThan(245)
    expect(t.bearing).toBeGreaterThan(31)
    expect(t.bearing).toBeLessThan(33)
    expect(t.name).toBe('Ada')
  })

  it('unknown wearer position -> design default placement', () => {
    const t = view({ wearer: null }).terrain
    expect([t.distance, t.bearing]).toEqual([TERRAIN_DEFAULTS.distance, TERRAIN_DEFAULTS.bearing])
  })

  it('every state has a config; close friends sit near "you", far ones stay inside the disc', () => {
    for (const s of ['search', 'paired', 'live', 'weak', 'stale', 'gone', 'offline'] as const) expect(STATES[s]).toBeDefined()
    expect(separation(20)).toBeLessThan(separation(240))
    const [x, z] = friendPoint(50_000, 90)
    expect(Math.hypot(x, z)).toBeLessThanOrEqual(0.8601)
  })
})

describe('phone page per state', () => {
  it('onboarding: no session', () => {
    const v = view({ hasSession: false, snapshot: null })
    expect(v.onboarding).toBe(true)
    expect(v.canManage).toBe(false)
    expect(v.canUnpair).toBe(false)
  })

  it('link ready: waiting for friend, link shown', () => {
    const v = view({ snapshot: snap({ status: 'waiting_for_friend', paired: false, friendName: null, lat: null, lon: null }), frame: PLAIN })
    expect(titleText(v)).toBe('Send this to a friend')
    expect(v.status).toEqual({ kind: 'waiting', text: 'Waiting for friend' })
    expect(v.link).toBe(true)
    expect(v.canUnpair).toBe(false)
    expect(v.glasses).toBeNull()
  })

  it('paired, waiting for location: press the glasses to ask', () => {
    const v = view({ snapshot: snap({ status: 'waiting_for_location', lat: null, lon: null }), frame: PLAIN })
    expect(titleText(v)).toBe('Paired with Ada')
    expect(v.title?.[1]).toEqual({ text: 'Ada', name: true })
    expect(v.status?.text).toBe('Paired, waiting for location')
    expect(v.hint).toBe('Press your glasses to ask where they are')
    expect(v.canUnpair).toBe(true)
  })

  it('live: real distance, update age, glasses preview', () => {
    const v = view()
    expect(titleText(v)).toBe('Following Ada')
    expect(v.distance).toEqual({ qual: null, value: '240', unit: 'm', stale: false })
    expect(v.status).toEqual({ kind: 'live', text: 'Live, updated 10 s ago' })
    expect(v.glasses).toEqual({ layout: 'arrow', arrowDeg: 45, picture: null, lines: ['ADA', '240 m', 'updated just now'] })
  })

  it('close: under 30 m', () => {
    const v = view({ wearer: destinationPoint(FRIEND, 0, 20) })
    expect(v.distance?.value).toBe('20')
    expect(v.status).toEqual({ kind: 'live', text: 'Ada is close. Look around.' })
  })

  it('weak signal: "about" and the accuracy', () => {
    const v = view({ snapshot: snap({ signal: 'weak', accuracy: 140 }) })
    expect(v.distance?.qual).toBe('about')
    expect(v.status).toEqual({ kind: 'weak', text: 'Weak signal, ±140 m' })
  })

  it('stale: last seen, dimmed distance; ask hint after 5 minutes', () => {
    const v = view({ snapshot: snap({ status: 'stale', lastHeardAt: new Date(NOW - 3 * 60_000).toISOString() }) })
    expect(v.status).toEqual({ kind: 'stale', text: 'Last seen 3 min ago' })
    expect(v.distance?.stale).toBe(true)
    expect(v.hint).toBeNull()
    const old = view({ snapshot: snap({ status: 'stale', lastHeardAt: new Date(NOW - 6 * 60_000).toISOString() }) })
    expect(old.hint).toBe('Press your glasses to ask where they are')
  })

  it('live without a wearer position: no distance, says so', () => {
    const v = view({ wearer: null })
    expect(v.distance).toBeNull()
    expect(v.note).toBe('Waiting for your position.')
  })

  it('friend stopped sharing / left', () => {
    const stopped = view({ snapshot: snap({ status: 'stopped', lat: null, lon: null }), frame: PLAIN })
    expect(titleText(stopped)).toBe('Ada stopped sharing')
    expect(stopped.hint).toBe('Press your glasses to ask where they are')
    const left = view({ snapshot: snap({ status: 'friend_left', paired: false, lat: null, lon: null }), frame: PLAIN })
    expect(titleText(left)).toBe('Ada left')
    expect(left.link).toBe(true)
    expect(left.note).toBe('Send your link again.')
  })

  it('no connection: offline, retrying, server label marked', () => {
    const v = view({ connected: false })
    expect(titleText(v)).toBe('No connection')
    expect(v.status).toEqual({ kind: 'offline', text: 'Retrying' })
    expect(v.offline).toBe(true)
  })

  it("friend's message and reply attempts with time and result", () => {
    const at = NOW - 60_000
    const attempts: ReplyAttempt[] = [
      { at, key: 'where_exactly', result: 'rate_limited' },
      { at: at - 120_000, key: 'on_my_way', result: 'sent' },
    ]
    const v = view({ message: { text: 'By the fountain', ageMs: 90_000 }, attempts })
    expect(v.message).toEqual({ label: 'Ada · 1 min ago', text: 'By the fountain' })
    expect(v.replies).toEqual([
      { time: clockTime(at), text: 'Where exactly?', result: 'too fast, wait a moment' },
      { time: clockTime(at - 120_000), text: 'On my way', result: 'sent' },
    ])
  })
})

describe('helpers', () => {
  it('splits distances and mirrors frames', () => {
    expect(splitDistance('1.2 km')).toEqual({ value: '1.2', unit: 'km' })
    expect(glassesPreview({ layout: 'arrow', texts: ['ADA', '240 m', 'x'], image: 'ring' })).toEqual({ layout: 'arrow', arrowDeg: null, picture: 'ring', lines: ['ADA', '240 m', 'x'] })
    expect(glassesPreview({ layout: 'plain', texts: ['ADA is close', 'Look around · 20 m'], image: null }).lines).toEqual(['ADA is close', 'Look around · 20 m'])
  })
})

describe('page markup', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')

  it('makes no external requests and has no "Send via Telegram" button', () => {
    expect(html).not.toMatch(/(src|href)\s*=\s*["']https?:/i)
    expect(html).not.toMatch(/@import|url\(\s*["']?https?:/i)
    expect(html).not.toContain('Send via Telegram')
  })

  it('Copy link is the primary action; Share starts hidden; Developer is labelled SIMULATED', () => {
    expect(html).toMatch(/id="copy" class="btn btn--primary"/)
    expect(html).toMatch(/id="system-share" class="btn btn--secondary" type="button" hidden/)
    expect(html).toMatch(/<details id="dev" class="dev">[\s\S]*SIMULATED/)
    expect(html).toContain('id="terrain"')
  })
})
