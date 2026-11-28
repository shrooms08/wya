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
import { ARROW_IMAGE_HEIGHT, ARROW_IMAGE_WIDTH, imageKey, isPicture, type AnimFrame, type ArrowImage, type ArrowStyle } from './arrows'
import type { Frame } from './screens'

/*
 * Glasses display (576 x 288, monochrome, text left/top aligned, one font).
 *
 * Layouts:
 *  plain: title (x24 y84) and body (x24 y140), as in Phase 2;
 *  arrow: a 144 x 120 image at x24 y84 (vertically centred) and three text lines
 *         at x192, y92 / y128 / y164. The image is an arrow, the ring, or a still picture
 *         (sent once when its screen appears, never animated).
 *
 * ONE queue for every display write, never two sends at once, never an image while the
 * page is being created. Animations (contour and code styles, arrows only):
 *  turn:  on a new direction send A1, A2, full ~120 ms apart; a newer direction abandons
 *         the sequence and starts over for the latest one.
 *  pulse: turn, plus P1, P2, P3, full once every 3 s while the direction has been steady
 *         for >= 1 s and nothing else is being sent.
 * Text has priority: a waiting text update skips the remaining animation frames, sends
 * the final full frame, then the text.
 */

export type AnimMode = 'off' | 'turn' | 'pulse'

export interface ShowOptions {
  style: ArrowStyle
  anim: AnimMode
}

export const FRAME_GAP_MS = 120
export const PULSE_AFTER_MS = 1000
export const PULSE_EVERY_MS = 3000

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
  { id: 3, name: 'line3', x: 192, y: 164, w: 360, h: 72 }, // two lines when it carries the "ask" hint
]

/** Empty content may be rejected; a space renders as blank. */
const nonEmpty = (text: string) => (text === '' ? ' ' : text)
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

interface Shown {
  layout: Frame['layout']
  texts: string[]
  /** Direction whose FULL frame is on screen (`style/image`), or null mid-animation. */
  target: string | null
}

interface Sequence {
  target: string
  keys: string[]
  next: number
}

/** The image frames to send for a new direction, or for a pulse. */
export function framesFor(style: ArrowStyle, image: ArrowImage, anim: AnimMode, kind: 'turn' | 'pulse'): AnimFrame[] {
  const animated = style !== 'solid' && typeof image === 'number' && anim !== 'off'
  if (kind === 'pulse') return animated && anim === 'pulse' ? ['p1', 'p2', 'p3', 'full'] : []
  return animated ? ['a1', 'a2', 'full'] : ['full']
}

export class GlassesDisplay {
  private readonly bridge: EvenAppBridge
  private readonly images: Map<string, number[]>
  private shown: Shown | null = null
  private wanted: Frame | null = null
  private opts: ShowOptions = { style: 'code', anim: 'off' }
  private seq: Sequence | null = null
  private running = false
  private created = false
  private wakeTimer: ReturnType<typeof setTimeout> | null = null
  private lastSendStart = -Infinity
  private targetSince = 0
  private lastPulseStart = -Infinity
  /** Image sends since start (for the panel readout). */
  imageSends = 0

  constructor(bridge: EvenAppBridge, images: Map<string, number[]>) {
    this.bridge = bridge
    this.images = images
  }

  /** Show a frame. Cheap to call often: only differences are sent. */
  show(frame: Frame, opts: ShowOptions): void {
    this.wanted = frame
    this.opts = opts
    void this.pump()
  }

  private targetOf(f: Frame): string | null {
    if (f.layout !== 'arrow') return null
    return isPicture(f.image) ? `pic/${f.image}` : `${this.opts.style}/${f.image}` // a picture is the same in every style
  }

  private async pump(): Promise<void> {
    if (this.running) return // the running loop always works from the newest wanted frame
    this.running = true
    if (this.wakeTimer) clearTimeout(this.wakeTimer)
    this.wakeTimer = null
    try {
      for (let guard = 0; guard < 500 && this.wanted; guard++) {
        if (!(await this.step(this.wanted))) break
      }
    } catch (err) {
      console.warn('Glasses update failed:', err)
      this.seq = null
    } finally {
      this.running = false
      this.scheduleWake()
    }
  }

  /** Do the next single write (or wait). Returns false when there is nothing left to do. */
  private async step(want: Frame): Promise<boolean> {
    if (!this.shown || this.shown.layout !== want.layout) {
      this.seq = null
      return this.buildPage(want)
    }
    const shown = this.shown
    const target = this.targetOf(want)
    const textsDiffer = want.texts.some((t, i) => t !== shown.texts[i])

    // A new direction (or style): start a turn sequence, abandoning any other.
    if (want.layout === 'arrow' && target && target !== shown.target && this.seq?.target !== target) {
      const keys = framesFor(this.opts.style, want.image, this.opts.anim, 'turn').map((f) => imageKey(this.opts.style, want.image, f))
      this.seq = { target, keys, next: 0 }
      this.targetSince = Date.now()
    }

    if (textsDiffer) {
      // Text has priority. Mid-animation: skip the remaining frames, send the final full
      // frame, then the text. Before an animation's first frame: text first, then animate.
      if (this.seq && this.seq.next > 0) {
        this.seq.next = this.seq.keys.length - 1
        return this.sendNextFrame()
      }
      for (let i = 0; i < want.texts.length; i++) {
        if (want.texts[i] !== shown.texts[i] && !(await this.setText(i, want.texts[i]))) return false
      }
      return true
    }

    if (this.seq) {
      const wait = this.seq.next > 0 ? this.lastSendStart + FRAME_GAP_MS - Date.now() : 0
      if (wait > 0) {
        await sleep(wait) // then re-evaluate: the direction or text may have changed meanwhile
        return true
      }
      return this.sendNextFrame()
    }

    // Idle on a steady direction: pulse?
    if (want.layout === 'arrow' && target && this.pulseDue()) {
      const keys = framesFor(this.opts.style, want.image, this.opts.anim, 'pulse').map((f) => imageKey(this.opts.style, want.image, f))
      if (keys.length) {
        this.seq = { target, keys, next: 0 }
        this.lastPulseStart = Date.now()
        return true
      }
    }
    return false
  }

  private pulseDue(): boolean {
    if (this.opts.anim !== 'pulse' || this.seq || !this.shown?.target) return false
    const now = Date.now()
    return now - this.targetSince >= PULSE_AFTER_MS && now - this.lastPulseStart >= PULSE_EVERY_MS
  }

  /** In pulse mode, wake up when the next pulse becomes due. */
  private scheduleWake(): void {
    const want = this.wanted
    if (this.opts.anim !== 'pulse' || want?.layout !== 'arrow' || typeof want.image !== 'number' || this.opts.style === 'solid') return
    const due = Math.max(this.targetSince + PULSE_AFTER_MS, this.lastPulseStart + PULSE_EVERY_MS)
    this.wakeTimer = setTimeout(() => void this.pump(), Math.max(10, due - Date.now()))
  }

  private async sendNextFrame(): Promise<boolean> {
    const seq = this.seq
    if (!seq || !this.shown) return false
    const key = seq.keys[seq.next]
    const last = seq.next === seq.keys.length - 1
    const ok = await this.sendImage(key)
    if (!ok) {
      this.seq = null
      return false
    }
    if (this.seq !== seq) return true // abandoned while sending
    seq.next++
    this.shown.target = last ? seq.target : null
    if (last) this.seq = null
    return true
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
    this.shown = { layout: frame.layout, texts: [...frame.texts], target: null }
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

  private async sendImage(key: string): Promise<boolean> {
    const data = this.images.get(key)
    if (!data) return true // missing image: skip it rather than retry forever
    this.imageSends++
    this.lastSendStart = Date.now()
    if (import.meta.env.DEV) console.debug(`glasses image ${key} #${this.imageSends}`)
    const result = await this.bridge.updateImageRawData(
      new ImageRawDataUpdate({ containerID: ARROW_IMAGE_BOX.id, containerName: ARROW_IMAGE_BOX.name, imageData: data }),
    )
    if (result !== ImageRawDataUpdateResult.success) {
      console.warn('Arrow image send failed:', key, result)
      return false
    }
    return true
  }
}
