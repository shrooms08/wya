import { describe, expect, it } from 'vitest'
import { destinationPoint, formatDistance, haversineMeters, initialBearingDeg } from './geo'

describe('haversineMeters', () => {
  it('is zero for the same point', () => {
    expect(haversineMeters({ lat: 52.5, lon: 13.4 }, { lat: 52.5, lon: 13.4 })).toBe(0)
  })
  it('one degree of latitude is about 111.195 km', () => {
    expect(haversineMeters({ lat: 0, lon: 0 }, { lat: 1, lon: 0 })).toBeCloseTo(111_195, -1)
  })
  it('Kansas City to St Louis is about 382.9 km', () => {
    const d = haversineMeters({ lat: 39.099912, lon: -94.581213 }, { lat: 38.627089, lon: -90.200203 })
    expect(d / 1000).toBeCloseTo(382.9, 0)
  })
  it('Paris to London is about 343.5 km', () => {
    const d = haversineMeters({ lat: 48.8566, lon: 2.3522 }, { lat: 51.5074, lon: -0.1278 })
    expect(Math.abs(d / 1000 - 343.5)).toBeLessThan(1)
  })
})

describe('initialBearingDeg', () => {
  const o = { lat: 0, lon: 0 }
  it('cardinal directions', () => {
    expect(initialBearingDeg(o, { lat: 1, lon: 0 })).toBeCloseTo(0, 6)
    expect(initialBearingDeg(o, { lat: 0, lon: 1 })).toBeCloseTo(90, 6)
    expect(initialBearingDeg(o, { lat: -1, lon: 0 })).toBeCloseTo(180, 6)
    expect(initialBearingDeg(o, { lat: 0, lon: -1 })).toBeCloseTo(270, 6)
  })
  it('Baghdad to Osaka starts at about 60 degrees', () => {
    expect(initialBearingDeg({ lat: 35, lon: 45 }, { lat: 35, lon: 135 })).toBeCloseTo(60, 0)
  })
  it('Kansas City to St Louis is about 96.51 degrees', () => {
    const b = initialBearingDeg({ lat: 39.099912, lon: -94.581213 }, { lat: 38.627089, lon: -90.200203 })
    expect(b).toBeCloseTo(96.51, 1)
  })
})

describe('destinationPoint', () => {
  it('round-trips distance and bearing', () => {
    const start = { lat: 52.52, lon: 13.405 }
    for (const bearing of [0, 90, 200]) {
      const p = destinationPoint(start, bearing, 150)
      expect(haversineMeters(start, p)).toBeCloseTo(150, 3)
      const diff = Math.abs(((initialBearingDeg(start, p) - bearing + 540) % 360) - 180)
      expect(diff).toBeLessThan(1e-3) // compare angles with 0/360 wrap-around
    }
  })
})

describe('formatDistance', () => {
  it.each([
    [0, '0 m'],
    [2.4, '0 m'],
    [2.5, '5 m'],
    [122, '120 m'],
    [123, '125 m'],
    [994, '995 m'],
    [998, '1.0 km'],
    [1000, '1.0 km'],
    [1234, '1.2 km'],
    [15_678, '15.7 km'],
    [-3, '0 m'],
  ])('%s m -> %s', (meters, text) => {
    expect(formatDistance(meters)).toBe(text)
  })
})
