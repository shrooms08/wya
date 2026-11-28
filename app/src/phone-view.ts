import { ageSeconds, type Snapshot } from './api'
import { formatDistance, haversineMeters, initialBearingDeg, type LatLon } from './geo'
import { REPLY_TEXT, type ReplyAttempt } from './interaction'
import { CLOSE_METERS, friendPosition, STALE_ASK_AFTER_S, updatedText, type Frame } from './screens'
import { TERRAIN_DEFAULTS, type TerrainProps, type TerrainState } from './terrain'

/*
 * Phone page view model: everything the page shows, worked out from real state.
 * Pure (no DOM), so every state can be tested. phone-page.ts puts it on screen.
 */

export const RESULT_LABEL: Record<ReplyAttempt['result'], string> = {
  sending: 'sending…',
  sent: 'sent',
  rate_limited: 'too fast, wait a moment',
  failed: 'not sent',
  unauthorized: 'not sent, link no longer exists',
}

export const ASK_GLASSES = 'Press your glasses to ask where they are'

export type StatusKind = 'waiting' | 'live' | 'weak' | 'stale' | 'offline'

/** A title in parts; `name: true` parts are shown brighter (the friend's name). */
export type TitlePart = { text: string; name?: boolean }

export interface GlassesPreview {
  layout: Frame['layout']
  /** Arrow rotation in degrees (0 = ahead), or null when there is no arrow. */
  arrowDeg: number | null
  /** A still picture shown instead of an arrow ('ring' = no direction yet), or null. */
  picture: string | null
  lines: string[]
}

export interface PhoneView {
  onboarding: boolean
  terrain: TerrainProps
  title: TitlePart[] | null
  status: { kind: StatusKind; text: string } | null
  /** Status line above the title (link screen) instead of below it. */
  statusFirst: boolean
  distance: { qual: string | null; value: string; unit: string; stale: boolean } | null
  /** Show the link box with Copy link / Share. */
  link: boolean
  hint: string | null
  note: string | null
  glasses: GlassesPreview | null
  message: { label: string; text: string } | null
  replies: { time: string; text: string; result: string }[]
  canUnpair: boolean
  canManage: boolean
  offline: boolean
}

export interface PhoneViewInput {
  hasSession: boolean
  snapshot: Snapshot | null
  connected: boolean
  wearer: LatLon | null
  nowLocal: number
  frame: Frame
  /** Friend's latest message for the panel (under 10 minutes old), or null. */
  message: { text: string; ageMs: number } | null
  attempts: readonly ReplyAttempt[]
}

/** "240 m" -> { value: "240", unit: "m" }. */
export function splitDistance(text: string): { value: string; unit: string } {
  const i = text.lastIndexOf(' ')
  return i < 0 ? { value: text, unit: '' } : { value: text.slice(0, i), unit: text.slice(i + 1) }
}

/** Local "14:04" for a time in ms. */
export function clockTime(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** What the glasses show right now, for the "On your glasses" preview. */
export function glassesPreview(frame: Frame): GlassesPreview {
  const lines = frame.texts.flatMap((t) => t.split('\n')).filter((t) => t.trim() !== '')
  const img = frame.image
  if (typeof img === 'number') return { layout: frame.layout, arrowDeg: img * 22.5, picture: null, lines }
  return { layout: frame.layout, arrowDeg: null, picture: img ?? null, lines }
}

/** Terrain state for the page state. */
export function terrainState(hasSession: boolean, snapshot: Snapshot | null, connected: boolean): TerrainState {
  if (!hasSession) return 'search'
  if (!connected) return 'offline'
  const s = snapshot?.state
  if (!s) return 'search'
  switch (s.status) {
    case 'waiting_for_friend':
      return 'search'
    case 'waiting_for_location':
      return 'paired'
    case 'live':
      return s.signal === 'weak' ? 'weak' : 'live'
    case 'stale':
      return 'stale'
    case 'stopped':
    case 'friend_left':
      return 'gone'
  }
  return 'search'
}

export function phoneView(input: PhoneViewInput): PhoneView {
  const { hasSession, snapshot, connected, wearer, nowLocal } = input
  const s = snapshot?.state
  const rawName = (s?.friendName ?? '').trim()
  const name = rawName || 'your friend'
  const Name = rawName || 'Your friend'
  const friend = friendPosition(snapshot)
  const meters = friend && wearer ? haversineMeters(wearer, friend) : null

  const terrain: TerrainProps = {
    ...TERRAIN_DEFAULTS,
    state: terrainState(hasSession, snapshot, connected),
    name: rawName.slice(0, 12),
    // Real distance and compass bearing wearer -> friend when both are known; else the design default.
    distance: meters ?? TERRAIN_DEFAULTS.distance,
    bearing: friend && wearer ? initialBearingDeg(wearer, friend) : TERRAIN_DEFAULTS.bearing,
  }

  const view: PhoneView = {
    onboarding: !hasSession,
    terrain,
    title: null,
    status: null,
    statusFirst: false,
    distance: null,
    link: false,
    hint: null,
    note: null,
    glasses: null,
    message: null,
    replies: input.attempts.map((a) => ({ time: clockTime(a.at), text: REPLY_TEXT[a.key], result: RESULT_LABEL[a.result] })),
    canUnpair: hasSession && !!s?.paired,
    canManage: hasSession,
    offline: hasSession && !connected,
  }
  if (!hasSession) return view

  if (input.message) {
    const min = Math.floor(input.message.ageMs / 60000)
    view.message = { label: `${Name} · ${min < 1 ? 'just now' : `${min} min ago`}`, text: input.message.text }
  }

  if (!connected) {
    view.title = [{ text: 'No connection' }]
    view.status = { kind: 'offline', text: 'Retrying' }
    return view
  }
  if (!s) {
    view.title = [{ text: 'Send this to a friend' }]
    view.status = { kind: 'waiting', text: 'Connecting' }
    view.link = true
    view.note = 'They open it in Telegram and share live location.'
    return view
  }

  switch (s.status) {
    case 'waiting_for_friend':
      view.title = [{ text: 'Send this to a friend' }]
      view.status = { kind: 'waiting', text: 'Waiting for friend' }
      view.statusFirst = true
      view.link = true
      view.note = 'They open it in Telegram and share live location.'
      return view
    case 'waiting_for_location':
      view.title = [{ text: 'Paired with ' }, { text: name, name: true }]
      view.status = { kind: 'waiting', text: 'Paired, waiting for location' }
      view.hint = ASK_GLASSES
      return view
    case 'stopped':
      view.title = [{ text: Name, name: true }, { text: ' stopped sharing' }]
      view.hint = ASK_GLASSES
      return view
    case 'friend_left':
      view.title = [{ text: Name, name: true }, { text: ' left' }]
      view.link = true
      view.note = 'Send your link again.'
      return view
  }

  // live or stale
  view.title = [{ text: 'Following ' }, { text: name, name: true }]
  view.glasses = glassesPreview(input.frame)
  if (!friend) {
    view.status = { kind: 'waiting', text: 'Paired, waiting for location' }
    view.hint = ASK_GLASSES
    return view
  }
  const stale = s.status === 'stale'
  const weak = !stale && s.signal === 'weak'
  if (meters !== null) view.distance = { qual: weak ? 'about' : null, ...splitDistance(formatDistance(meters)), stale }
  else view.note = 'Waiting for your position.'

  if (stale) {
    const silent = ageSeconds(snapshot!, s.lastHeardAt, nowLocal) ?? 0
    view.status = { kind: 'stale', text: `Last seen ${Math.max(1, Math.floor(silent / 60))} min ago` }
    if (silent > STALE_ASK_AFTER_S) view.hint = ASK_GLASSES
  } else if (meters !== null && meters < CLOSE_METERS) {
    view.status = { kind: 'live', text: `${Name} is close. Look around.` }
  } else if (weak) {
    view.status = { kind: 'weak', text: `Weak signal${s.accuracy != null ? `, ±${Math.round(s.accuracy)} m` : ''}` }
  } else {
    const age = ageSeconds(snapshot!, s.positionAt, nowLocal) ?? 0
    view.status = { kind: 'live', text: `Live, ${updatedText(age)}` }
  }
  return view
}
