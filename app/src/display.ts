import {
  CreateStartUpPageContainer,
  ImageContainerProperty,
  ImageRawDataUpdate,
  ImageRawDataUpdateResult,
  RebuildPageContainer,
  TextContainerProperty,
  TextContainerUpgrade,
  type EvenAppBridge,
} from '@evenrealities/even_hub_sdk'
import { ARROW_IMAGE_HEIGHT, ARROW_IMAGE_WIDTH, type ArrowImage } from './arrows'
import type { Frame } from './screens'

/*
 * Glasses display (576 x 288, monochrome, text left/top aligned, one font).
 *
 * Two layouts:
 *  plain: title (x24 y84) and body (x24 y140), as in Phase 2;
 *  arrow: a 144 x 120 arrow image at x24 y84 (vertically centred) and three text lines
 *         at x192, y92 / y128 / y164.
 * Switching layout rebuilds the page; texts are only rewritten when they change.
 *
 * Image discipline: images are sent one at a time, never while a page is being created
 * or rebuilt, and only the newest wanted image is sent when several changes pile up.
 */

interface Box {
  id: number
  name: string
  x: number
  y: number
  w: number
  h: number
}

const PLAIN_TEXT: Box[] = [
  { id: 1, name: 'title', x: 24, y: 84, w: 528, h: 52 },
  { id: 2, name: 'body', x: 24, y: 140, w: 528, h: 100 },
]
export const ARROW_IMAGE_BOX: Box = { id: 4, name: 'arrow', x: 24, y: 84, w: ARROW_IMAGE_WIDTH, h: ARROW_IMAGE_HEIGHT }
const ARROW_TEXT: Box[] = [
  { id: 1, name: 'line1', x: 192, y: 92, w: 360, h: 36 },
  { id: 2, name: 'line2', x: 192, y: 128, w: 360, h: 36 },
  { id: 3, name: 'line3', x: 192, y: 164, w: 360, h: 36 },
]

/** Empty content may be rejected; a space renders as blank. */
const nonEmpty = (text: string) => (text === '' ? ' ' : text)

interface Shown {
  layout: Frame['layout']
  texts: string[]
  image: ArrowImage | null
}

export class GlassesDisplay {
  private readonly bridge: EvenAppBridge
  private readonly images: Map<ArrowImage, number[]>
  private shown: Shown | null = null
  private wanted: Frame | null = null
  private running = false
  private created = false
  /** Image sends since start (for the panel readout). */
  imageSends = 0

  constructor(bridge: EvenAppBridge, images: Map<ArrowImage, number[]>) {
    this.bridge = bridge
    this.images = images
  }

  /** Show a frame. Cheap to call often: only differences are sent. */
  show(frame: Frame): void {
    this.wanted = frame
    void this.pump()
  }

  private async pump(): Promise<void> {
    if (this.running) return // the running loop picks up the newest wanted frame
    this.running = true
    try {
      for (let guard = 0; guard < 20 && this.wanted; guard++) {
        const want = this.wanted
        if (!this.shown || this.shown.layout !== want.layout) {
          if (!(await this.buildPage(want))) break
          continue
        }
        let ok = true
        for (let i = 0; i < want.texts.length && ok; i++) {
          if (want.texts[i] !== this.shown.texts[i]) ok = await this.setText(i, want.texts[i])
        }
        // Read `wanted` again: if newer frames arrived meanwhile, send only the newest image.
        const latest = this.wanted
        if (ok && latest.layout === 'arrow' && this.shown.layout === 'arrow' && latest.image !== this.shown.image) {
          ok = await this.sendImage(latest.image)
        }
        if (!ok || this.isShown(this.wanted)) break
      }
    } catch (err) {
      console.warn('Glasses update failed:', err)
    } finally {
      this.running = false
    }
  }

  private isShown(f: Frame): boolean {
    const s = this.shown
    return !!s && s.layout === f.layout && s.image === f.image && f.texts.every((t, i) => s.texts[i] === t)
  }

  private textBoxes(layout: Frame['layout']): Box[] {
    return layout === 'plain' ? PLAIN_TEXT : ARROW_TEXT
  }

  /** Create (first time) or rebuild the page for a layout. No image is sent here. */
  private async buildPage(frame: Frame): Promise<boolean> {
    const boxes = this.textBoxes(frame.layout)
    const textObject = boxes.map(
      (b, i) =>
        new TextContainerProperty({
          containerID: b.id,
          containerName: b.name,
          xPosition: b.x,
          yPosition: b.y,
          width: b.w,
          height: b.h,
          borderWidth: 0,
          paddingLength: 4,
          isEventCapture: i === boxes.length - 1 ? 1 : 0, // exactly one captures input
          content: nonEmpty(frame.texts[i] ?? ''),
        }),
    )
    const b = ARROW_IMAGE_BOX
    const imageObject =
      frame.layout === 'arrow'
        ? [new ImageContainerProperty({ containerID: b.id, containerName: b.name, xPosition: b.x, yPosition: b.y, width: b.w, height: b.h })]
        : []
    const containerTotalNum = textObject.length + imageObject.length

    let ok = false
    if (!this.created) {
      const result = await this.bridge.createStartUpPageContainer(
        new CreateStartUpPageContainer({ containerTotalNum, textObject, imageObject }),
      )
      ok = result === 0
      if (!ok) console.log(`Glasses page create returned ${result}; rebuilding instead`)
    }
    // The startup page exists once per app run (a WebView reload makes create fail): rebuild.
    if (!ok) ok = await this.bridge.rebuildPageContainer(new RebuildPageContainer({ containerTotalNum, textObject, imageObject }))
    if (!ok) {
      console.warn('Glasses page build failed')
      return false
    }
    this.created = true
    this.shown = { layout: frame.layout, texts: [...frame.texts], image: null }
    return true
  }

  private async setText(i: number, text: string): Promise<boolean> {
    if (!this.shown) return false
    const b = this.textBoxes(this.shown.layout)[i]
    const ok = await this.bridge.textContainerUpgrade(
      new TextContainerUpgrade({ containerID: b.id, containerName: b.name, content: nonEmpty(text) }),
    )
    if (ok) this.shown.texts[i] = text
    return ok
  }

  private async sendImage(key: ArrowImage): Promise<boolean> {
    if (!this.shown) return false
    const data = this.images.get(key)
    if (!data) {
      this.shown.image = key // nothing to send; don't retry forever
      return true
    }
    this.imageSends++
    const result = await this.bridge.updateImageRawData(
      new ImageRawDataUpdate({ containerID: ARROW_IMAGE_BOX.id, containerName: ARROW_IMAGE_BOX.name, imageData: data }),
    )
    if (result !== ImageRawDataUpdateResult.success) {
      console.warn('Arrow image send failed:', result)
      return false
    }
    this.shown.image = key
    return true
  }
}
