import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The SDK touches browser globals; only its enum is needed here.
vi.mock('@evenrealities/even_hub_sdk', () => ({ AppLocationAccuracy: { Low: 'low', Medium: 'medium', High: 'high' } }))

type PositionModule = typeof import('./position')

/** Fresh module state per test (the module keeps its state at module level). */
async function load(): Promise<PositionModule> {
  vi.resetModules()
  return import('./position')
}

function fakeBridge(opts: { start?: () => Promise<boolean>; first?: () => Promise<unknown> } = {}) {
  let push: ((loc: unknown) => void) | null = null
  const bridge = {
    startAppLocationUpdates: vi.fn(opts.start ?? (async () => true)),
    getAppLocation: vi.fn(opts.first ?? (async () => null)),
    stopAppLocationUpdates: vi.fn(async () => true),
    onAppLocationChanged: vi.fn((cb: (loc: unknown) => void) => {
      push = cb
      return () => (push = null)
    }),
  }
  return { bridge, push: (loc: unknown) => push?.(loc) }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('position sources', () => {
  it('defaults to simulated', async () => {
    const p = await load()
    expect(p.getStatus().source).toBe('simulated')
    expect(p.getPosition()).toBeNull()
    p.setSimulatedPosition({ lat: 1, lon: 2 })
    expect(p.getPosition()).toEqual({ lat: 1, lon: 2 })
  })

  it('phone: uses the first fix and later pushes, keeping every payload field', async () => {
    const p = await load()
    const fix = { latitude: 52.5, longitude: 13.4, accuracy: 6, heading: 90, speed: 1.2, altitude: 34, timestamp: 1 }
    const { bridge, push } = fakeBridge({ first: async () => fix })
    p.attachBridge(bridge as never)
    p.setSource('phone')
    await vi.advanceTimersByTimeAsync(0)
    expect(p.getStatus()).toMatchObject({ source: 'phone', phoneState: 'active', phoneError: null, phoneFix: fix })
    expect(p.getPosition()).toEqual({ lat: 52.5, lon: 13.4 })
    push({ latitude: 52.6, longitude: 13.5 })
    expect(p.getPosition()).toEqual({ lat: 52.6, lon: 13.5 })
  })

  it('phone: host refuses updates -> falls back to simulated with a reason', async () => {
    const p = await load()
    p.setSimulatedPosition({ lat: 1, lon: 2 })
    const { bridge } = fakeBridge({ start: async () => false })
    p.attachBridge(bridge as never)
    p.setSource('phone')
    await vi.advanceTimersByTimeAsync(0)
    expect(p.getStatus()).toMatchObject({ source: 'simulated', phoneState: 'failed' })
    expect(p.getStatus().phoneError).toMatch(/refused/)
    expect(p.getPosition()).toEqual({ lat: 1, lon: 2 })
  })

  it('phone: host does not know the method (simulator) -> falls back, no throw', async () => {
    const p = await load()
    const { bridge } = fakeBridge({ start: () => Promise.reject(new Error('unknown variant `startAppLocationUpdates`')) })
    p.attachBridge(bridge as never)
    expect(() => p.setSource('phone')).not.toThrow()
    await vi.advanceTimersByTimeAsync(0)
    expect(p.getStatus()).toMatchObject({ source: 'simulated', phoneState: 'failed' })
    expect(p.getStatus().phoneError).toMatch(/unknown variant/)
  })

  it('phone: no fix within 15 s -> falls back', async () => {
    const p = await load()
    const { bridge } = fakeBridge()
    p.attachBridge(bridge as never)
    p.setSource('phone')
    await vi.advanceTimersByTimeAsync(14_000)
    expect(p.getStatus().phoneState).toBe('starting')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(p.getStatus()).toMatchObject({ source: 'simulated', phoneState: 'failed' })
    expect(bridge.stopAppLocationUpdates).toHaveBeenCalled()
  })

  it('phone: host never answers -> times out and falls back', async () => {
    const p = await load()
    const { bridge } = fakeBridge({ start: () => new Promise<boolean>(() => {}) })
    p.attachBridge(bridge as never)
    p.setSource('phone')
    await vi.advanceTimersByTimeAsync(9_000)
    expect(p.getStatus()).toMatchObject({ source: 'simulated', phoneState: 'failed' })
  })

  it('phone without any bridge (plain browser) -> falls back after 5 s', async () => {
    const p = await load()
    p.setSource('phone')
    expect(p.getStatus().phoneState).toBe('starting')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(p.getStatus()).toMatchObject({ source: 'simulated', phoneState: 'failed' })
    expect(p.getStatus().phoneError).toMatch(/bridge not available/)
  })

  it('ignores invalid phone fixes', async () => {
    const p = await load()
    const { bridge, push } = fakeBridge({ first: async () => ({ latitude: 1, longitude: 1 }) })
    p.attachBridge(bridge as never)
    p.setSource('phone')
    await vi.advanceTimersByTimeAsync(0)
    push({ latitude: 999, longitude: 0 })
    push(null)
    expect(p.getPosition()).toEqual({ lat: 1, lon: 1 })
  })

  it('switching back to simulated stops the phone feed', async () => {
    const p = await load()
    const { bridge } = fakeBridge({ first: async () => ({ latitude: 1, longitude: 1 }) })
    p.attachBridge(bridge as never)
    p.setSource('phone')
    await vi.advanceTimersByTimeAsync(0)
    p.setSource('simulated')
    expect(bridge.stopAppLocationUpdates).toHaveBeenCalled()
    expect(p.getStatus()).toMatchObject({ source: 'simulated', phoneState: 'off', phoneError: null })
  })
})
