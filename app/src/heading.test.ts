import { describe, expect, it, vi } from 'vitest'

vi.mock('@evenrealities/even_hub_sdk', () => ({ AppLocationAccuracy: { Low: 'low', Medium: 'medium', High: 'high' } }))

import { destinationPoint } from './geo'
import { HEADING_TTL_MS, HeadingTracker } from './heading'

const start = { lat: 52.52, lon: 13.405 }
const walk = (bearing: number, meters: number) => destinationPoint(start, bearing, meters)

describe('HeadingTracker derivation', () => {
  it('no heading until the wearer has moved at least 8 m', () => {
    const h = new HeadingTracker()
    h.addPosition(start, 0)
    h.addPosition(walk(90, 5), 3_000)
    expect(h.get(3_000)).toBeNull()
    h.addPosition(walk(90, 9), 6_000)
    const got = h.get(6_000)
    expect(got?.source).toBe('derived')
    expect(got?.deg).toBeCloseTo(90, 0)
  })

  it('uses the most recent earlier position that is >= 8 m away', () => {
    const h = new HeadingTracker()
    h.addPosition(walk(0, 0), 0) // start, heading north first
    h.addPosition(walk(0, 20), 10_000)
    h.addPosition(destinationPoint(walk(0, 20), 90, 10), 15_000) // then 10 m east
    expect(h.get(15_000)?.deg).toBeCloseTo(90, 0) // from the 20 m point, not from the start
  })

  it('ignores earlier positions older than 20 s', () => {
    const h = new HeadingTracker()
    h.addPosition(start, 0)
    h.addPosition(walk(180, 50), 21_000)
    expect(h.get(21_000)).toBeNull()
  })

  it('works across north (bearing ~ 355)', () => {
    const h = new HeadingTracker()
    h.addPosition(start, 0)
    h.addPosition(walk(355, 12), 8_000)
    expect(h.get(8_000)?.deg).toBeCloseTo(355, 0)
  })

  it('a teleport (history reset) is not read as movement', () => {
    const h = new HeadingTracker()
    h.addPosition(start, 0)
    h.resetHistory()
    h.addPosition(walk(45, 150), 1_000)
    expect(h.get(1_000)).toBeNull()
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
    h.addPosition(walk(0, 10), 5_000) // derived 0 deg at the same moment
    expect(h.get(5_000)).toMatchObject({ deg: 270, source: 'simulated' })
  })
})

describe('HeadingTracker expiry', () => {
  it('expires 20 s after the last movement', () => {
    const h = new HeadingTracker()
    h.addPosition(start, 0)
    h.addPosition(walk(90, 10), 2_000)
    expect(h.get(2_000 + HEADING_TTL_MS)).not.toBeNull()
    expect(h.get(2_000 + HEADING_TTL_MS + 1)).toBeNull()
  })

  it('keeps living while the wearer keeps moving', () => {
    const h = new HeadingTracker()
    let p = start
    h.addPosition(p, 0)
    for (let t = 1; t <= 60; t++) {
      p = destinationPoint(p, 90, 1.4) // walking pace
      h.addPosition(p, t * 1000)
    }
    expect(h.get(60_000 + 19_000)?.deg).toBeCloseTo(90, 0)
    expect(h.get(60_000 + 21_000)).toBeNull()
  })
})
