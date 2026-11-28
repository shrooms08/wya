/*
 * THROWAWAY investigation code (Phase 3A). Never part of the normal app flow:
 * main.ts only loads this in dev builds when the URL has ?lab=<name>, e.g.
 *   http://localhost:5173/?lab=imu
 * Labs: location, imu, orientation, input, arrows, images.
 * Results are printed to the console as lines starting with "LAB".
 */
import {
  AppLocationAccuracy,
  CreateStartUpPageContainer,
  EvenAppMethod,
  ImageContainerProperty,
  ImageRawDataUpdate,
  ImuReportPace,
  ListContainerProperty,
  ListItemContainerProperty,
  OsEventTypeList,
  RebuildPageContainer,
  TextContainerProperty,
  waitForEvenAppBridge,
  type EvenAppBridge,
} from '@evenrealities/even_hub_sdk'

const out: string[] = []
function log(...parts: unknown[]): void {
  const line = parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ')
  console.log(`LAB ${line}`)
  out.push(line)
  const el = document.getElementById('lab')
  if (el) el.textContent = out.join('\n')
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function page(bridge: EvenAppBridge, textObject: TextContainerProperty[], imageObject: ImageContainerProperty[] = []) {
  const containerTotalNum = textObject.length + imageObject.length
  const created = await bridge.createStartUpPageContainer(new CreateStartUpPageContainer({ containerTotalNum, textObject, imageObject }))
  if (created === 0) return true
  return bridge.rebuildPageContainer(new RebuildPageContainer({ containerTotalNum, textObject, imageObject }))
}

function text(id: number, content: string, y = 0, h = 288, capture = 1) {
  return new TextContainerProperty({
    containerID: id,
    containerName: `t${id}`,
    xPosition: 0,
    yPosition: y,
    width: 576,
    height: h,
    borderWidth: 0,
    paddingLength: 4,
    isEventCapture: capture,
    content,
  })
}

/** Log raw host->web pushes by wrapping bridge-looking window functions. */
function tapRawPushes(): void {
  const w = window as unknown as Record<string, unknown>
  const names = Object.keys(w).filter((k) => /listen|evenapp|flutter/i.test(k))
  log('window bridge-like keys:', names)
  for (const k of names) {
    const fn = w[k]
    if (typeof fn !== 'function') continue
    w[k] = function (this: unknown, ...args: unknown[]) {
      const s = JSON.stringify(args)
      if (!/audio/i.test(s)) log(`RAW push via ${k}:`, s.slice(0, 600))
      return (fn as (...a: unknown[]) => unknown).apply(this, args)
    }
  }
}

// ---------- labs ----------

async function labLocation(bridge: EvenAppBridge) {
  try {
    const raw = await Promise.race([
      bridge.callEvenApp(EvenAppMethod.GetAppLocation, { accuracy: 'high', timeoutMs: 5000 }),
      wait(8000).then(() => 'TIMEOUT 8s'),
    ])
    log('raw getAppLocation result:', raw)
  } catch (e) {
    log('raw getAppLocation threw:', String(e))
  }
  try {
    const one = await Promise.race([bridge.getAppLocation({ accuracy: AppLocationAccuracy.High, timeoutMs: 5000 }), wait(8000).then(() => 'TIMEOUT 8s')])
    log('getAppLocation (normalized):', one)
  } catch (e) {
    log('getAppLocation threw:', String(e))
  }
  let pushes = 0
  const unsub = bridge.onAppLocationChanged((loc) => {
    pushes++
    if (pushes <= 3) log('onAppLocationChanged:', loc)
  })
  try {
    const started = await Promise.race([
      bridge.startAppLocationUpdates({ accuracy: AppLocationAccuracy.High, intervalMs: 1000, distanceFilter: 0 }),
      wait(8000).then(() => 'TIMEOUT 8s'),
    ])
    log('startAppLocationUpdates ->', started)
  } catch (e) {
    log('startAppLocationUpdates threw:', String(e))
  }
  await wait(10000)
  log(`location pushes in 10 s: ${pushes}`)
  unsub()
  await bridge.stopAppLocationUpdates().then((r) => log('stopAppLocationUpdates ->', r)).catch((e) => log('stop threw', String(e)))
}

async function labImu(bridge: EvenAppBridge) {
  await page(bridge, [text(1, 'IMU lab')])
  let n = 0
  const samples: unknown[] = []
  const unsub = bridge.onEvenHubEvent((ev) => {
    if (ev.sysEvent?.eventType === OsEventTypeList.IMU_DATA_REPORT || ev.sysEvent?.imuData) {
      n++
      if (samples.length < 3) samples.push(ev)
    }
  })
  const on = await bridge.imuControl(true, ImuReportPace.P100).catch((e) => `threw ${e}`)
  log('imuControl(true, P100) ->', on)
  await wait(5000)
  await bridge.imuControl(false).catch(() => undefined)
  unsub()
  log(`IMU events in 5 s: ${n}`)
  for (const s of samples) log('IMU sample:', s)
}

async function labOrientation() {
  const w = window as unknown as Record<string, unknown>
  const DOE = w.DeviceOrientationEvent as { requestPermission?: unknown } | undefined
  log('DeviceOrientationEvent exists:', !!DOE, 'requestPermission:', typeof DOE?.requestPermission)
  log("'ondeviceorientationabsolute' in window:", 'ondeviceorientationabsolute' in window)
  log('DeviceMotionEvent exists:', 'DeviceMotionEvent' in window)
  const counts: Record<string, number> = { deviceorientation: 0, deviceorientationabsolute: 0, devicemotion: 0 }
  const first: Record<string, unknown> = {}
  for (const type of Object.keys(counts)) {
    window.addEventListener(type, (e: Event) => {
      counts[type]++
      if (!first[type]) {
        const o = e as DeviceOrientationEvent & { webkitCompassHeading?: number }
        first[type] = { alpha: o.alpha, beta: o.beta, gamma: o.gamma, absolute: o.absolute, webkitCompassHeading: o.webkitCompassHeading }
      }
    })
  }
  await wait(5000)
  log('orientation events in 5 s:', counts, first)
}

async function labInput(bridge: EvenAppBridge) {
  await page(bridge, [text(1, 'INPUT lab: events are logged, nothing exits')])
  bridge.onEvenHubEvent((ev) => {
    const env = ev.sysEvent ? 'sysEvent' : ev.textEvent ? 'textEvent' : ev.listEvent ? 'listEvent' : ev.menuItemClickEvent ? 'menuItemClickEvent' : 'other'
    const e = ev.sysEvent ?? ev.textEvent ?? ev.listEvent
    const type = e && 'eventType' in e ? (e.eventType ?? OsEventTypeList.CLICK_EVENT) : null
    const source = ev.sysEvent?.eventSource
    log('INPUT', { envelope: env, eventType: type, name: type !== null ? OsEventTypeList[type] : null, eventSource: source, raw: ev.jsonData })
  })
  log('input lab ready')
  await wait(60000)
}

async function labArrows(bridge: EvenAppBridge) {
  const content = [
    'A: ↑ ↗ → ↘ ↓ ↙ ← ↖',
    'B: ▲ ▶ ▼ ◀',
    'C: ^ > v <  (ascii)',
    'D: ↑↗→↘↓↙←↖▲▶▼◀',
  ].join('\n')
  const ok = await page(bridge, [text(1, content)])
  log('arrows page ->', ok)
}

/** Draw a simple arrow (pointing at angleDeg, 0 = up) on a canvas. */
function arrowCanvas(w: number, h: number, angleDeg: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const g = c.getContext('2d')!
  g.fillStyle = '#000'
  g.fillRect(0, 0, w, h)
  g.translate(w / 2, h / 2)
  g.rotate((angleDeg * Math.PI) / 180)
  const s = Math.min(w, h) * 0.42
  g.fillStyle = '#fff'
  g.beginPath()
  g.moveTo(0, -s)
  g.lineTo(s * 0.6, 0)
  g.lineTo(s * 0.22, 0)
  g.lineTo(s * 0.22, s)
  g.lineTo(-s * 0.22, s)
  g.lineTo(-s * 0.22, 0)
  g.lineTo(-s * 0.6, 0)
  g.closePath()
  g.fill()
  return c
}

function gray8(c: HTMLCanvasElement): number[] {
  const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data
  const out: number[] = new Array(c.width * c.height)
  for (let i = 0; i < out.length; i++) out[i] = d[i * 4] // red channel of a black/white image
  return out
}

function gray4Packed(c: HTMLCanvasElement): number[] {
  const g8 = gray8(c)
  const out: number[] = []
  for (let i = 0; i < g8.length; i += 2) out.push(((g8[i] >> 4) << 4) | ((g8[i + 1] ?? 0) >> 4))
  return out
}

async function png(c: HTMLCanvasElement): Promise<number[]> {
  const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/png'))
  return Array.from(new Uint8Array(await blob.arrayBuffer()))
}

async function labImages(bridge: EvenAppBridge) {
  for (const [w, h] of [
    [160, 120],
    [96, 72],
  ]) {
    const img = new ImageContainerProperty({ containerID: 2, containerName: 'arrow', xPosition: (576 - w) / 2, yPosition: 40, width: w, height: h })
    const ok = await page(bridge, [text(1, `IMAGE ${w}x${h}`, 220, 60, 1)], [img])
    log(`page with ${w}x${h} image + text ->`, ok)
    const a = arrowCanvas(w, h, 0)
    const b = arrowCanvas(w, h, 90)
    for (const [fmt, enc] of [
      ['gray8', async (c: HTMLCanvasElement) => gray8(c)],
      ['gray4', async (c: HTMLCanvasElement) => gray4Packed(c)],
      ['png', png],
    ] as const) {
      const da = await enc(a)
      const db = await enc(b)
      const times: number[] = []
      const results = new Set<string>()
      for (let i = 0; i < 20; i++) {
        const t0 = performance.now()
        const r = await bridge.updateImageRawData(new ImageRawDataUpdate({ containerID: 2, containerName: 'arrow', imageData: i % 2 ? db : da }))
        times.push(performance.now() - t0)
        results.add(String(r))
      }
      times.sort((x, y) => x - y)
      const avg = times.reduce((s, x) => s + x, 0) / times.length
      log(`${w}x${h} ${fmt} bytes=${da.length}: avg ${avg.toFixed(1)} ms, median ${times[10].toFixed(1)}, min ${times[0].toFixed(1)}, max ${times[19].toFixed(1)}, results ${[...results].join(',')}`)
      await wait(500)
    }
  }
}

/** Same arrow sent as gray8 / gray4 / png into three containers, for a visual check. */
async function labImageFormats(bridge: EvenAppBridge) {
  const w = 96
  const h = 72
  const imgs = [0, 1, 2].map(
    (i) => new ImageContainerProperty({ containerID: 2 + i, containerName: `img${i}`, xPosition: 40 + i * 176, yPosition: 60, width: w, height: h }),
  )
  await page(bridge, [text(1, 'gray8            gray4            png', 160, 60, 1)], imgs)
  const c = arrowCanvas(w, h, 45)
  const data = [gray8(c), gray4Packed(c), await png(c)]
  for (let i = 0; i < 3; i++) {
    const r = await bridge.updateImageRawData(new ImageRawDataUpdate({ containerID: 2 + i, containerName: `img${i}`, imageData: data[i] }))
    log(`format ${['gray8', 'gray4', 'png'][i]} ->`, r)
  }
}

/**
 * Scenes: the REAL app against a mock server, driven by commands polled from
 * <ctl>/ctl so the simulator can be screenshotted per scene (dev only).
 * URL: /?lab=scenes&ctl=http://localhost:8788
 */
async function labScenes(ctl: string) {
  const [{ startApp }, position, heading, settings, { memoryStore }] = await Promise.all([
    import('../app'),
    import('../position'),
    import('../heading'),
    import('../settings'),
    import('../session'),
  ])
  // Session storage for the check: empty (onboarding) or pre-filled (?store=session).
  const store = memoryStore()
  if (new URLSearchParams(location.search).get('store') === 'session') {
    const res = await fetch(`${ctl}/mock-session`)
    await store.set('wya.session', await res.text())
  }
  void startApp({ apiBase: ctl, store })
  let seq = -1
  setInterval(async () => {
    try {
      const cmd = (await (await fetch(`${ctl}/ctl`, { cache: 'no-store' })).json()) as {
        seq: number
        pos?: { lat: number; lon: number }
        heading?: number
        steps?: 8 | 16
        render?: 'image' | 'text'
        style?: 'contour' | 'code' | 'solid'
        anim?: 'off' | 'turn' | 'pulse'
        fill?: { id: string; value: string }
        submit?: string
        click?: string
      }
      if (cmd.seq === seq) return
      seq = cmd.seq
      settings.updateSettings({
        ...(cmd.steps && { arrowSteps: cmd.steps }),
        ...(cmd.render && { arrowRender: cmd.render }),
        ...(cmd.style && { arrowStyle: cmd.style }),
        ...(cmd.anim && { arrowAnim: cmd.anim }),
      })
      if (cmd.pos) {
        heading.noteTeleport()
        position.setSimulatedPosition(cmd.pos)
      }
      if (cmd.heading !== undefined) heading.setSimulatedHeading(cmd.heading)
      // Drive the phone page like a person would (the simulator cannot click the WebView).
      if (cmd.fill) (document.getElementById(cmd.fill.id) as HTMLInputElement).value = cmd.fill.value
      if (cmd.submit) (document.getElementById(cmd.submit) as HTMLFormElement).requestSubmit()
      if (cmd.click) (document.getElementById(cmd.click) as HTMLElement).click()
      console.log('LAB scene applied', JSON.stringify(cmd))
    } catch {
      /* mock not up yet */
    }
  }, 300)
}

/** Native list: which events arrive for swipe / press / double press / long press? */
async function labList(bridge: EvenAppBridge) {
  const list = new ListContainerProperty({
    containerID: 2,
    containerName: 'menu',
    xPosition: 24,
    yPosition: 100,
    width: 400,
    height: 150,
    borderWidth: 0,
    paddingLength: 4,
    isEventCapture: 1,
    itemContainer: new ListItemContainerProperty({ itemCount: 3, itemWidth: 380, isItemSelectBorderEn: 1, itemName: ['On my way', 'Where exactly?', 'I can see you'] }),
  })
  const title = text(1, 'REPLY TO TUNDE', 40, 50, 0)
  const containerTotalNum = 2
  const created = await bridge.createStartUpPageContainer(new CreateStartUpPageContainer({ containerTotalNum, textObject: [title], listObject: [list] }))
  const ok = created === 0 || (await bridge.rebuildPageContainer(new RebuildPageContainer({ containerTotalNum, textObject: [title], listObject: [list] })))
  log('list page ->', ok)
  bridge.onEvenHubEvent((ev) => {
    const env = ev.listEvent ? 'listEvent' : ev.sysEvent ? 'sysEvent' : ev.textEvent ? 'textEvent' : 'other'
    log('EVENT', env, { list: ev.listEvent, sys: ev.sysEvent, raw: ev.jsonData })
  })
  await wait(60000)
}

export async function runLab(name: string): Promise<void> {
  if (name === 'scenes') return labScenes(new URLSearchParams(location.search).get('ctl') ?? 'http://localhost:8788')
  document.body.innerHTML = '<pre id="lab" style="color:#7CFC9A;padding:16px;white-space:pre-wrap;font:12px ui-monospace,Menlo,monospace"></pre>'
  log(`start ${name}`)
  const bridge = await waitForEvenAppBridge()
  tapRawPushes()
  try {
    if (name === 'location') await labLocation(bridge)
    else if (name === 'imu') await labImu(bridge)
    else if (name === 'orientation') await labOrientation()
    else if (name === 'input') await labInput(bridge)
    else if (name === 'arrows') await labArrows(bridge)
    else if (name === 'images') await labImages(bridge)
    else if (name === 'imgfmt') await labImageFormats(bridge)
    else if (name === 'list') await labList(bridge)
    else log('unknown lab')
  } catch (e) {
    log('lab threw:', String(e))
  }
  log(`done ${name}`)
}
