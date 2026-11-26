import { OsEventTypeList, waitForEvenAppBridge } from '@evenrealities/even_hub_sdk'
import { fetchState, type Snapshot } from './api'
import { POLL_INTERVAL_MS, SESSION_CODE } from './config'
import { GlassesDisplay } from './display'
import { fillInputs, initPanel, updatePanel } from './panel'
import { getPosition, subscribe } from './position'
import { computeScreen } from './screens'

// Never let a stray error take the app down.
window.addEventListener('unhandledrejection', (e) => {
  console.warn('Unhandled rejection:', e.reason)
  e.preventDefault()
})

let snapshot: Snapshot | null = null
let connected = true // until the first poll says otherwise ("Connecting")
let display: GlassesDisplay | null = null

function render(): void {
  const screen = computeScreen({
    snapshot,
    connected,
    wearer: getPosition(),
    code: SESSION_CODE,
    nowLocal: Date.now(),
  })
  display?.show(screen) // only changed text is actually sent
  updatePanel({ code: SESSION_CODE, snapshot, connected, screen })
}

async function poll(): Promise<void> {
  try {
    snapshot = await fetchState(SESSION_CODE)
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
initPanel(SESSION_CODE)
fillInputs(getPosition())
subscribe((position) => {
  fillInputs(position)
  render()
})
setInterval(render, 1000) // ages the "updated N s ago" text; unchanged text is not resent
render()
void poll()

// Glasses display.
void waitForEvenAppBridge().then(async (bridge) => {
  const glasses = new GlassesDisplay(bridge)
  const ok = await glasses.create(
    computeScreen({ snapshot, connected, wearer: getPosition(), code: SESSION_CODE, nowLocal: Date.now() }),
  )
  if (!ok) return
  display = glasses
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
