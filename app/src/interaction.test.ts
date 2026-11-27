import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReplyKey, ReplyResult } from './api'
import { InteractionController, menuOrder, wrap, type MainContext } from './interaction'

const FAR: MainContext = { interaction: 'reply', meters: 150, name: 'ADA' }
const NEAR: MainContext = { interaction: 'reply', meters: 20, name: 'ADA' }
const ASK: MainContext = { interaction: 'ask', meters: null, name: 'ADA' }
const NONE: MainContext = { interaction: 'none', meters: null, name: 'ADA' }

function setup(result: ReplyResult = 'sent', ctx: MainContext = FAR) {
  const sent: ReplyKey[] = []
  const ui = new InteractionController({
    send: async (key) => {
      sent.push(key)
      await new Promise((r) => setTimeout(r, 50)) // network time
      return result
    },
    onChange: () => {},
  })
  ui.setMain(ctx)
  return { ui, sent, title: () => ui.screen()?.kind === 'plain' ? (ui.screen() as { title: string }).title : null }
}
const body = (ui: InteractionController) => {
  const s = ui.screen()
  return s?.kind === 'plain' ? s.body : null
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('menu order (smart default)', () => {
  it('far away: on my way first; close by: I can see you first', () => {
    expect(menuOrder(150)).toEqual(['on_my_way', 'where_exactly', 'i_see_you'])
    expect(menuOrder(30)).toEqual(['on_my_way', 'where_exactly', 'i_see_you'])
    expect(menuOrder(29.9)).toEqual(['i_see_you', 'where_exactly', 'on_my_way'])
    expect(menuOrder(null)).toEqual(['on_my_way', 'where_exactly', 'i_see_you'])
  })
})

describe('reply menu', () => {
  it('press opens the menu with a marker; swipes move it; press sends the selected reply', async () => {
    const { ui, sent, title } = setup()
    ui.gesture('press')
    expect(title()).toBe('REPLY TO ADA')
    expect(body(ui)).toBe('▶ On my way\n    Where exactly?\n    I can see you')
    ui.gesture('down')
    ui.gesture('down')
    ui.gesture('down') // clamps at the last option
    expect(body(ui)).toBe('    On my way\n    Where exactly?\n▶ I can see you')
    ui.gesture('up')
    expect(body(ui)).toBe('    On my way\n▶ Where exactly?\n    I can see you')
    ui.gesture('press')
    expect(title()).toBe('Sending: Where exactly?')
    await vi.advanceTimersByTimeAsync(60)
    expect(sent).toEqual(['where_exactly'])
    expect(title()).toBe('Sent: Where exactly?')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(ui.screen()).toBeNull() // back to the previous screen
  })

  it('near the friend the menu starts with "I can see you"', () => {
    const { ui } = setup('sent', NEAR)
    ui.gesture('press')
    expect(body(ui)?.split('\n')[0]).toBe('▶ I can see you')
  })

  it('double press closes the menu without sending and does NOT exit', () => {
    const { ui, sent } = setup()
    ui.gesture('press')
    expect(ui.gesture('double')).toBeNull()
    expect(ui.screen()).toBeNull()
    expect(sent).toEqual([])
  })

  it('closes by itself after 8 s without input; input restarts the timer', async () => {
    const { ui } = setup()
    ui.gesture('press')
    await vi.advanceTimersByTimeAsync(7_000)
    ui.gesture('down')
    await vi.advanceTimersByTimeAsync(7_000)
    expect(ui.screen()).not.toBeNull()
    await vi.advanceTimersByTimeAsync(1_100)
    expect(ui.screen()).toBeNull()
  })
})

describe('main screen gestures', () => {
  it('long press sends the top reply immediately (far / near)', async () => {
    const far = setup()
    far.ui.gesture('long')
    const near = setup('sent', NEAR)
    near.ui.gesture('long')
    await vi.advanceTimersByTimeAsync(60)
    expect(far.sent).toEqual(['on_my_way'])
    expect(near.sent).toEqual(['i_see_you'])
    expect(far.title()).toBe('Sent: On my way')
  })

  it('double press on a main screen exits', () => {
    expect(setup().ui.gesture('double')).toBe('exit')
    expect(setup('sent', ASK).ui.gesture('double')).toBe('exit')
  })

  it('no live location: press (and long press) ask where they are', async () => {
    const { ui, sent, title } = setup('sent', ASK)
    ui.gesture('press')
    await vi.advanceTimersByTimeAsync(2_100)
    ui.gesture('long')
    await vi.advanceTimersByTimeAsync(60)
    expect(sent).toEqual(['where_are_you', 'where_are_you'])
    expect(title()).toBe('Sent: Where are you?')
  })

  it('screens without a friend to reply to ignore press and long press', () => {
    const { ui, sent } = setup('sent', NONE)
    ui.gesture('press')
    ui.gesture('long')
    expect(ui.screen()).toBeNull()
    expect(sent).toEqual([])
  })

  it('network failure and rate limit show their own short result', async () => {
    const failed = setup('failed')
    failed.ui.gesture('long')
    const limited = setup('rate_limited')
    limited.ui.gesture('long')
    await vi.advanceTimersByTimeAsync(60)
    expect(failed.title()).toBe('Not sent. Try again')
    expect(limited.title()).toBe('Wait a moment')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(failed.ui.screen()).toBeNull()
  })

  it('keeps the last five attempts with their results, newest first', async () => {
    const { ui } = setup()
    for (let i = 0; i < 7; i++) {
      ui.gesture('long')
      await vi.advanceTimersByTimeAsync(2_100)
    }
    expect(ui.attempts).toHaveLength(5)
    expect(ui.attempts.every((a) => a.result === 'sent')).toBe(true)
  })
})

describe('friend messages', () => {
  it('a new message shows for 10 s as "NAME:" plus wrapped text, then returns', async () => {
    const { ui, title } = setup()
    ui.offerMessage({ id: 7, text: 'I am next to the big fountain by the north entrance of the park', ageMs: 2_000 })
    expect(title()).toBe('ADA:')
    expect(body(ui)?.split('\n').length).toBeLessThanOrEqual(3)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(ui.screen()).toBeNull()
    ui.offerMessage({ id: 7, text: 'I am next to the big fountain by the north entrance of the park', ageMs: 12_000 })
    expect(ui.screen()).toBeNull() // already shown
  })

  it('press during the message opens the reply menu', () => {
    const { ui, title } = setup()
    ui.offerMessage({ id: 8, text: 'here', ageMs: 0 })
    ui.gesture('press')
    expect(title()).toBe('REPLY TO ADA')
  })

  it('swipe down on the main screen shows the last message again while under 10 minutes old', async () => {
    const { ui, title } = setup()
    ui.offerMessage({ id: 9, text: 'by the gate', ageMs: 0 })
    await vi.advanceTimersByTimeAsync(10_000)
    ui.gesture('down')
    expect(title()).toBe('ADA:')
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    ui.gesture('down')
    expect(ui.screen()).toBeNull() // too old now
  })

  it('a message arriving while the menu is open waits until the menu closes', async () => {
    const { ui, title } = setup()
    ui.gesture('press')
    ui.offerMessage({ id: 10, text: 'hi', ageMs: 0 })
    expect(title()).toBe('REPLY TO ADA')
    await vi.advanceTimersByTimeAsync(8_100)
    expect(title()).toBe('ADA:')
  })

  it('an old message (over 10 minutes) is not shown', () => {
    const { ui } = setup()
    ui.offerMessage({ id: 11, text: 'old', ageMs: 11 * 60_000 })
    expect(ui.screen()).toBeNull()
  })
})

describe('wrap', () => {
  it('wraps on words into at most three lines', () => {
    expect(wrap('one two three four five six seven', 10)).toEqual(['one two', 'three four', 'five six…'])
    expect(wrap('short')).toEqual(['short'])
    expect(wrap('x'.repeat(25), 10, 3)).toEqual(['x'.repeat(10), 'x'.repeat(10), 'x'.repeat(5)])
  })
})
