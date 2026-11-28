import type { Snapshot } from './api'
import type { SessionController, StoredSession } from './session'

/*
 * Phone page: onboarding ("Your name" -> "Create my link") when this phone has no link,
 * otherwise the link with Copy / Send via Telegram / Share, and link management.
 * Destructive buttons ask for a second tap instead of a dialog (WebView dialogs are not
 * documented for the Even app).
 */

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T

export const SHARE_TEXT = 'Tap this link to share your live location with me on Wya (you can stop anytime):'

/** Telegram's share URL for a link and a short message. */
export function telegramShareUrl(link: string, text = SHARE_TEXT): string {
  return `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`
}

/** Two-tap confirmation: the first tap arms the button for 4 s, the second runs `action`. */
function confirmButton(button: HTMLButtonElement, label: string, prompt: string, action: () => Promise<void>): void {
  let armed: ReturnType<typeof setTimeout> | null = null
  const reset = () => {
    if (armed) clearTimeout(armed)
    armed = null
    button.textContent = label
  }
  button.addEventListener('click', async () => {
    if (!armed) {
      button.textContent = prompt
      armed = setTimeout(reset, 4000)
      return
    }
    reset()
    button.disabled = true
    try {
      await action()
    } finally {
      button.disabled = false
    }
  })
}

async function copyText(input: HTMLInputElement): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(input.value)
    return true
  } catch {
    // Fallback for WebViews without the async clipboard API.
    try {
      input.focus()
      input.select()
      return document.execCommand('copy')
    } catch {
      return false
    }
  }
}

export function initLinkPanel(sessions: SessionController, refresh: () => void): void {
  $<HTMLFormElement>('create-form').addEventListener('submit', async (e) => {
    e.preventDefault()
    const button = $<HTMLButtonElement>('create')
    button.disabled = true
    $('create-error').textContent = ''
    const result = await sessions.create($<HTMLInputElement>('name').value)
    button.disabled = false
    if (!result.ok) $('create-error').textContent = result.message
    else refresh()
  })

  $('copy').addEventListener('click', async () => {
    const ok = await copyText($<HTMLInputElement>('link'))
    $('link-note').textContent = ok ? 'Link copied.' : 'Select the link above and copy it.'
  })

  const share = $<HTMLButtonElement>('system-share')
  share.hidden = typeof navigator.share !== 'function'
  share.addEventListener('click', async () => {
    const s = sessions.session
    if (!s) return
    try {
      await navigator.share({ title: 'Wya', text: SHARE_TEXT, url: s.link })
    } catch {
      // cancelled or unavailable
    }
  })

  const note = (r: { ok: boolean; message?: string }, ok: string) => {
    $('manage-note').textContent = r.ok ? ok : (r.message ?? 'Something went wrong.')
  }
  $('unpair').addEventListener('click', async () => {
    note(await sessions.unpair(), 'Friend removed. Your link still works for a new friend.')
    refresh()
  })
  confirmButton($<HTMLButtonElement>('new-link'), 'New link', 'Tap again: old link stops working', async () => {
    note(await sessions.newLink(), 'New link ready. Your old link no longer works.')
    refresh()
  })
  confirmButton($<HTMLButtonElement>('start-over'), 'Start over', 'Tap again to delete everything', async () => {
    note(await sessions.startOver(), '')
  })
}

const STATUS_TEXT: Record<string, string> = {
  waiting_for_friend: 'Waiting for your friend to open the link',
  waiting_for_location: 'Paired. Waiting for their live location',
  live: 'Sharing live location',
  stale: 'Live location paused (no recent update)',
  stopped: 'Stopped sharing',
  friend_left: 'Your friend left (sent /stop)',
}

/** Friend status in words, with the signal quality when live. */
export function statusLine(s: Snapshot['state'] | undefined): string {
  if (!s) return '—'
  const base = STATUS_TEXT[s.status] ?? s.status
  return s.signal ? `${base} · ${s.signal} signal${s.accuracy != null ? ` (±${Math.round(s.accuracy)} m)` : ''}` : base
}

/** Show onboarding or the link section, and the friend status. */
export function updateLinkPanel(session: StoredSession | null, snapshot: Snapshot | null): void {
  $('onboarding').hidden = session !== null
  $('session').hidden = session === null
  if (!session) return
  const link = $<HTMLInputElement>('link')
  if (link.value !== session.link) link.value = session.link
  $<HTMLAnchorElement>('tg-share').href = telegramShareUrl(session.link)
  const s = snapshot?.state
  $('friend').textContent = s?.friendName ?? '—'
  $('status').textContent = statusLine(s)
  $<HTMLButtonElement>('unpair').disabled = !s?.paired
}

/** Small "Server: local" / "Server: live" line on the phone page. */
export function showServerLabel(kind: 'local' | 'live'): void {
  $('server-label').textContent = `Server: ${kind}`
}
