import type { Snapshot } from './api'
import { destinationPoint, formatDistance, haversineMeters, initialBearingDeg, type LatLon } from './geo'
import {
  getPosition,
  getSimulatedPosition,
  getStatus,
  setSimulatedPosition,
  setSource,
  type PositionSource,
} from './position'
import { friendPosition, type Screen } from './screens'

// Phone-side panel: the WebView's normal HTML page (not the glasses display).
// Plain and functional; it will be redesigned later.

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T

export interface PanelView {
  code: string
  snapshot: Snapshot | null
  connected: boolean
  screen: Screen
}

let lastFriend: LatLon | null = null

export function initPanel(code: string): void {
  $('code').textContent = code

  for (const radio of document.querySelectorAll<HTMLInputElement>('input[name="source"]')) {
    radio.addEventListener('change', () => {
      if (radio.checked) setSource(radio.value as PositionSource)
    })
  }

  $<HTMLFormElement>('pos-form').addEventListener('submit', (e) => {
    e.preventDefault()
    const lat = Number($<HTMLInputElement>('lat').value)
    const lon = Number($<HTMLInputElement>('lon').value)
    const ok =
      $<HTMLInputElement>('lat').value.trim() !== '' &&
      $<HTMLInputElement>('lon').value.trim() !== '' &&
      setSimulatedPosition({ lat, lon })
    $('pos-error').textContent = ok ? '' : 'Enter a latitude (-90..90) and longitude (-180..180).'
  })

  const placeFromFriend = (bearing: number, meters: number) => {
    if (lastFriend) setSimulatedPosition(destinationPoint(lastFriend, bearing, meters))
  }
  $('place-north').addEventListener('click', () => placeFromFriend(0, 150))
  $('place-east').addEventListener('click', () => placeFromFriend(90, 500))

  const step = (towards: boolean) => {
    const me = getSimulatedPosition()
    if (!me || !lastFriend) return
    const d = haversineMeters(me, lastFriend)
    if (towards && d <= 10) return void setSimulatedPosition({ ...lastFriend })
    const bearing = initialBearingDeg(me, lastFriend) + (towards ? 0 : 180)
    setSimulatedPosition(destinationPoint(me, bearing % 360, 10))
  }
  $('step-toward').addEventListener('click', () => step(true))
  $('step-away').addEventListener('click', () => step(false))
}

export function updatePanel({ snapshot, connected, screen }: PanelView): void {
  const s = snapshot?.state
  $('server').textContent = connected ? (snapshot ? 'connected' : 'connecting…') : 'no connection (retrying)'
  $('friend').textContent = s?.friendName ?? '—'
  $('status').textContent = s
    ? s.status + (s.signal ? ` · ${s.signal} signal${s.accuracy != null ? ` (±${Math.round(s.accuracy)} m)` : ''}` : '')
    : '—'

  lastFriend = friendPosition(snapshot)
  const wearer = getPosition() // active source
  const me = getSimulatedPosition()
  $('distance').textContent = lastFriend && wearer ? formatDistance(haversineMeters(wearer, lastFriend)) : '—'
  $('me').textContent = me ? `${me.lat.toFixed(6)}, ${me.lon.toFixed(6)}` : 'not set'
  renderSource()
  $('glasses').textContent = screen.body ? `${screen.title}\n${screen.body}` : screen.title

  const noFriend = !lastFriend
  for (const id of ['place-north', 'place-east']) $<HTMLButtonElement>(id).disabled = noFriend
  for (const id of ['step-toward', 'step-away']) $<HTMLButtonElement>(id).disabled = noFriend || !me
}

function renderSource(): void {
  const st = getStatus()
  for (const radio of document.querySelectorAll<HTMLInputElement>('input[name="source"]')) {
    radio.checked = radio.value === st.source
  }
  let text = ''
  if (st.source === 'phone' && st.phoneState === 'starting') text = 'Phone: waiting for a location fix…'
  if (st.source === 'phone' && st.phoneState === 'active' && st.phoneFix) {
    const f = st.phoneFix
    const parts = [`${f.latitude.toFixed(6)}, ${f.longitude.toFixed(6)}`]
    if (f.accuracy != null) parts.push(`±${Math.round(f.accuracy)} m`)
    if (f.heading != null) parts.push(`heading ${Math.round(f.heading)}°`)
    if (f.speed != null) parts.push(`${f.speed.toFixed(1)} m/s`)
    const age = st.phoneFixAt ? Math.round((Date.now() - st.phoneFixAt) / 1000) : null
    text = `Phone: ${parts.join(' · ')}${age !== null ? ` · ${age} s ago` : ''}`
  }
  $('phone-status').textContent = text
  $('phone-error').textContent = st.phoneError ? `Phone source unavailable, using Simulated. ${st.phoneError}` : ''
}

/** Show the current simulated position in the inputs (at startup and whenever it changes). */
export function fillInputs(position: LatLon | null): void {
  $<HTMLInputElement>('lat').value = position ? position.lat.toFixed(6) : ''
  $<HTMLInputElement>('lon').value = position ? position.lon.toFixed(6) : ''
}
