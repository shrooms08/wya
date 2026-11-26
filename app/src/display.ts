import {
  CreateStartUpPageContainer,
  RebuildPageContainer,
  TextContainerProperty,
  TextContainerUpgrade,
  type EvenAppBridge,
} from '@evenrealities/even_hub_sdk'
import type { Screen } from './screens'

// 576x288 monochrome canvas. Text is left/top aligned with one fixed font, so we
// place a title line and a body block a little above the vertical middle.
const TITLE = { containerID: 1, containerName: 'title' }
const BODY = { containerID: 2, containerName: 'body' }

/** Empty content may be rejected; a space renders as blank. */
const nonEmpty = (text: string) => (text === '' ? ' ' : text)

/**
 * Glasses display. Bluetooth discipline: a container is only rewritten when its
 * text actually changed, and writes are queued so they never overlap.
 */
export class GlassesDisplay {
  private shown: Screen | null = null
  private queue: Promise<void> = Promise.resolve()
  private readonly bridge: EvenAppBridge

  constructor(bridge: EvenAppBridge) {
    this.bridge = bridge
  }

  /**
   * Create the page. The startup page can only be created once per app run: after a
   * WebView reload (e.g. dev hot reload) creation fails, so we rebuild the page instead.
   */
  async create(initial: Screen): Promise<boolean> {
    const textObject = [
      new TextContainerProperty({
        ...TITLE,
        xPosition: 24,
        yPosition: 84,
        width: 528,
        height: 52,
        borderWidth: 0,
        paddingLength: 4,
        isEventCapture: 0,
        content: nonEmpty(initial.title),
      }),
      new TextContainerProperty({
        ...BODY,
        xPosition: 24,
        yPosition: 140,
        width: 528,
        height: 100,
        borderWidth: 0,
        paddingLength: 4,
        isEventCapture: 1, // exactly one container captures input (needed for double-press exit)
        content: nonEmpty(initial.body),
      }),
    ]
    const created = await this.bridge.createStartUpPageContainer(
      new CreateStartUpPageContainer({ containerTotalNum: 2, textObject }),
    )
    let ok = created === 0
    if (!ok) {
      ok = await this.bridge.rebuildPageContainer(new RebuildPageContainer({ containerTotalNum: 2, textObject }))
      console.log(`Glasses page create returned ${created}; rebuild ${ok ? 'succeeded' : 'failed'}`)
    } else {
      console.log('Glasses page created')
    }
    if (ok) this.shown = { ...initial }
    return ok
  }

  /** Show a screen; only changed containers are sent. */
  show(screen: Screen): void {
    this.queue = this.queue.then(() => this.apply(screen)).catch((err) => {
      console.warn('Glasses update failed:', err)
    })
  }

  private async apply(screen: Screen): Promise<void> {
    if (!this.shown) return
    if (screen.title !== this.shown.title) {
      this.shown.title = screen.title
      const ok = await this.bridge.textContainerUpgrade(
        new TextContainerUpgrade({ ...TITLE, content: nonEmpty(screen.title) }),
      )
      if (!ok) this.shown.title = '\u0000' // force a resend next time
    }
    if (screen.body !== this.shown.body) {
      this.shown.body = screen.body
      const ok = await this.bridge.textContainerUpgrade(
        new TextContainerUpgrade({ ...BODY, content: nonEmpty(screen.body) }),
      )
      if (!ok) this.shown.body = '\u0000'
    }
  }
}
