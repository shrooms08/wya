// Direction logic: pure functions, no state.

export type ArrowSteps = 8 | 16

/** Text arrows for 8 sectors, clockwise from "ahead". */
export const TEXT_ARROWS = ['↑', '↗', '→', '↘', '↓', '↙', '←', '↖'] as const

/** Fraction of a sector width the angle must pass a boundary by before the shown sector changes. */
export const HYSTERESIS = 0.25

/** Normalise any angle to 0..360. */
export function norm360(deg: number): number {
  return ((deg % 360) + 360) % 360
}

/** Signed difference a - b folded into -180..180. */
export function angleDiff(a: number, b: number): number {
  const d = norm360(a - b)
  return d > 180 ? d - 360 : d
}

/**
 * Where the friend is relative to the way the wearer is heading, 0..360:
 * 0 = straight ahead, 90 = to the right, 180 = behind, 270 = to the left.
 */
export function relativeAngle(bearingToFriend: number, heading: number): number {
  return norm360(bearingToFriend - heading)
}

export function sectorWidth(steps: ArrowSteps): number {
  return 360 / steps
}

/** Nearest sector, with sector 0 centred on 0 deg (straight ahead). */
export function rawSector(angle: number, steps: ArrowSteps): number {
  return Math.round(norm360(angle) / sectorWidth(steps)) % steps
}

/**
 * Sector with hysteresis: keep `previous` until the angle is past that sector's boundary
 * by HYSTERESIS x sector width. Prevents flicker when the angle hovers on a boundary.
 */
export function quantize(angle: number, steps: ArrowSteps, previous: number | null): number {
  if (previous === null || previous < 0 || previous >= steps) return rawSector(angle, steps)
  const w = sectorWidth(steps)
  const fromCentre = Math.abs(angleDiff(angle, previous * w))
  if (fromCentre <= w / 2 + HYSTERESIS * w) return previous
  return rawSector(angle, steps)
}

/** Arrow image index (16 images, 22.5 deg apart) for a sector at the given step count. */
export function imageIndex(sector: number, steps: ArrowSteps): number {
  return (sector * (16 / steps)) % 16
}
