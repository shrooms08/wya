import type { ArrowSteps } from './direction'
import { destinationPoint, haversineMeters, initialBearingDeg, type LatLon } from './geo'
import { getHeading, noteTeleport, setSimulatedHeading, type Heading } from './heading'
import {
  getSimulatedPosition,
  getStatus,
  setSimulatedPosition,
  setSource,
  type PositionSource,
} from './position'
import type { ArrowStyle } from './arrows'
import type { AnimMode } from './display'
import { getSettings, updateSettings, type ArrowRender } from './settings'

// Developer section of the phone page (labelled SIMULATED): position source, test position,
// heading, walking and arrow settings. Open in development, collapsed in production builds.

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const radios = (name: string) => [...document.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)]

export const WALK_SPEED = 1.4 // m/s
export const TURN_STEP = 22.5 // degrees

/** Live numbers for the readout line. */
export interface Readout {
  bearing: number | null
  heading: Heading | null
  relAngle: number | null
  sector: string | null
  imageSends: number
  anim: string
}

export interface PanelView {
  readout: Readout
  /** Metres to the friend, when known. */
  meters: number | null
}

let getFriend: () => LatLon | null = () => null
let walkTimer: ReturnType<typeof setInterval> | null = null

const deg = (d: number | null | undefined) => (d == null ? '—' : `${Math.round(d)}°`)

function bearingToFriend(from: LatLon | null): number | null {
  const friend = getFriend()
  return from && friend ? initialBearingDeg(from, friend) : null
}

/** Current heading, else facing the friend, else north. */
function currentHeading(): number {
  return getHeading()?.deg ?? bearingToFriend(getSimulatedPosition()) ?? 0
}

function setWalking(on: boolean): void {
  if (walkTimer) clearInterval(walkTimer)
  walkTimer = null
  $<HTMLInputElement>('walk').checked = on
  if (!on) return
  walkTimer = setInterval(() => {
    const me = getSimulatedPosition()
    if (!me || getStatus().source !== 'simulated') {
      $('pos-error').textContent = me ? '' : 'Set a test position before walking.'
      return setWalking(false)
    }
    const h = currentHeading()
    setSimulatedHeading(h) // each step also sets the heading to the step's direction
    setSimulatedPosition(destinationPoint(me, h, WALK_SPEED))
  }, 1000)
}

export function initPanel(friend: () => LatLon | null): void {
  getFriend = friend

  // Developer section: open in development, collapsed in a production build.
  $<HTMLDetailsElement>('dev').open = import.meta.env.DEV

  for (const r of radios('source')) {
    r.addEventListener('change', () => {
      if (!r.checked) return
      if (r.value === 'phone') setWalking(false)
      setSource(r.value as PositionSource)
    })
  }
  for (const r of radios('steps')) {
    r.addEventListener('change', () => r.checked && updateSettings({ arrowSteps: Number(r.value) as ArrowSteps }))
  }
  for (const r of radios('render')) {
    r.addEventListener('change', () => r.checked && updateSettings({ arrowRender: r.value as ArrowRender }))
  }
  for (const r of radios('style')) {
    r.addEventListener('change', () => r.checked && updateSettings({ arrowStyle: r.value as ArrowStyle }))
  }
  for (const r of radios('anim')) {
    r.addEventListener('change', () => r.checked && updateSettings({ arrowAnim: r.value as AnimMode }))
  }

  $<HTMLFormElement>('pos-form').addEventListener('submit', (e) => {
    e.preventDefault()
    const latText = $<HTMLInputElement>('lat').value.trim()
    const lonText = $<HTMLInputElement>('lon').value.trim()
    noteTeleport() // a typed position is a jump, not a step
    const ok = latText !== '' && lonText !== '' && setSimulatedPosition({ lat: Number(latText), lon: Number(lonText) })
    $('pos-error').textContent = ok ? '' : 'Enter a latitude (-90..90) and longitude (-180..180).'
  })

  const placeFromFriend = (bearing: number, meters: number) => {
    const f = getFriend()
    if (!f) return
    noteTeleport()
    setSimulatedPosition(destinationPoint(f, bearing, meters))
  }
  $('place-north').addEventListener('click', () => placeFromFriend(0, 150))
  $('place-east').addEventListener('click', () => placeFromFriend(90, 500))

  const step = (towards: boolean) => {
    const me = getSimulatedPosition()
    const f = getFriend()
    if (!me || !f) return
    const bearing = (initialBearingDeg(me, f) + (towards ? 0 : 180)) % 360
    setSimulatedHeading(bearing) // a step also sets the heading to its direction
    if (towards && haversineMeters(me, f) <= 10) setSimulatedPosition({ ...f })
    else setSimulatedPosition(destinationPoint(me, bearing, 10))
  }
  $('step-toward').addEventListener('click', () => step(true))
  $('step-away').addEventListener('click', () => step(false))

  $('turn-left').addEventListener('click', () => setSimulatedHeading(currentHeading() - TURN_STEP))
  $('turn-right').addEventListener('click', () => setSimulatedHeading(currentHeading() + TURN_STEP))
  $('face-friend').addEventListener('click', () => {
    const b = bearingToFriend(getSimulatedPosition())
    if (b !== null) setSimulatedHeading(b)
  })
  $('face-away').addEventListener('click', () => {
    const b = bearingToFriend(getSimulatedPosition())
    if (b !== null) setSimulatedHeading(b + 180)
  })
  $<HTMLInputElement>('walk').addEventListener('change', (e) => setWalking((e.target as HTMLInputElement).checked))
  setWalking(false)
}

export function updatePanel({ readout, meters }: PanelView): void {
  const me = getSimulatedPosition()
  const h = readout.heading
  $('readout').textContent = [
    `sim ${me ? `${me.lat.toFixed(5)},${me.lon.toFixed(5)}` : 'not set'}`,
    `hdg ${h ? `${deg(h.deg)} (${h.source})` : 'none'}`,
    `brg ${deg(readout.bearing)}`,
    meters === null ? null : `${Math.round(meters)} m`,
    `rel ${deg(readout.relAngle)}`,
    `sector ${readout.sector ?? '—'}`,
    `anim ${readout.anim}`,
    `image sends ${readout.imageSends}`,
  ]
    .filter((x) => x !== null)
    .join(' · ')

  const friend = getFriend()
  const { arrowSteps, arrowRender, arrowStyle, arrowAnim } = getSettings()
  for (const r of radios('steps')) r.checked = Number(r.value) === arrowSteps
  for (const r of radios('render')) r.checked = r.value === arrowRender
  for (const r of radios('style')) r.checked = r.value === arrowStyle
  for (const r of radios('anim')) r.checked = r.value === arrowAnim
  renderSource()

  const simulated = getStatus().source === 'simulated'
  const noFriend = !friend
  for (const id of ['place-north', 'place-east']) $<HTMLButtonElement>(id).disabled = noFriend
  for (const id of ['step-toward', 'step-away', 'face-friend', 'face-away']) {
    $<HTMLButtonElement>(id).disabled = noFriend || !me || !simulated
  }
  for (const id of ['turn-left', 'turn-right']) $<HTMLButtonElement>(id).disabled = !simulated
  $<HTMLInputElement>('walk').disabled = !me || !simulated
}

function renderSource(): void {
  const st = getStatus()
  for (const r of radios('source')) r.checked = r.value === st.source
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
