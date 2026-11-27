import { OsEventTypeList, waitForEvenAppBridge } from '@evenrealities/even_hub_sdk'
import { fetchState, type Snapshot } from './api'
import { preloadArrowImages } from './arrows'
import { API_BASE, POLL_INTERVAL_MS, SESSION_CODE } from './config'
import { quantize, type ArrowSteps } from './direction'
import { GlassesDisplay } from './display'
import { initialBearingDeg } from './geo'
import { getHeading, initHeading, subscribe as subscribeHeading } from './heading'
import { fillInputs, initPanel, updatePanel, type Readout } from './panel'
import { attachBridge, getPosition, getSimulatedPosition, restoreSource, subscribe as subscribePosition } from './position'
import { computeScreen, friendPosition, toFrame, type Frame } from './screens'
import { getSettings, subscribe as subscribeSettings } from './settings'

export interface AppOptions {
  /** Override the server (dev checks against a mock). */
  apiBase?: string
}

/** The normal app: polling, heading, arrow, glasses display and phone-side panel. */
export function startApp({ apiBase = API_BASE }: AppOptions = {}): void {
  let snapshot: Snapshot | null = null
  let connected = true // until the first poll says otherwise ("Connecting")
  let display: GlassesDisplay | null = null
  // Arrow sector with hysteresis; reset when the step count changes or there is no direction.
  let arrow: { steps: ArrowSteps; sector: number } | null = null

  function frameNow(): { frame: Frame; readout: Readout } {
    const { arrowSteps, arrowRender, arrowAnim } = getSettings()
    const wearer = getPosition()
    const heading = getHeading()
    const screen = computeScreen({
      snapshot,
      connected,
      wearer,
      heading: heading?.deg ?? null,
      code: SESSION_CODE,
      nowLocal: Date.now(),
    })
    const steps: ArrowSteps = arrowRender === 'text' ? 8 : arrowSteps // text mode has 8 arrows
    if (screen.kind === 'arrow' && screen.relAngle !== null) {
      const previous = arrow && arrow.steps === steps ? arrow.sector : null
      arrow = { steps, sector: quantize(screen.relAngle, steps, previous) }
    } else {
      arrow = null
    }
    const friend = friendPosition(snapshot)
    const readout: Readout = {
      bearing: friend && wearer ? initialBearingDeg(wearer, friend) : null,
      heading,
      relAngle: screen.kind === 'arrow' ? screen.relAngle : null,
      sector: arrow ? `${arrow.sector}/${arrow.steps}` : null,
      imageSends: display?.imageSends ?? 0,
      anim: arrowRender === 'image' ? arrowAnim : 'off (text render)',
    }
    return { frame: toFrame(screen, arrow?.sector ?? null, steps, arrowRender), readout }
  }

  function render(): void {
    const { frame, readout } = frameNow()
    const { arrowStyle, arrowAnim } = getSettings()
    display?.show(frame, { style: arrowStyle, anim: arrowAnim }) // only changes are sent
    updatePanel({ snapshot, connected, frame, readout })
  }

  async function poll(): Promise<void> {
    try {
      snapshot = await fetchState(SESSION_CODE, apiBase)
      connected = true
    } catch (err) {
      connected = false
      console.warn('State fetch failed:', err instanceof Error ? err.message : err)
    } finally {
      render()
      setTimeout(poll, POLL_INTERVAL_MS)
    }
  }

  // Phone-side panel and polling start right away, independent of the glasses bridge.
  initPanel(SESSION_CODE, () => friendPosition(snapshot))
  initHeading()
  let shownSimulated = getSimulatedPosition()
  fillInputs(shownSimulated)
  subscribePosition(() => {
    const sim = getSimulatedPosition()
    if (sim !== shownSimulated) fillInputs((shownSimulated = sim)) // don't clobber typing on phone fixes
    render()
  })
  subscribeHeading(render)
  subscribeSettings(render)
  restoreSource()
  setInterval(render, 1000) // ages counters and expires headings; unchanged text is not resent
  render()
  void poll()

  // Glasses display: preload arrow images first, then build the page.
  const imagesReady = preloadArrowImages()
  void waitForEvenAppBridge().then(async (bridge) => {
    attachBridge(bridge)
    display = new GlassesDisplay(bridge, await imagesReady)
    render()

    // Reads the event type out of one envelope. CLICK_EVENT is 0 and protobuf omits
    // zero values, so a tap arrives with eventType undefined; resolve that default only
    // INSIDE an envelope that exists.
    const eventTypeOf = (envelope?: { eventType?: OsEventTypeList }): OsEventTypeList | null =>
      envelope ? (envelope.eventType ?? OsEventTypeList.CLICK_EVENT) : null

    const unsubscribe = bridge.onEvenHubEvent((event) => {
      const sysType = eventTypeOf(event.sysEvent)
      const textType = eventTypeOf(event.textEvent)
      // Double press exits, whichever envelope it arrives in.
      if (sysType === OsEventTypeList.DOUBLE_CLICK_EVENT || textType === OsEventTypeList.DOUBLE_CLICK_EVENT) {
        void bridge.shutDownPageContainer(1)
        return
      }
      // Single press: intentionally does nothing for now.
      if (sysType === OsEventTypeList.SYSTEM_EXIT_EVENT || sysType === OsEventTypeList.ABNORMAL_EXIT_EVENT) {
        unsubscribe()
      }
    })
  })
}
