import { describe, expect, it } from 'vitest'
import type { ServerState, Snapshot } from './api'
import { angleDiff } from './direction'
import { destinationPoint } from './geo'
import { ASK_HINT, bucket5, computeScreen, toFrame, updatedText, type Screen } from './screens'

const T0 = Date.parse('2026-11-26T12:00:00Z')
const friend = { lat: 52.52, lon: 13.405 }

function snap(over: Partial<ServerState>, receivedAtLocal = 1_000): Snapshot {
  return {
    receivedAtLocal,
    state: {
      paired: true,
      friendName: 'Ada 🦊',
      status: 'live',
      lat: friend.lat,
      lon: friend.lon,
      accuracy: 10,
      heading: null,
      signal: 'good',
      positionAt: new Date(T0 - 12_000).toISOString(),
      lastHeardAt: new Date(T0 - 12_000).toISOString(),
      serverTime: new Date(T0).toISOString(),
      secondsSinceUpdate: 12,
      ...over,
    },
  }
}
const base = { connected: true, hasSession: true, nowLocal: 1_000, heading: null }
// Wearer 150 m north of the friend: the friend is due south (bearing 180).
const north150 = destinationPoint(friend, 0, 150)

describe('computeScreen: plain screens (unchanged from Phase 2)', () => {
  it('no connection', () => {
    expect(computeScreen({ ...base, connected: false, snapshot: snap({}), wearer: north150 })).toEqual({
      kind: 'plain',
      title: 'WYA',
      body: 'No connection',
      interaction: 'none',
    })
  })
  it('server states without a position', () => {
    const s = (status: ServerState['status']) => computeScreen({ ...base, snapshot: snap({ status }), wearer: north150 })
    expect(s('waiting_for_friend')).toMatchObject({ title: 'WYA', body: 'Send your link', interaction: 'none' })
    expect(s('waiting_for_location')).toMatchObject({ title: 'ADA', body: `Paired. Waiting for location\n${ASK_HINT}`, interaction: 'ask' })
    expect(s('stopped')).toMatchObject({ title: 'ADA stopped sharing', body: ASK_HINT, interaction: 'ask' })
    expect(s('friend_left')).toMatchObject({ title: 'ADA left', body: 'Send your link again', interaction: 'none' })
  })
  it('asks for the wearer position', () => {
    expect(computeScreen({ ...base, snapshot: snap({}), wearer: null })).toMatchObject({ kind: 'plain', body: 'Set your position' })
  })
  it('close: no arrow, even with a heading', () => {
    const near = destinationPoint(friend, 90, 20)
    expect(computeScreen({ ...base, heading: 0, snapshot: snap({}), wearer: near })).toMatchObject({
      kind: 'plain',
      title: 'ADA is close',
      body: 'Look around · 20 m',
      interaction: 'reply',
      picture: 'close',
    })
  })
})

describe('computeScreen: arrow screens', () => {
  it('live, good signal, heading known: name / distance / updated N s ago, relative angle', () => {
    const screen = computeScreen({ ...base, heading: 90, nowLocal: 5_000, snapshot: snap({}), wearer: north150 })
    expect(screen.kind).toBe('arrow')
    if (screen.kind !== 'arrow') return
    expect(screen.lines).toEqual(['ADA', '150 m', 'updated 15 s ago']) // 12 + 4 -> 15
    expect(screen.relAngle).toBeCloseTo(90, 3) // walking east, friend south -> to the right
  })
  it('live, weak signal, heading known', () => {
    const screen = computeScreen({ ...base, heading: 180, snapshot: snap({ signal: 'weak', accuracy: 90 }), wearer: north150 })
    expect(screen).toMatchObject({ kind: 'arrow', lines: ['ADA', 'about 150 m', 'weak signal'] })
    if (screen.kind === 'arrow') expect(Math.abs(angleDiff(screen.relAngle ?? NaN, 0))).toBeLessThan(1e-3) // ahead (0/360)
  })
  it('live, no heading: Start walking, no relative angle', () => {
    expect(computeScreen({ ...base, snapshot: snap({}), wearer: north150 })).toMatchObject({
      kind: 'arrow',
      relAngle: null,
      lines: ['ADA', '150 m', 'Start walking'],
      interaction: 'reply',
    })
  })
  it('stale keeps the arrow when the heading is known', () => {
    const screen = computeScreen({
      ...base,
      heading: 0,
      snapshot: snap({ status: 'stale', lastHeardAt: new Date(T0 - 185_000).toISOString() }),
      wearer: destinationPoint(friend, 0, 1234),
    })
    expect(screen).toMatchObject({ kind: 'arrow', lines: ['ADA', '1.2 km', 'last seen 3 min ago'] })
    if (screen.kind === 'arrow') expect(screen.relAngle).toBeCloseTo(180, 3)
  })
})

describe('computeScreen: no session yet', () => {
  it('asks the wearer to open Wya on the phone, whatever else is known', () => {
    expect(computeScreen({ ...base, hasSession: false, snapshot: null, wearer: null })).toEqual({
      kind: 'plain',
      title: 'WYA',
      body: 'Open Wya on your phone',
      interaction: 'none',
      picture: 'hill',
    })
    expect(computeScreen({ ...base, hasSession: false, snapshot: snap({}), wearer: north150 }).kind).toBe('plain')
  })
  it('never shows the link code on the glasses', () => {
    const screen = computeScreen({ ...base, snapshot: snap({ status: 'waiting_for_friend', code: 'ABCD2345' }), wearer: null })
    expect(JSON.stringify(screen)).not.toContain('ABCD2345')
  })
})

describe('computeScreen: interactions', () => {
  it('live screens offer replies and carry the distance', () => {
    const screen = computeScreen({ ...base, heading: 90, snapshot: snap({}), wearer: north150 })
    expect(screen.interaction).toBe('reply')
    expect(screen.meters).toBeCloseTo(150, 0)
  })
  it('stale up to 5 minutes still offers replies', () => {
    const screen = computeScreen({ ...base, heading: 0, snapshot: snap({ status: 'stale', lastHeardAt: new Date(T0 - 299_000).toISOString() }), wearer: north150 })
    expect(screen).toMatchObject({ interaction: 'reply', lines: ['ADA', '150 m', 'last seen 4 min ago'] })
  })
  it('stale over 5 minutes asks where they are', () => {
    const screen = computeScreen({ ...base, heading: 0, snapshot: snap({ status: 'stale', lastHeardAt: new Date(T0 - 301_000).toISOString() }), wearer: north150 })
    expect(screen).toMatchObject({ interaction: 'ask', lines: ['ADA', '150 m', `last seen 5 min ago\n${ASK_HINT}`] })
  })
  it('a live friend without a wearer position still offers replies', () => {
    expect(computeScreen({ ...base, snapshot: snap({}), wearer: null })).toMatchObject({ interaction: 'reply', meters: null })
  })
})

describe('updatedText', () => {
  it.each([
    [0, 'updated just now'],
    [9.9, 'updated just now'],
    [10, 'updated 10 s ago'],
    [14, 'updated 10 s ago'],
    [89, 'updated 85 s ago'],
    [90, 'updated 1 min ago'],
    [150, 'updated 2 min ago'],
  ])('%s s -> %s', (s, text) => expect(updatedText(s)).toBe(text))
})

describe('still pictures on screens without an arrow', () => {
  it('each screen gets its picture; other text screens have none', () => {
    const pic = (over: Partial<Parameters<typeof computeScreen>[0]>) => {
      const sc = computeScreen({ ...base, snapshot: null, wearer: null, ...over } as Parameters<typeof computeScreen>[0])
      return sc.kind === 'plain' ? (sc.picture ?? null) : 'arrow'
    }
    expect(pic({ hasSession: false, snapshot: null })).toBe('hill')
    expect(pic({ snapshot: snap({ status: 'waiting_for_friend' }) })).toBe('hill')
    expect(pic({ snapshot: snap({ status: 'waiting_for_location' }) })).toBe('hill-pin')
    expect(pic({ snapshot: snap({ status: 'stopped' }) })).toBe('ghost')
    expect(pic({ snapshot: snap({ status: 'friend_left' }) })).toBeNull()
    expect(pic({ snapshot: null, connected: false })).toBeNull()
  })

  it('a picture screen keeps its words, in the image-plus-text layout; text render keeps the plain layout', () => {
    const screen: Screen = { kind: 'plain', title: 'ADA', body: `Paired. Waiting for location\n${ASK_HINT}`, picture: 'hill-pin' }
    expect(toFrame(screen, null, 16, 'image')).toEqual({ layout: 'arrow', texts: ['ADA', 'Paired. Waiting for location', ASK_HINT], image: 'hill-pin' })
    expect(toFrame(screen, null, 16, 'text')).toEqual({ layout: 'plain', texts: ['ADA', `Paired. Waiting for location\n${ASK_HINT}`], image: null })
    expect(toFrame({ kind: 'plain', title: 'WYA', body: 'Send your link', picture: 'hill' }, null, 16, 'image').texts).toEqual(['WYA', 'Send your link', ''])
  })
})

describe('toFrame', () => {
  const arrow: Screen = { kind: 'arrow', relAngle: 90, lines: ['ADA', '150 m', 'updated 10 s ago'] }
  it('plain screens have no image', () => {
    expect(toFrame({ kind: 'plain', title: 'WYA', body: 'No connection' }, null, 16, 'image')).toEqual({
      layout: 'plain',
      texts: ['WYA', 'No connection'],
      image: null,
    })
  })
  it('image mode: the sector picks the arrow image', () => {
    expect(toFrame(arrow, 4, 16, 'image')).toEqual({ layout: 'arrow', texts: ['ADA', '150 m', 'updated 10 s ago'], image: 4 })
    expect(toFrame(arrow, 2, 8, 'image').image).toBe(4)
  })
  it('image mode without a direction shows the ring', () => {
    expect(toFrame({ ...arrow, relAngle: null }, null, 16, 'image').image).toBe('ring')
  })
  it('text mode: 8 text arrows in the title, no image', () => {
    expect(toFrame(arrow, 2, 8, 'text')).toEqual({ layout: 'plain', texts: ['→  ADA', '150 m\nupdated 10 s ago'], image: null })
    expect(toFrame(arrow, 5, 16, 'text').texts[0]).toBe('↘  ADA') // 16-step sector 5 (112.5 deg) -> nearest text arrow 3 (135 deg)
    expect(toFrame({ ...arrow, relAngle: null }, null, 8, 'text').texts[0]).toBe('ADA')
  })
})

describe('bucket5', () => {
  it.each([[0, 0], [4.9, 0], [5, 5], [59, 55]])('%s -> %s', (s, b) => expect(bucket5(s)).toBe(b))
})
