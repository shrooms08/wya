import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Minimal stand-ins for the SDK's data classes.
vi.mock('@evenrealities/even_hub_sdk', () => {
  class Data {
    constructor(d: object) {
      Object.assign(this, d)
    }
  }
  return {
    CreateStartUpPageContainer: Data,
    RebuildPageContainer: Data,
    TextContainerProperty: Data,
    TextContainerUpgrade: Data,
    ImageContainerProperty: Data,
    ImageRawDataUpdate: Data,
    ImageRawDataUpdateResult: { success: 'success' },
  }
})

import { imageKey, PICTURES, type AnimFrame, type ArrowImage, type ArrowStyle } from './arrows'
import { GlassesDisplay, type AnimMode } from './display'
import type { Frame } from './screens'

// Every image key the generator produces, mapped to a one-byte payload naming it.
const KEYS: string[] = []
const FRAMES: AnimFrame[] = ['a1', 'a2', 'full', 'p1', 'p2', 'p3']
for (let d = 0; d < 16; d++) {
  for (const f of FRAMES) KEYS.push(imageKey('code', d, f), imageKey('contour', d, f))
  KEYS.push(imageKey('solid', d, 'full'))
}
KEYS.push(imageKey('code', 'ring', 'full'), imageKey('contour', 'ring', 'full'), imageKey('solid', 'ring', 'full'))
for (const p of PICTURES) KEYS.push(imageKey('contour', p, 'full'))
const IMAGES = new Map(KEYS.map((k, i) => [k, [i]]))

/** Fake bridge: writes take time (Bluetooth), and any overlap or image-during-build is recorded. */
function fakeBridge() {
  const log: { t: number; what: string }[] = []
  const t0 = Date.now()
  let busy = 0
  let building = false
  const write = async (what: string, ms: number) => {
    if (busy) log.push({ t: Date.now() - t0, what: 'OVERLAP' })
    busy++
    await new Promise((r) => setTimeout(r, ms))
    busy--
    log.push({ t: Date.now() - t0, what })
  }
  const bridge = {
    createStartUpPageContainer: vi.fn(async () => {
      building = true
      await write('create', 20)
      building = false
      return 0
    }),
    rebuildPageContainer: vi.fn(async () => {
      building = true
      await write('rebuild', 20)
      building = false
      return true
    }),
    textContainerUpgrade: vi.fn(async (c: { containerName: string; content: string }) => {
      await write(`text ${c.containerName}=${c.content}`, 10)
      return true
    }),
    updateImageRawData: vi.fn(async (d: { imageData: number[] }) => {
      if (building) log.push({ t: Date.now() - t0, what: 'IMAGE DURING BUILD' })
      await write(KEYS[d.imageData[0]], 30)
      return 'success'
    }),
  }
  const images = () => log.filter((e) => /^(contour|code|solid|pic)\//.test(e.what))
  return { bridge, log, images, what: () => log.map((e) => e.what) }
}

const arrow = (image: ArrowImage, line3 = 'updated 10 s ago'): Frame => ({ layout: 'arrow', texts: ['ADA', '150 m', line3], image })
const opts = (anim: AnimMode, style: ArrowStyle = 'code') => ({ style, anim })
const run = (ms: number) => vi.advanceTimersByTimeAsync(ms)

let fake: ReturnType<typeof fakeBridge>
beforeEach(() => {
  vi.useFakeTimers()
  fake = fakeBridge()
})
afterEach(() => {
  expect(fake.what()).not.toContain('OVERLAP') // never two writes at once
  expect(fake.what()).not.toContain('IMAGE DURING BUILD') // never an image while a page is built
  vi.useRealTimers()
})

describe('turn animation', () => {
  it('creates the page, then sends A1, A2, full about 120 ms apart', async () => {
    const d = new GlassesDisplay(fake.bridge as never, IMAGES)
    d.show(arrow(3), opts('turn'))
    await run(1000)
    expect(fake.what()).toEqual(['create', 'code/03/a1', 'code/03/a2', 'code/03/full'])
    const [a1, a2, full] = fake.images().map((e) => e.t - 30) // send start times
    expect(a2 - a1).toBeGreaterThanOrEqual(120)
    expect(a2 - a1).toBeLessThan(160)
    expect(full - a2).toBeGreaterThanOrEqual(120)
    expect(d.imageSends).toBe(3)
  })

  it('abandons a sequence when the direction changes and plays it for the latest direction only', async () => {
    const d = new GlassesDisplay(fake.bridge as never, IMAGES)
    d.show(arrow(4), opts('turn'))
    await run(35) // create done at 20, A1 of 4 in flight
    d.show(arrow(6), opts('turn'))
    d.show(arrow(7), opts('turn'))
    await run(1000)
    expect(fake.images().map((e) => e.what)).toEqual(['code/04/a1', 'code/07/a1', 'code/07/a2', 'code/07/full'])
  })

  it('text arriving mid-animation: remaining frames skipped, final frame, then the text', async () => {
    const d = new GlassesDisplay(fake.bridge as never, IMAGES)
    d.show(arrow(5, 'updated 10 s ago'), opts('turn'))
    await run(60) // A1 sent, waiting for the 120 ms gap
    d.show(arrow(5, 'updated 15 s ago'), opts('turn'))
    await run(1000)
    expect(fake.what()).toEqual(['create', 'code/05/a1', 'code/05/full', 'text line3=updated 15 s ago'])
  })

  it('text waiting before an animation starts goes first, then the animation plays', async () => {
    const d = new GlassesDisplay(fake.bridge as never, IMAGES)
    d.show(arrow(3, 'a'), opts('turn'))
    await run(1000)
    fake.log.length = 0
    d.show(arrow(4, 'b'), opts('turn'))
    await run(1000)
    expect(fake.what()).toEqual(['text line3=b', 'code/04/a1', 'code/04/a2', 'code/04/full'])
  })

  it('off: exactly one full frame per sector change', async () => {
    const d = new GlassesDisplay(fake.bridge as never, IMAGES)
    for (const dir of [0, 1, 2, 2, 3]) {
      d.show(arrow(dir), opts('off'))
      await run(500)
    }
    expect(fake.images().map((e) => e.what)).toEqual(['code/00/full', 'code/01/full', 'code/02/full', 'code/03/full'])
    await run(10_000)
    expect(d.imageSends).toBe(4)
  })

  it('the ring and the solid style are never animated', async () => {
    const d = new GlassesDisplay(fake.bridge as never, IMAGES)
    d.show(arrow('ring', 'Start walking'), opts('pulse'))
    await run(5000)
    d.show(arrow(3), opts('turn', 'solid'))
    await run(5000)
    expect(fake.images().map((e) => e.what)).toEqual(['code/ring/full', 'solid/03/full'])
  })

  it('contour style animates like code: assemble on a new direction, then pulses', async () => {
    const d = new GlassesDisplay(fake.bridge as never, IMAGES)
    d.show(arrow(2), opts('pulse', 'contour'))
    await run(4500)
    expect(fake.images().map((e) => e.what).slice(0, 7)).toEqual([
      'contour/02/a1', 'contour/02/a2', 'contour/02/full', 'contour/02/p1', 'contour/02/p2', 'contour/02/p3', 'contour/02/full',
    ])
    expect(fake.what()).not.toContain('OVERLAP')
  })

  it('a still picture is sent once when its screen appears, never repeated or animated', async () => {
    const d = new GlassesDisplay(fake.bridge as never, IMAGES)
    const pic = (image: ArrowImage, title: string): Frame => ({ layout: 'arrow', texts: [title, 'Send your link', ''], image })
    d.show(pic('hill', 'WYA'), opts('pulse', 'contour'))
    await run(20_000)
    expect(fake.images().map((e) => e.what)).toEqual(['pic/hill/full'])
    d.show(pic('hill', 'WYA'), opts('turn', 'code')) // a style change does not resend a picture
    await run(5000)
    d.show(pic('hill-pin', 'ADA'), opts('pulse', 'contour'))
    await run(20_000)
    expect(fake.images().map((e) => e.what)).toEqual(['pic/hill/full', 'pic/hill-pin/full'])
    expect(d.imageSends).toBe(2)
    expect(fake.what()).not.toContain('IMAGE DURING BUILD')
  })

  it('screens without an arrow send no images', async () => {
    const d = new GlassesDisplay(fake.bridge as never, IMAGES)
    d.show({ layout: 'plain', texts: ['ADA is close', 'Look around · 20 m'], image: null }, opts('pulse'))
    await run(10_000)
    expect(fake.what()).toEqual(['create'])
  })
})

describe('pulse animation', () => {
  it('plays P1, P2, P3, full after 1 s steady, then once every 3 s', async () => {
    const d = new GlassesDisplay(fake.bridge as never, IMAGES)
    d.show(arrow(2), opts('pulse'))
    await run(10_000)
    const imgs = fake.images()
    expect(imgs.slice(0, 3).map((e) => e.what)).toEqual(['code/02/a1', 'code/02/a2', 'code/02/full'])
    const pulses = imgs.slice(3)
    expect(pulses.map((e) => e.what)).toEqual(Array(3).fill(['code/02/p1', 'code/02/p2', 'code/02/p3', 'code/02/full']).flat())
    const starts = pulses.filter((e) => e.what.endsWith('p1')).map((e) => e.t - 30)
    expect(starts[0]).toBeGreaterThanOrEqual(1000 + 20) // >= 1 s after the direction settled
    expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(3000)
    expect(starts[1] - starts[0]).toBeLessThan(3100)
    expect(starts[2] - starts[1]).toBeGreaterThanOrEqual(3000)
  })

  it('no pulse while the sector keeps changing', async () => {
    const d = new GlassesDisplay(fake.bridge as never, IMAGES)
    for (let i = 0; i < 12; i++) {
      d.show(arrow(i % 16), opts('pulse'))
      await run(500)
    }
    expect(fake.images().some((e) => /p\d$/.test(e.what))).toBe(false)
  })

  it('a direction change mid-pulse abandons the pulse and turns to the new direction', async () => {
    const d = new GlassesDisplay(fake.bridge as never, IMAGES)
    d.show(arrow(2), opts('pulse'))
    await run(1060) // first pulse: P1 in flight
    d.show(arrow(9), opts('pulse'))
    await run(1000)
    const names = fake.images().map((e) => e.what)
    expect(names.slice(3)).toEqual(['code/02/p1', 'code/09/a1', 'code/09/a2', 'code/09/full'])
  })

  it('text during a pulse: final frame, then the text', async () => {
    const d = new GlassesDisplay(fake.bridge as never, IMAGES)
    d.show(arrow(2, 'a'), opts('pulse'))
    await run(1100) // P1 sent, waiting for the gap
    d.show(arrow(2, 'b'), opts('pulse'))
    await run(300)
    expect(fake.what().slice(-3)).toEqual(['code/02/p1', 'code/02/full', 'text line3=b'])
  })
})
