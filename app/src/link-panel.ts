import type { SessionController } from './session'

/*
 * Phone page actions: "Create my link", Copy link, Share (only where the system share sheet
 * exists), and link management. Destructive buttons ask for a second tap instead of a
 * dialog (WebView dialogs are not documented for the Even app).
 */

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T

export const SHARE_TEXT = 'Tap this link to share your live location with me on Wya (you can stop anytime):'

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

async function copyText(text: string, shown: HTMLElement): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // Fallback for WebViews without the async clipboard API: select the shown link and copy it.
    try {
      const range = document.createRange()
      range.selectNodeContents(shown)
      const sel = window.getSelection()
      sel?.removeAllRanges()
      sel?.addRange(range)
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
    const s = sessions.session
    if (!s) return
    const ok = await copyText(s.link, $('link'))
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
    $('link-note').textContent = ''
    refresh()
  })
  confirmButton($<HTMLButtonElement>('start-over'), 'Start over', 'Tap again to delete everything', async () => {
    note(await sessions.startOver(), '')
  })
}
