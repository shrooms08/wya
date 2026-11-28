import { OsEventTypeList, waitForEvenAppBridge, type EvenAppBridge } from '@evenrealities/even_hub_sdk'
import { ageSeconds, fetchState, postReply, UnauthorizedError, type Snapshot } from './api'
import { preloadArrowImages } from './arrows'
import { API_BASE, POLL_INTERVAL_MS } from './config'
import { quantize, type ArrowSteps } from './direction'
import { GlassesDisplay } from './display'
import { haversineMeters, initialBearingDeg } from './geo'
import { InteractionController, type Gesture } from './interaction'
import { displayName } from './name'
import { getHeading, initHeading, subscribe as subscribeHeading } from './heading'
import { initLinkPanel } from './link-panel'
import { fillInputs, initPanel, updatePanel, type Readout } from './panel'
import { renderPhonePage } from './phone-page'
import { phoneView } from './phone-view'
import { attachBridge, getPosition, getSimulatedPosition, restoreSource, subscribe as subscribePosition } from './position'
import { computeScreen, friendPosition, toFrame, type Frame } from './screens'
import { serverApi, serverKind, SessionController, sdkStore, sessionKey, webStore, type KeyValueStore } from './session'
import { getSettings, subscribe as subscribeSettings } from './settings'

/** Glasses events -> gestures (press, double press, swipe up/down, long press). */
const GESTURES: Partial<Record<OsEventTypeList, Gesture>> = {
  [OsEventTypeList.CLICK_EVENT]: 'press',
  [OsEventTypeList.DOUBLE_CLICK_EVENT]: 'double',
  [OsEventTypeList.SCROLL_TOP_EVENT]: 'up',
  [OsEventTypeList.SCROLL_BOTTOM_EVENT]: 'down',
  [OsEventTypeList.LONG_PRESS_EVENT]: 'long',
}

export interface AppOptions {
  /** Override the server (dev checks against a mock). */
  apiBase?: string
  /** Override where the session is stored (dev checks). */
  store?: KeyValueStore
}

/** The glasses bridge, or null if it does not appear quickly (e.g. a plain browser). */
function bridgeWithin(ms: number): Promise<EvenAppBridge | null> {
  return Promise.race([waitForEvenAppBridge(), new Promise<null>((r) => setTimeout(() => r(null), ms))])
}

/** The normal app: onboarding, polling, heading, arrow, glasses display and phone-side panel. */
export async function startApp({ apiBase = API_BASE, store }: AppOptions = {}): Promise<void> {
  // The wearer key lives in the Even app's storage (SDK) when available, else localStorage.
  const earlyBridge = await bridgeWithin(1500)
  const kind = serverKind(apiBase)
  const sessions = new SessionController(
    store ?? (earlyBridge ? sdkStore(earlyBridge) : webStore()),
    serverApi(apiBase),
    () => {
      if (!sessions.session) snapshot = null
      render()
    },
    // One session per server; a Phase 5A session belonged to the local server.
    { key: sessionKey(apiBase), adoptLegacy: kind === 'local' },
  )

  let snapshot: Snapshot | null = null
  let connected = true // until the first poll says otherwise ("Connecting")
  let display: GlassesDisplay | null = null
  // Arrow sector with hysteresis; reset when the step count changes or there is no direction.
  let arrow: { steps: ArrowSteps; sector: number } | null = null
  const SHOWN_KEY = `wya.shownMessageId@${sessionKey(apiBase).split('@')[1]}`
  const interaction = new InteractionController({
    send: async (key) => {
      const s = sessions.session
      if (!s) return 'unauthorized'
      const result = await postReply(s.wearerKey, key, apiBase)
      if (result === 'unauthorized') await sessions.unauthorized()
      return result
    },
    onChange: () => render(),
    loadShownId: () => {
      try {
        const v = Number(localStorage.getItem(SHOWN_KEY))
        return Number.isFinite(v) && v > 0 ? v : null
      } catch {
        return null
      }
    },
    saveShownId: (id) => {
      try {
        localStorage.setItem(SHOWN_KEY, String(id))
      } catch {
        // ignore
      }
    },
  })

  function frameNow(): { frame: Frame; readout: Readout } {
    const { arrowSteps, arrowRender, arrowAnim } = getSettings()
    const wearer = getPosition()
    const heading = getHeading()
    const main = computeScreen({
      snapshot,
      connected,
      wearer,
      heading: heading?.deg ?? null,
      hasSession: sessions.session !== null,
      nowLocal: Date.now(),
    })
    // Temporary screens (reply menu, sent, friend message) replace the main screen; no arrow.
    interaction.setMain({ interaction: main.interaction ?? 'none', meters: main.meters ?? null, name: displayName(snapshot?.state.friendName) })
    const msg = snapshot?.state.friendMessage
    interaction.offerMessage(
      msg && snapshot ? { id: msg.id, text: msg.text, ageMs: (ageSeconds(snapshot, msg.at) ?? Infinity) * 1000 } : null,
    )
    const screen = interaction.screen() ?? main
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
    const wearer = getPosition()
    const friend = friendPosition(snapshot)
    const view = phoneView({
      hasSession: sessions.session !== null,
      snapshot,
      connected,
      wearer,
      nowLocal: Date.now(),
      frame,
      message: interaction.message,
      attempts: interaction.attempts,
    })
    renderPhonePage(view, sessions.session, kind, arrowStyle)
    updatePanel({ readout, meters: friend && wearer ? haversineMeters(wearer, friend) : null })
  }

  async function poll(): Promise<void> {
    const s = sessions.session
    try {
      if (!s) {
        connected = true
        return // onboarding: nothing to poll
      }
      snapshot = await fetchState(s.wearerKey, apiBase)
      connected = true
      await sessions.sync(snapshot.state.code, snapshot.state.link)
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        await sessions.unauthorized() // session deleted or expired on the server: back to onboarding
      } else {
        connected = false
        console.warn('State fetch failed:', err instanceof Error ? err.message : err)
      }
    } finally {
      render()
      setTimeout(poll, POLL_INTERVAL_MS)
    }
  }

  // Phone-side panel and polling start right away, independent of the glasses display.
  initLinkPanel(sessions, () => void poll())
  initPanel(() => friendPosition(snapshot))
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
  await sessions.init()
  setInterval(render, 1000) // ages counters and expires headings; unchanged text is not resent
  render()
  void poll()

  // Glasses display: preload arrow images first, then build the page.
  const imagesReady = preloadArrowImages()
  void (earlyBridge ? Promise.resolve(earlyBridge) : waitForEvenAppBridge()).then(async (bridge) => {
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
      const type = sysType ?? textType
      if (sysType === OsEventTypeList.SYSTEM_EXIT_EVENT || sysType === OsEventTypeList.ABNORMAL_EXIT_EVENT) {
        unsubscribe()
        return
      }
      // Long-press release, foreground and IMU events map to nothing.
      const gesture = type === null ? undefined : GESTURES[type]
      if (import.meta.env.DEV) console.debug(`gesture ${gesture ?? `(none for event ${type})`}`)
      if (!gesture) return
      // Double press exits from the main screens; on menu/message/result screens it closes them.
      if (interaction.gesture(gesture) === 'exit') void bridge.shutDownPageContainer(1)
    })
  })
}
