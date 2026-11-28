import { pictureUrl } from './arrows'
import type { ArrowStyle } from './arrows'
import type { PhoneView } from './phone-view'
import type { StoredSession } from './session'
import { mountTerrain, type TerrainHandle } from './terrain'

/* Puts a PhoneView on the page (index.html). Text only via textContent. */

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T

let terrain: TerrainHandle | null = null

/** "https://t.me/x?start=Y" -> "t.me/x?start=Y" for display; Copy and Share use the full link. */
export function shortLink(link: string): string {
  return link.replace(/^https?:\/\//, '')
}

function show(id: string, on: boolean): HTMLElement {
  const el = $(id)
  el.hidden = !on
  return el
}

function setText(id: string, text: string): void {
  const el = $(id)
  if (el.textContent !== text) el.textContent = text
}

export function renderPhonePage(view: PhoneView, session: StoredSession | null, server: 'local' | 'live', style: ArrowStyle): void {
  terrain ??= mountTerrain($<HTMLCanvasElement>('terrain'))
  terrain.update(view.terrain)
  document.body.dataset.state = view.terrain.state // for screenshots and tests

  for (const id of ['hero', 'create-form', 'steps']) show(id, view.onboarding)
  show('appbar', !view.onboarding)

  // Lead: title, big distance, status line.
  show('lead', !view.onboarding).classList.toggle('lead--status-first', view.statusFirst)
  const title = $('title')
  const titleKey = JSON.stringify(view.title)
  if (title.dataset.key !== titleKey) {
    title.dataset.key = titleKey
    title.replaceChildren(
      ...(view.title ?? []).map((p) => {
        if (!p.name) return document.createTextNode(p.text)
        const span = document.createElement('span')
        span.className = 'lead__name'
        span.textContent = p.text
        return span
      }),
    )
  }
  const d = view.distance
  show('distance', !!d).className = `distance${d?.stale ? ' distance--stale' : ''}`
  setText('distance-qual', d?.qual ?? '')
  setText('distance-value', d?.value ?? '')
  setText('distance-unit', d?.unit ?? '')
  const st = view.status
  show('status', !!st).className = `status${st ? ` status--${st.kind}` : ''}`
  setText('status-text', st?.text ?? '')

  // Link.
  show('link', view.link && !!session)
  show('link-actions', view.link && !!session)
  if (session) setText('link', shortLink(session.link))
  if (!view.link) setText('link-note', '')
  setText('note', view.note ?? '')
  show('hint', !!view.hint)
  setText('hint-text', view.hint ?? '')

  // "On your glasses": mirrors the glasses frame.
  const g = view.glasses
  show('glasses', !!g)
  if (g) {
    const arrow = $('glasses-arrow')
    arrow.style.display = g.arrowDeg === null ? 'none' : ''
    if (g.arrowDeg !== null) arrow.style.transform = `rotate(${g.arrowDeg}deg)`
    const url = g.picture ? pictureUrl(style, g.picture) : null
    show('glasses-picture', !!url)
    const img = $<HTMLImageElement>('glasses-img')
    if (url && img.getAttribute('src') !== url) img.src = url
    $('glasses-display').classList.toggle('glasses__display--text', g.arrowDeg === null && !url)
    $('glasses-display').setAttribute('aria-label', `Glasses display: ${g.arrowDeg !== null ? 'arrow, ' : ''}${g.lines.join(', ')}`)
    const box = $('glasses-text')
    const key = JSON.stringify(g.lines)
    if (box.dataset.key !== key) {
      box.dataset.key = key
      box.replaceChildren(
        ...g.lines.map((line, i) => {
          const span = document.createElement('span')
          // Arrow layout: name, distance, status line.
          // Text layout: title, then body. Picture screens: title, then sentences.
          const arrowLines = g.arrowDeg !== null || g.picture === 'ring'
          span.className =
            i === 0 ? 'glasses__name' : !arrowLines && g.layout === 'arrow' ? 'glasses__body' : i === 1 || g.layout === 'plain' ? 'glasses__dist' : 'glasses__line'
          if (i === 1 && arrowLines && line.length > 7) span.classList.add('glasses__dist--long')
          span.textContent = line
          return span
        }),
      )
    }
  }

  // Friend's last message and the last reply attempts.
  show('message', !!view.message)
  setText('message-label', view.message?.label ?? '')
  setText('message-text', view.message?.text ?? '')
  show('replies', view.replies.length > 0)
  const list = $('replies-list')
  const repliesKey = JSON.stringify(view.replies)
  if (list.dataset.key !== repliesKey) {
    list.dataset.key = repliesKey
    list.replaceChildren(
      ...view.replies.map((r) => {
        const li = document.createElement('li')
        li.className = 'replies__row'
        for (const [cls, text] of [['replies__time', r.time], ['', r.text], ['replies__result', r.result]]) {
          const span = document.createElement('span')
          if (cls) span.className = cls
          span.textContent = text
          li.append(span)
        }
        return li
      }),
    )
  }

  // Manage and server label.
  $<HTMLButtonElement>('unpair').disabled = !view.canUnpair
  for (const id of ['new-link', 'start-over']) $<HTMLButtonElement>(id).disabled = !view.canManage
  $('server').className = `server${view.offline ? ' server--offline' : ''}`
  setText('server-label', `Server: ${server}${view.offline ? ' · no connection' : ''}`)
}
