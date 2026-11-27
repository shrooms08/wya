import { describe, expect, it, vi } from 'vitest'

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

import { GlassesDisplay } from './display'
import type { Frame } from './screens'

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

/** Fake bridge that records calls; image sends can be held open to simulate Bluetooth time. */
function fakeBridge() {
  const calls: string[] = []
  let hold: ReturnType<typeof deferred<string>> | null = null
  let creating = false
  const bridge = {
    createStartUpPageContainer: vi.fn(async () => {
      creating = true
      calls.push('create')
      await Promise.resolve()
      creating = false
      return 0
    }),
    rebuildPageContainer: vi.fn(async () => {
      creating = true
      calls.push('rebuild')
      await Promise.resolve()
      creating = false
      return true
    }),
    textContainerUpgrade: vi.fn(async (c: { containerName: string; content: string }) => {
      calls.push(`text ${c.containerName}=${c.content}`)
      return true
    }),
    updateImageRawData: vi.fn(async (d: { imageData: number[] }) => {
      if (creating) throw new Error('image sent during page creation')
      calls.push(`image ${d.imageData[0]}`)
      if (hold) return hold.promise
      return 'success'
    }),
  }
  return {
    bridge,
    calls,
    holdImages: () => (hold = deferred<string>()),
    release: () => {
      const h = hold
      hold = null
      h?.resolve('success')
    },
  }
}

const images = new Map<number | 'ring', number[]>([
  ...Array.from({ length: 16 }, (_, i) => [i, [i]] as [number, number[]]),
  ['ring', [99]],
])
const arrowFrame = (image: number | 'ring', line3 = 'updated 10 s ago'): Frame => ({
  layout: 'arrow',
  texts: ['ADA', '150 m', line3],
  image,
})
const flush = () => new Promise((r) => setTimeout(r, 0))

describe('GlassesDisplay', () => {
  it('creates the page first, then sends the image (never during creation)', async () => {
    const f = fakeBridge()
    const d = new GlassesDisplay(f.bridge as never, images)
    d.show(arrowFrame(3))
    await flush()
    expect(f.calls).toEqual(['create', 'image 3'])
    expect(d.imageSends).toBe(1)
  })

  it('sends nothing when nothing changed, and only changed text otherwise', async () => {
    const f = fakeBridge()
    const d = new GlassesDisplay(f.bridge as never, images)
    d.show(arrowFrame(3))
    await flush()
    f.calls.length = 0
    d.show(arrowFrame(3))
    await flush()
    expect(f.calls).toEqual([])
    d.show(arrowFrame(3, 'updated 15 s ago'))
    await flush()
    expect(f.calls).toEqual(['text line3=updated 15 s ago'])
  })

  it('never overlaps image sends and sends only the latest when changes pile up', async () => {
    const f = fakeBridge()
    const d = new GlassesDisplay(f.bridge as never, images)
    d.show(arrowFrame(0))
    await flush()
    f.calls.length = 0
    f.holdImages()
    d.show(arrowFrame(1)) // starts sending 1, held open
    await flush()
    d.show(arrowFrame(2))
    d.show(arrowFrame(3))
    d.show(arrowFrame(4))
    await flush()
    expect(f.calls).toEqual(['image 1']) // nothing else while 1 is in flight
    f.release()
    await flush()
    await flush()
    expect(f.calls).toEqual(['image 1', 'image 4']) // 2 and 3 skipped
    expect(d.imageSends).toBe(3)
  })

  it('switching to a plain screen rebuilds without an image; back to arrow rebuilds then sends', async () => {
    const f = fakeBridge()
    const d = new GlassesDisplay(f.bridge as never, images)
    d.show(arrowFrame(5))
    await flush()
    f.calls.length = 0
    d.show({ layout: 'plain', texts: ['ADA is close', 'Look around · 20 m'], image: null })
    await flush()
    expect(f.calls).toEqual(['rebuild'])
    d.show(arrowFrame('ring', 'Start walking'))
    await flush()
    expect(f.calls).toEqual(['rebuild', 'rebuild', 'image 99'])
  })

  it('a full 360 turn costs one send per sector change', async () => {
    const f = fakeBridge()
    const d = new GlassesDisplay(f.bridge as never, images)
    for (let i = 0; i <= 16; i++) {
      d.show(arrowFrame(i % 16))
      await flush()
    }
    expect(d.imageSends).toBe(17) // first image + 16 changes
  })
})
