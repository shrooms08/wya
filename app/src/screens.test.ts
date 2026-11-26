import { describe, expect, it } from 'vitest'
import type { ServerState, Snapshot } from './api'
import { destinationPoint } from './geo'
import { bucket5, computeScreen } from './screens'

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
const base = { connected: true, code: 'DEMO01', nowLocal: 1_000 }
const at150 = destinationPoint(friend, 0, 150)

describe('computeScreen', () => {
  it('no connection', () => {
    expect(computeScreen({ ...base, connected: false, snapshot: snap({}), wearer: at150 })).toEqual({
      title: 'WYA',
      body: 'No connection',
    })
    expect(computeScreen({ ...base, connected: false, snapshot: null, wearer: null }).body).toBe('No connection')
  })
  it('server states without a position', () => {
    const s = (status: ServerState['status']) => computeScreen({ ...base, snapshot: snap({ status }), wearer: at150 })
    expect(s('unknown_code')).toEqual({ title: 'WYA', body: 'Code not found' })
    expect(s('waiting_for_friend')).toEqual({ title: 'WYA', body: 'Send your link\nCode DEMO01' })
    expect(s('waiting_for_location')).toEqual({ title: 'ADA', body: 'Paired. Waiting for location' })
    expect(s('stopped')).toEqual({ title: 'ADA stopped sharing', body: '' })
  })
  it('asks for the wearer position', () => {
    expect(computeScreen({ ...base, snapshot: snap({}), wearer: null })).toEqual({ title: 'ADA', body: 'Set your position' })
  })
  it('live, good signal, age from positionAt plus local elapsed time, bucketed', () => {
    const screen = computeScreen({ ...base, nowLocal: 1_000 + 4_000, snapshot: snap({}), wearer: at150 })
    expect(screen).toEqual({ title: 'ADA · 150 m', body: 'updated 15 s ago' }) // 12 + 4 = 16 -> 15
  })
  it('live, weak signal', () => {
    const screen = computeScreen({ ...base, snapshot: snap({ signal: 'weak', accuracy: 90 }), wearer: at150 })
    expect(screen).toEqual({ title: 'ADA · about 150 m', body: 'weak signal' })
  })
  it('close', () => {
    const near = destinationPoint(friend, 90, 20)
    expect(computeScreen({ ...base, snapshot: snap({}), wearer: near })).toEqual({
      title: 'ADA is close',
      body: 'Look around · 20 m',
    })
  })
  it('stale shows minutes since last heard', () => {
    const screen = computeScreen({
      ...base,
      snapshot: snap({ status: 'stale', lastHeardAt: new Date(T0 - 185_000).toISOString() }),
      wearer: destinationPoint(friend, 0, 1234),
    })
    expect(screen).toEqual({ title: 'ADA · 1.2 km', body: 'last seen 3 min ago' })
  })
})

describe('bucket5', () => {
  it.each([[0, 0], [4.9, 0], [5, 5], [59, 55]])('%s -> %s', (s, b) => expect(bucket5(s)).toBe(b))
})
