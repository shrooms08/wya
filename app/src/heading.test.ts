import { describe, expect, it, vi } from 'vitest'

vi.mock('@evenrealities/even_hub_sdk', () => ({ AppLocationAccuracy: { Low: 'low', Medium: 'medium', High: 'high' } }))

import { destinationPoint, type LatLon } from './geo'
import { HEADING_TTL_MS, HeadingTracker } from './heading'

const start = { lat: 52.52, lon: 13.405 }

/** Walk from `from` on `bearing`: one position every `dtS` seconds, `stepM` metres apart. */
function walk(h: HeadingTracker, from: LatLon, bearing: number, steps: number, opts: { t0?: number; dtS?: number; stepM?: number; acc?: number | null } = {}) {
  const { t0 = 0, dtS = 2, stepM = 2.8, acc = null } = opts
  let p = from
  let t = t0
  h.addPosition(p, t, acc)
  for (let i = 0; i < steps; i++) {
    p = destinationPoint(p, bearing, stepM)
    t += dtS * 1000
    h.addPosition(p, t, acc)
  }
  return { p, t }
}

describe('HeadingTracker derivation', () => {
  it('needs two consecutive agreeing segments before the first heading', () => {
    const h = new HeadingTracker()
    // 1.4 m/s, a position every 3 s (4.2 m apart)
    h.addPosition(start, 0)
    h.addPosition(destinationPoint(start, 90, 4.2), 3_000)
    h.addPosition(destinationPoint(start, 90, 8.4), 6_000) // first segment (8.4 m): candidate only
    expect(h.get(6_000)).toBeNull()
    h.addPosition(destinationPoint(start, 90, 12.6), 9_000) // second segment agrees
    expect(h.get(9_000)?.deg).toBeCloseTo(90, 0)
    expect(h.get(9_000)?.source).toBe('derived')
  })

  it('once a heading exists, a single segment updates it (most recent earlier point >= 8 m away)', () => {
    const h = new HeadingTracker()
    const { p: corner, t } = walk(h, start, 0, 10) // north, 28 m
    expect(h.get(t)?.deg).toBeCloseTo(0, 0)
    walk(h, corner, 90, 3, { t0: t }) // east 8.4 m: measured from the corner, not from the start
    expect(h.get(t + 6_000)?.deg).toBeCloseTo(90, 0)
  })

  it('works across north (bearing ~ 355)', () => {
    const h = new HeadingTracker()
    const { t } = walk(h, start, 355, 8)
    expect(h.get(t)?.deg).toBeCloseTo(355, 0)
  })

  it('positions with accuracy worse than 25 m are ignored', () => {
    const h = new HeadingTracker()
    const { t } = walk(h, start, 90, 10, { acc: 40 })
    expect(h.get(t)).toBeNull()
    const h2 = new HeadingTracker()
    walk(h2, start, 90, 10, { acc: 10 }) // the same walk with good accuracy does give a heading
    expect(h2.get(t)?.deg).toBeCloseTo(90, 0)
  })

  it('a teleport (history reset) is not read as movement', () => {
    const h = new HeadingTracker()
    h.addPosition(start, 0)
    h.resetHistory()
    h.addPosition(destinationPoint(start, 45, 150), 1_000)
    expect(h.get(1_000)).toBeNull()
  })
})

describe('HeadingTracker: GPS jumps while standing still must not fake a heading', () => {
  it('a 30 m jump and back within seconds (implausible speed)', () => {
    const h = new HeadingTracker()
    for (let t = 0; t <= 10_000; t += 1_000) h.addPosition(start, t, 5)
    h.addPosition(destinationPoint(start, 70, 30), 11_000, 5) // 30 m/s
    h.addPosition(start, 12_000, 5) // and back
    h.addPosition(destinationPoint(start, 70, 30), 13_000, 5)
    for (let t = 14_000; t <= 30_000; t += 1_000) h.addPosition(start, t, 5)
    for (let t = 0; t <= 30_000; t += 1_000) expect(h.get(t)).toBeNull()
  })

  it('slow back-and-forth wander at walking speed: segments disagree', () => {
    const h = new HeadingTracker()
    const east = destinationPoint(start, 90, 10)
    for (let i = 0; i < 8; i++) h.addPosition(i % 2 ? east : start, i * 5_000, 8) // 2 m/s, alternating
    for (let t = 0; t <= 40_000; t += 1_000) expect(h.get(t)).toBeNull()
  })

  it('a single weak-accuracy jump among good fixes', () => {
    const h = new HeadingTracker()
    for (let t = 0; t <= 6_000; t += 1_000) h.addPosition(start, t, 6)
    h.addPosition(destinationPoint(start, 200, 40), 7_000, 60) // weak fix: ignored
    for (let t = 8_000; t <= 20_000; t += 1_000) h.addPosition(start, t, 6)
    expect(h.get(20_000)).toBeNull()
  })
})

describe('HeadingTracker sources', () => {
  it('phone heading only counts above 0.5 m/s', () => {
    const h = new HeadingTracker()
    h.addPhoneFix(120, 0.4, 0)
    expect(h.get(0)).toBeNull()
    h.addPhoneFix(120, 1.2, 0)
    expect(h.get(0)).toMatchObject({ deg: 120, source: 'phone' })
    h.addPhoneFix(undefined, 2, 1000)
    expect(h.get(1000)?.deg).toBe(120)
  })

  it('simulated heading is normalised and wins over a simultaneous derived one', () => {
    const h = new HeadingTracker()
    h.addPosition(start, 0)
    h.setSimulated(-90, 5_000)
    h.addPosition(destinationPoint(start, 0, 10), 5_000)
    expect(h.get(5_000)).toMatchObject({ deg: 270, source: 'simulated' })
  })
})

describe('HeadingTracker expiry', () => {
  it('expires 20 s after the last movement', () => {
    const h = new HeadingTracker()
    const { t } = walk(h, start, 90, 8)
    expect(h.get(t + HEADING_TTL_MS)).not.toBeNull()
    expect(h.get(t + HEADING_TTL_MS + 1)).toBeNull()
  })

  it('keeps living while the wearer keeps moving', () => {
    const h = new HeadingTracker()
    const { t } = walk(h, start, 90, 60, { dtS: 1, stepM: 1.4 })
    expect(h.get(t + 19_000)?.deg).toBeCloseTo(90, 0)
    expect(h.get(t + 21_000)).toBeNull()
  })
})
