import { ageSeconds, type Snapshot } from './api'
import type { ArrowImage, Picture } from './arrows'
import { imageIndex, relativeAngle, TEXT_ARROWS, type ArrowSteps } from './direction'
import { formatDistance, haversineMeters, initialBearingDeg, type LatLon } from './geo'
import { displayName } from './name'
import type { ArrowRender } from './settings'

/**
 * What to show, before arrow rendering:
 * - plain: a title and a body. With a `picture` (and image rendering) it is shown in the
 *   image-plus-text layout: the still picture, then the title and body as the text lines;
 * - arrow: three text lines next to a direction arrow. relAngle is where the friend is
 *   relative to the wearer's heading (0 ahead, 90 right), or null when there is no heading.
 */
export type Screen = (
  | { kind: 'plain'; title: string; body: string; picture?: Picture }
  | { kind: 'arrow'; relAngle: number | null; lines: [string, string, string] }
) & {
  /**
   * What press / long press do here: "reply" (friend live or recently live: reply menu /
   * top reply), "ask" (no live location: ask where they are), or "none".
   */
  interaction?: Interaction
  /** Distance to the friend in metres, when known (orders the reply menu). */
  meters?: number | null
}

export type Interaction = 'reply' | 'ask' | 'none'

/** Stale for longer than this counts as "no live location": press asks where they are. */
export const STALE_ASK_AFTER_S = 5 * 60
export const ASK_HINT = 'Press to ask where they are'

/** "updated just now" / "updated 15 s ago" (5 s buckets) / "updated 2 min ago". */
export function updatedText(seconds: number): string {
  if (seconds < 10) return 'updated just now'
  if (seconds < 90) return `updated ${bucket5(seconds)} s ago`
  return `updated ${Math.floor(seconds / 60)} min ago`
}

export interface ScreenInput {
  /** Latest successful poll, or null if none yet. */
  snapshot: Snapshot | null
  /** False when the most recent poll failed. */
  connected: boolean
  wearer: LatLon | null
  /** Wearer heading in degrees from true north (direction of travel), or null. */
  heading: number | null
  /** False until the wearer has created a link on the phone. */
  hasSession: boolean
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

const plain = (title: string, body: string, interaction: Interaction = 'none', picture?: Picture): Screen => ({
  kind: 'plain',
  title,
  body,
  interaction,
  ...(picture ? { picture } : {}),
})

export function computeScreen({ snapshot, connected, wearer, heading, hasSession, nowLocal }: ScreenInput): Screen {
  if (!hasSession) return plain('WYA', 'Open Wya on your phone', 'none', 'hill')
  if (!snapshot) return plain('WYA', connected ? 'Connecting' : 'No connection')
  if (!connected) return plain('WYA', 'No connection')

  const s = snapshot.state
  const name = displayName(s.friendName)
  switch (s.status) {
    case 'waiting_for_friend':
      return plain('WYA', 'Send your link', 'none', 'hill')
    case 'waiting_for_location':
      return plain(name, `Paired. Waiting for location\n${ASK_HINT}`, 'ask', 'hill-pin')
    case 'stopped':
      return plain(`${name} stopped sharing`, ASK_HINT, 'ask', 'ghost')
    case 'friend_left':
      return plain(`${name} left`, 'Send your link again')
  }

  const friend = friendPosition(snapshot)
  if (!friend) return plain(name, `Paired. Waiting for location\n${ASK_HINT}`, 'ask', 'hill-pin')
  if (!wearer) return { ...plain(name, 'Set your position', 'reply'), meters: null }

  const meters = haversineMeters(wearer, friend)
  const distance = formatDistance(meters)
  const relAngle = heading === null ? null : relativeAngle(initialBearingDeg(wearer, friend), heading)

  if (s.status === 'stale') {
    const silent = ageSeconds(snapshot, s.lastHeardAt, nowLocal) ?? 0
    const lastSeen = `last seen ${Math.max(1, Math.floor(silent / 60))} min ago`
    if (silent > STALE_ASK_AFTER_S) {
      return { kind: 'arrow', relAngle, lines: [name, distance, `${lastSeen}\n${ASK_HINT}`], interaction: 'ask', meters }
    }
    return { kind: 'arrow', relAngle, lines: [name, distance, lastSeen], interaction: 'reply', meters }
  }
  if (meters < CLOSE_METERS) return { ...plain(`${name} is close`, `Look around${SEP}${distance}`, 'reply', 'close'), meters }

  const weak = s.signal === 'weak'
  const live = { interaction: 'reply' as const, meters }
  if (relAngle === null) return { kind: 'arrow', relAngle, lines: [name, weak ? `about ${distance}` : distance, 'Start walking'], ...live }
  if (weak) return { kind: 'arrow', relAngle, lines: [name, `about ${distance}`, 'weak signal'], ...live }
  const age = ageSeconds(snapshot, s.positionAt, nowLocal) ?? 0
  return { kind: 'arrow', relAngle, lines: [name, distance, updatedText(age)], ...live }
}

/** What the glasses actually show: a layout, its texts, and (arrow layout) one image. */
export type Frame =
  | { layout: 'plain'; texts: [string, string]; image: null }
  | { layout: 'arrow'; texts: [string, string, string]; image: ArrowImage }

/**
 * Turn a screen into a frame. `sector` is the already-quantised arrow sector (with hysteresis)
 * for `steps` sectors, or null for "no direction". Text render uses 8 text arrows and no image
 * (and no pictures).
 */
export function toFrame(screen: Screen, sector: number | null, steps: ArrowSteps, render: ArrowRender): Frame {
  if (screen.kind === 'plain') {
    if (screen.picture && render === 'image') {
      // Same words, in the image-plus-text layout: title, then the body's first and second line.
      const [first, ...rest] = screen.body.split('\n')
      return { layout: 'arrow', texts: [screen.title, first, rest.join('\n')], image: screen.picture }
    }
    return { layout: 'plain', texts: [screen.title, screen.body], image: null }
  }
  const [name, line2, line3] = screen.lines
  if (render === 'text') {
    const idx8 = sector === null ? null : steps === 8 ? sector : Math.round(sector / 2) % 8
    const arrow = idx8 === null ? '' : `${TEXT_ARROWS[idx8]}  `
    return { layout: 'plain', texts: [`${arrow}${name}`, `${line2}\n${line3}`], image: null }
  }
  return { layout: 'arrow', texts: [name, line2, line3], image: sector === null ? 'ring' : imageIndex(sector, steps) }
}
