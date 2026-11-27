import { ageSeconds, type Snapshot } from './api'
import type { ArrowImage } from './arrows'
import { imageIndex, relativeAngle, TEXT_ARROWS, type ArrowSteps } from './direction'
import { formatDistance, haversineMeters, initialBearingDeg, type LatLon } from './geo'
import { displayName } from './name'
import type { ArrowRender } from './settings'

/**
 * What to show, before arrow rendering:
 * - plain: a title and a body (Phase 2 layout, no image);
 * - arrow: three text lines next to a direction arrow. relAngle is where the friend is
 *   relative to the wearer's heading (0 ahead, 90 right), or null when there is no heading.
 */
export type Screen =
  | { kind: 'plain'; title: string; body: string }
  | { kind: 'arrow'; relAngle: number | null; lines: [string, string, string] }

export interface ScreenInput {
  /** Latest successful poll, or null if none yet. */
  snapshot: Snapshot | null
  /** False when the most recent poll failed. */
  connected: boolean
  wearer: LatLon | null
  /** Wearer heading in degrees from true north (direction of travel), or null. */
  heading: number | null
  code: string
  nowLocal: number
}

/** Under this distance the friend is "close". */
export const CLOSE_METERS = 30
export const SEP = ' · '

/** The friend's coordinates, if the server returned any. */
export function friendPosition(snapshot: Snapshot | null): LatLon | null {
  const s = snapshot?.state
  if (!s || (s.status !== 'live' && s.status !== 'stale')) return null
  if (typeof s.lat !== 'number' || typeof s.lon !== 'number') return null
  return { lat: s.lat, lon: s.lon }
}

/** Seconds counter bucketed to 5 s steps, so the display is not rewritten every second. */
export function bucket5(seconds: number): number {
  return Math.floor(seconds / 5) * 5
}

const plain = (title: string, body: string): Screen => ({ kind: 'plain', title, body })

export function computeScreen({ snapshot, connected, wearer, heading, code, nowLocal }: ScreenInput): Screen {
  if (!snapshot) return plain('WYA', connected ? 'Connecting' : 'No connection')
  if (!connected) return plain('WYA', 'No connection')

  const s = snapshot.state
  const name = displayName(s.friendName)
  switch (s.status) {
    case 'unknown_code':
      return plain('WYA', 'Code not found')
    case 'waiting_for_friend':
      return plain('WYA', `Send your link\nCode ${code}`)
    case 'waiting_for_location':
      return plain(name, 'Paired. Waiting for location')
    case 'stopped':
      return plain(`${name} stopped sharing`, '')
  }

  const friend = friendPosition(snapshot)
  if (!friend) return plain(name, 'Paired. Waiting for location')
  if (!wearer) return plain(name, 'Set your position')

  const meters = haversineMeters(wearer, friend)
  const distance = formatDistance(meters)
  const relAngle = heading === null ? null : relativeAngle(initialBearingDeg(wearer, friend), heading)

  if (s.status === 'stale') {
    const minutes = Math.max(1, Math.floor((ageSeconds(snapshot, s.lastHeardAt, nowLocal) ?? 0) / 60))
    return { kind: 'arrow', relAngle, lines: [name, distance, `last seen ${minutes} min ago`] }
  }
  if (meters < CLOSE_METERS) return plain(`${name} is close`, `Look around${SEP}${distance}`)

  const weak = s.signal === 'weak'
  if (relAngle === null) return { kind: 'arrow', relAngle, lines: [name, weak ? `about ${distance}` : distance, 'Start walking'] }
  if (weak) return { kind: 'arrow', relAngle, lines: [name, `about ${distance}`, 'weak signal'] }
  const age = bucket5(ageSeconds(snapshot, s.positionAt, nowLocal) ?? 0)
  return { kind: 'arrow', relAngle, lines: [name, distance, `updated ${age} s ago`] }
}

/** What the glasses actually show: a layout, its texts, and (arrow layout) one image. */
export type Frame =
  | { layout: 'plain'; texts: [string, string]; image: null }
  | { layout: 'arrow'; texts: [string, string, string]; image: ArrowImage }

/**
 * Turn a screen into a frame. `sector` is the already-quantised arrow sector (with hysteresis)
 * for `steps` sectors, or null for "no direction". Text render uses 8 text arrows and no image.
 */
export function toFrame(screen: Screen, sector: number | null, steps: ArrowSteps, render: ArrowRender): Frame {
  if (screen.kind === 'plain') return { layout: 'plain', texts: [screen.title, screen.body], image: null }
  const [name, line2, line3] = screen.lines
  if (render === 'text') {
    const idx8 = sector === null ? null : steps === 8 ? sector : Math.round(sector / 2) % 8
    const arrow = idx8 === null ? '' : `${TEXT_ARROWS[idx8]}  `
    return { layout: 'plain', texts: [`${arrow}${name}`, `${line2}\n${line3}`], image: null }
  }
  return { layout: 'arrow', texts: [name, line2, line3], image: sector === null ? 'ring' : imageIndex(sector, steps) }
}
