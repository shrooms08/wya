import type { ReplyKey, ReplyResult } from './api'
import type { Interaction, Screen } from './screens'

/*
 * Glasses interaction: gestures -> reply menu, sending, results, friend messages.
 * Owns the temporary screens shown on top of the main screen. Pure logic with injected
 * send and clock, so it is unit tested with fake timers.
 */

export type Gesture = 'press' | 'double' | 'up' | 'down' | 'long'

/** Text shown on the glasses for each reply (the server sends the full text to the friend). */
export const REPLY_TEXT: Record<ReplyKey, string> = {
  where_are_you: 'Where are you?',
  on_my_way: 'On my way',
  where_exactly: 'Where exactly?',
  i_see_you: 'I can see you',
}

export const MENU_TIMEOUT_MS = 8_000
export const RESULT_MS = 2_000
export const MESSAGE_MS = 10_000
export const MESSAGE_MAX_AGE_MS = 10 * 60 * 1000
export const CLOSE_M = 30
const WRAP = 30 // characters per line on the message screen (font is not monospaced; leaves room)

/** Smart default: far away you are coming; close by you can see them. */
export function menuOrder(meters: number | null | undefined): ReplyKey[] {
  return meters != null && meters < CLOSE_M
    ? ['i_see_you', 'where_exactly', 'on_my_way']
    : ['on_my_way', 'where_exactly', 'i_see_you']
}

/** Word-wrap to at most `maxLines` lines of about `width` characters (long words are broken). */
export function wrap(text: string, width = WRAP, maxLines = 3): string[] {
  const lines: string[] = []
  let line = ''
  const flush = () => {
    if (line) lines.push(line)
    line = ''
  }
  for (const word of text.split(' ')) {
    let w = word
    while (w.length > width) {
      flush()
      lines.push(w.slice(0, width))
      w = w.slice(width)
    }
    if (line && line.length + 1 + w.length > width) flush()
    line = line ? `${line} ${w}` : w
  }
  flush()
  if (lines.length > maxLines) {
    lines.length = maxLines
    lines[maxLines - 1] = `${lines[maxLines - 1].slice(0, width - 1).trimEnd()}…`
  }
  return lines
}

export interface MainContext {
  interaction: Interaction
  meters: number | null
  /** Display name of the friend (already sanitised for the glasses). */
  name: string
}

export interface FriendMessageInfo {
  id: number
  text: string
  /** How old the message is now (ms). */
  ageMs: number
}

export interface ReplyAttempt {
  at: number
  key: ReplyKey
  result: ReplyResult | 'sending'
}

type Overlay =
  | { kind: 'menu'; options: ReplyKey[]; index: number; deadline: number }
  | { kind: 'sending'; key: ReplyKey }
  | { kind: 'result'; title: string; deadline: number }
  | { kind: 'message'; id: number; text: string; deadline: number }

export interface InteractionDeps {
  send: (key: ReplyKey) => Promise<ReplyResult>
  /** Called whenever the overlay changes, so the app re-renders. */
  onChange: () => void
  /** Remember which friend message was shown last (survives reloads). */
  loadShownId?: () => number | null
  saveShownId?: (id: number) => void
}

export class InteractionController {
  private overlay: Overlay | null = null
  private main: MainContext = { interaction: 'none', meters: null, name: 'FRIEND' }
  private lastMessage: { id: number; text: string; receivedAt: number; ageAtReceive: number } | null = null
  private shownId: number | null
  private timer: ReturnType<typeof setTimeout> | null = null
  /** Newest first, at most five. */
  readonly attempts: ReplyAttempt[] = []
  private readonly deps: InteractionDeps

  constructor(deps: InteractionDeps) {
    this.deps = deps
    this.shownId = deps.loadShownId?.() ?? null
  }

  /** The main screen's context (call on every render). */
  setMain(ctx: MainContext): void {
    this.main = ctx
  }

  /** The server's current friend message (or null). Shows a new one for 10 s. */
  offerMessage(msg: FriendMessageInfo | null): void {
    if (!msg) return
    if (!this.lastMessage || this.lastMessage.id !== msg.id || this.lastMessage.text !== msg.text) {
      this.lastMessage = { id: msg.id, text: msg.text, receivedAt: Date.now(), ageAtReceive: msg.ageMs }
    }
    if (msg.id !== this.shownId && msg.ageMs < MESSAGE_MAX_AGE_MS && !this.overlay) this.showMessage()
  }

  /** Latest friend message for the panel, if still under 10 minutes old. */
  get message(): { text: string; ageMs: number } | null {
    const m = this.lastMessage
    if (!m) return null
    const ageMs = m.ageAtReceive + (Date.now() - m.receivedAt)
    return ageMs < MESSAGE_MAX_AGE_MS ? { text: m.text, ageMs } : null
  }

  /** Handle a glasses gesture. Returns "exit" when the app should close. */
  gesture(g: Gesture): 'exit' | null {
    const o = this.overlay
    if (!o) return this.onMainGesture(g)
    switch (o.kind) {
      case 'menu':
        if (g === 'up' || g === 'down') {
          const next = Math.max(0, Math.min(o.options.length - 1, o.index + (g === 'down' ? 1 : -1)))
          this.set({ ...o, index: next, deadline: Date.now() + MENU_TIMEOUT_MS })
        } else if (g === 'press' || g === 'long') {
          void this.send(o.options[o.index])
        } else if (g === 'double') {
          this.set(null) // close the menu; never exits the app
        }
        return null
      case 'message':
        if (g === 'press') this.openMenu()
        else if (g === 'long') this.sendTop()
        else if (g === 'double') this.set(null)
        return null
      case 'result':
        if (g === 'double') this.set(null)
        return null
      case 'sending':
        return null
    }
  }

  private onMainGesture(g: Gesture): 'exit' | null {
    const mode = this.main.interaction
    if (g === 'double') return 'exit'
    if (g === 'press') {
      if (mode === 'reply') this.openMenu()
      else if (mode === 'ask') void this.send('where_are_you')
    } else if (g === 'long') {
      this.sendTop()
    } else if (g === 'down') {
      if (this.message) this.showMessage()
    }
    return null
  }

  private sendTop(): void {
    const mode = this.main.interaction
    if (mode === 'reply') void this.send(menuOrder(this.main.meters)[0])
    else if (mode === 'ask') void this.send('where_are_you')
  }

  private openMenu(): void {
    if (this.main.interaction !== 'reply') return
    this.set({ kind: 'menu', options: menuOrder(this.main.meters), index: 0, deadline: Date.now() + MENU_TIMEOUT_MS })
  }

  private showMessage(): void {
    const m = this.lastMessage
    if (!m) return
    this.shownId = m.id
    this.deps.saveShownId?.(m.id)
    this.set({ kind: 'message', id: m.id, text: m.text, deadline: Date.now() + MESSAGE_MS })
  }

  private async send(key: ReplyKey): Promise<void> {
    const attempt: ReplyAttempt = { at: Date.now(), key, result: 'sending' }
    this.attempts.unshift(attempt)
    this.attempts.length = Math.min(this.attempts.length, 5)
    this.set({ kind: 'sending', key })
    let result: ReplyResult
    try {
      result = await this.deps.send(key)
    } catch {
      result = 'failed'
    }
    attempt.result = result
    const title =
      result === 'sent'
        ? `Sent: ${REPLY_TEXT[key]}`
        : result === 'rate_limited'
          ? 'Wait a moment'
          : result === 'unauthorized'
            ? 'Not sent. Open Wya on your phone'
            : 'Not sent. Try again'
    this.set({ kind: 'result', title, deadline: Date.now() + RESULT_MS })
  }

  private set(o: Overlay | null): void {
    this.overlay = o
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (o && 'deadline' in o) {
      this.timer = setTimeout(() => this.expire(), Math.max(0, o.deadline - Date.now()))
    }
    this.deps.onChange()
  }

  private expire(): void {
    const o = this.overlay
    if (!o || !('deadline' in o) || Date.now() < o.deadline) return
    this.set(null)
    // A message that arrived while something else was showing gets its turn now.
    const m = this.lastMessage
    if (m && m.id !== this.shownId && (this.message?.ageMs ?? Infinity) < MESSAGE_MAX_AGE_MS) this.showMessage()
  }

  /** True while a temporary screen (menu, sending, result, message) is up. */
  get busy(): boolean {
    return this.overlay !== null
  }

  /** The temporary screen to show instead of the main screen, or null. */
  screen(): Screen | null {
    const o = this.overlay
    if (!o) return null
    switch (o.kind) {
      case 'menu':
        return {
          kind: 'plain',
          title: `REPLY TO ${this.main.name}`,
          body: o.options.map((k, i) => `${i === o.index ? '▶ ' : '    '}${REPLY_TEXT[k]}`).join('\n'),
        }
      case 'sending':
        return { kind: 'plain', title: `Sending: ${REPLY_TEXT[o.key]}`, body: '' }
      case 'result':
        return { kind: 'plain', title: o.title, body: '' }
      case 'message':
        return { kind: 'plain', title: `${this.main.name}:`, body: wrap(o.text).join('\n') }
    }
  }
}
