import { ageSeconds, type Snapshot } from './api'
import { formatDistance, haversineMeters, type LatLon } from './geo'
import { displayName } from './name'

/** What the glasses show: a title line and a body line. */
export interface Screen {
  title: string
  body: string
}

export interface ScreenInput {
  /** Latest successful poll, or null if none yet. */
  snapshot: Snapshot | null
  /** False when the most recent poll failed. */
  connected: boolean
  wearer: LatLon | null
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

export function computeScreen({ snapshot, connected, wearer, code, nowLocal }: ScreenInput): Screen {
  if (!snapshot) {
    return connected ? { title: 'WYA', body: 'Connecting' } : { title: 'WYA', body: 'No connection' }
  }
  if (!connected) return { title: 'WYA', body: 'No connection' }

  const s = snapshot.state
  const name = displayName(s.friendName)
  switch (s.status) {
    case 'unknown_code':
      return { title: 'WYA', body: 'Code not found' }
    case 'waiting_for_friend':
      return { title: 'WYA', body: `Send your link\nCode ${code}` }
    case 'waiting_for_location':
      return { title: name, body: 'Paired. Waiting for location' }
    case 'stopped':
      return { title: `${name} stopped sharing`, body: '' }
  }

  const friend = friendPosition(snapshot)
  if (!friend) return { title: name, body: 'Paired. Waiting for location' }
  if (!wearer) return { title: name, body: 'Set your position' }

  const meters = haversineMeters(wearer, friend)
  const distance = formatDistance(meters)

  if (s.status === 'stale') {
    const minutes = Math.max(1, Math.floor((ageSeconds(snapshot, s.lastHeardAt, nowLocal) ?? 0) / 60))
    return { title: `${name}${SEP}${distance}`, body: `last seen ${minutes} min ago` }
  }
  if (meters < CLOSE_METERS) {
    return { title: `${name} is close`, body: `Look around${SEP}${distance}` }
  }
  if (s.signal === 'weak') {
    return { title: `${name}${SEP}about ${distance}`, body: 'weak signal' }
  }
  const age = bucket5(ageSeconds(snapshot, s.positionAt, nowLocal) ?? 0)
  return { title: `${name}${SEP}${distance}`, body: `updated ${age} s ago` }
}
