import { describe, expect, it } from 'vitest'
import { angleDiff, imageIndex, quantize, rawSector, relativeAngle } from './direction'

describe('relativeAngle', () => {
  it.each([
    [90, 90, 0], // friend straight ahead
    [180, 90, 90], // to the right
    [0, 90, 270], // to the left
    [270, 90, 180], // behind
    [10, 350, 20], // wraps across north
    [350, 10, 340],
    [0, 0, 0],
    [720, -90, 90], // any input range
  ])('bearing %s, heading %s -> %s', (bearing, heading, rel) => {
    expect(relativeAngle(bearing, heading)).toBeCloseTo(rel, 9)
  })
})

describe('angleDiff', () => {
  it('folds into -180..180', () => {
    expect(angleDiff(10, 350)).toBe(20)
    expect(angleDiff(350, 10)).toBe(-20)
    expect(angleDiff(180, 0)).toBe(180)
  })
})

describe('rawSector', () => {
  it('8 sectors of 45 deg centred on 0', () => {
    expect(rawSector(0, 8)).toBe(0)
    expect(rawSector(22.4, 8)).toBe(0)
    expect(rawSector(22.6, 8)).toBe(1)
    expect(rawSector(90, 8)).toBe(2)
    expect(rawSector(180, 8)).toBe(4)
    expect(rawSector(337.6, 8)).toBe(0) // wraps to ahead
    expect(rawSector(337.4, 8)).toBe(7)
  })
  it('16 sectors of 22.5 deg', () => {
    expect(rawSector(11.2, 16)).toBe(0)
    expect(rawSector(11.3, 16)).toBe(1)
    expect(rawSector(90, 16)).toBe(4)
    expect(rawSector(270, 16)).toBe(12)
    expect(rawSector(354.5, 16)).toBe(0)
  })
})

describe('quantize with hysteresis', () => {
  it('without a previous sector, equals rawSector', () => {
    expect(quantize(50, 8, null)).toBe(1)
  })
  it('8 steps: holds until 25% of a sector (11.25 deg) past the boundary, clockwise', () => {
    // sector 0 spans -22.5..22.5; switch only beyond 22.5 + 11.25 = 33.75
    expect(quantize(22.6, 8, 0)).toBe(0)
    expect(quantize(33.7, 8, 0)).toBe(0)
    expect(quantize(33.8, 8, 0)).toBe(1)
  })
  it('8 steps: same going back counter-clockwise', () => {
    // sector 1 is centred on 45; boundary with 0 at 22.5; switch back only below 11.25
    expect(quantize(22.4, 8, 1)).toBe(1)
    expect(quantize(11.3, 8, 1)).toBe(1)
    expect(quantize(11.2, 8, 1)).toBe(0)
  })
  it('16 steps: margin is 5.625 deg, across north in both directions', () => {
    expect(quantize(360 - 11.25 - 5.6, 16, 0)).toBe(0)
    expect(quantize(360 - 11.25 - 5.7, 16, 0)).toBe(15)
    // back again: sector 15 is centred on 337.5, so it holds until 337.5 + 16.875 = 354.375
    expect(quantize(354.3, 16, 15)).toBe(15)
    expect(quantize(354.4, 16, 15)).toBe(0)
  })
  it('16 steps: holds near the boundary then switches', () => {
    expect(quantize(11.25 + 5.6, 16, 0)).toBe(0)
    expect(quantize(11.25 + 5.7, 16, 0)).toBe(1)
    expect(quantize(11.25 - 5.6, 16, 1)).toBe(1)
    expect(quantize(11.25 - 5.7, 16, 1)).toBe(0)
  })
  it('a big jump switches immediately', () => {
    expect(quantize(180, 16, 0)).toBe(8)
  })
  it('a previous sector from the other step count is ignored', () => {
    expect(quantize(90, 8, 12)).toBe(2)
  })
})

describe('imageIndex', () => {
  it('maps 8-step sectors onto every other image', () => {
    expect(imageIndex(0, 8)).toBe(0)
    expect(imageIndex(1, 8)).toBe(2)
    expect(imageIndex(2, 8)).toBe(4)
    expect(imageIndex(7, 8)).toBe(14)
  })
  it('16-step sectors map 1:1', () => {
    expect(imageIndex(5, 16)).toBe(5)
  })
})
