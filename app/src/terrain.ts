/*
 * Terrain: the canvas at the top of the phone page (ported from docs/design/phone-page.html).
 *
 * A seeded contour map seen in perspective, a compass ring, a "you" marker and the friend's
 * pin. What it shows depends on the state (see STATES). Distance and bearing place the
 * friend relative to the wearer; bearing is the compass bearing wearer -> friend (north up).
 *
 * Runtime: one shared loop capped at ~30 fps, draws only while the canvas is on screen,
 * pauses while the page is hidden, and draws one static frame under reduced motion.
 * Drawing only: no network, no storage.
 */

export type TerrainState = 'search' | 'paired' | 'live' | 'weak' | 'stale' | 'gone' | 'offline'

export interface TerrainProps {
  state: TerrainState
  /** Metres between wearer and friend (design default 240 when unknown). */
  distance: number
  /** Compass bearing wearer -> friend in degrees (design default 32 when unknown). */
  bearing: number
  /** Friend's name for the pin label ('' for none). */
  name: string
  seed: number
}

export const TERRAIN_DEFAULTS: TerrainProps = { state: 'search', distance: 240, bearing: 32, name: '', seed: 7 }

interface StateConfig {
  dim: number
  sweep?: boolean
  pin?: 'faint' | 'solid' | 'hollow'
  route?: number
  pulse?: boolean
  halo?: boolean
  ghost?: boolean
  frozen?: boolean
  grey?: boolean
}

/** What the terrain shows for each state. */
export const STATES: Record<TerrainState, StateConfig> = {
  search: { dim: 1, sweep: true },
  paired: { dim: 1, sweep: true, pin: 'faint' },
  live: { dim: 1, pin: 'solid', route: 1, pulse: true },
  weak: { dim: 1, pin: 'solid', route: 0.8, pulse: true, halo: true },
  stale: { dim: 0.85, pin: 'hollow', route: 0.2 },
  gone: { dim: 0.42, ghost: true },
  offline: { dim: 0.38, frozen: true, grey: true },
}

const TAU = Math.PI * 2
const PHI = (50 * Math.PI) / 180
const CP = Math.cos(PHI)
const SP = Math.sin(PHI)
const DIST = 4
const HS = 0.42
/** Wearer position on the map (design placement). */
const YOU: readonly [number, number] = [-0.1, -0.45]

function rng(seed: number): () => number {
  let a = seed
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v)

function rgba(hex: string, a: number): string {
  let h = hex.replace('#', '')
  if (h.length === 3) h = h.replace(/./g, '$&$&')
  const n = parseInt(h, 16)
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`
}

/** Metres -> world units (disc radius 1). Log scale so 20 m and 240 m both read. */
export function separation(m: number): number {
  return Math.max(0.06, 1.05 * Math.pow(clamp(Math.log(m / 10) / Math.log(100), 0, 1), 1.3))
}

/** Friend's map position for a distance and bearing, kept inside the disc. */
export function friendPoint(distance: number, bearingDeg: number): [number, number] {
  const b = (bearingDeg * Math.PI) / 180
  const s = separation(distance)
  let fx = YOU[0] + Math.sin(b) * s
  let fz = YOU[1] + Math.cos(b) * s
  const fr = Math.sqrt(fx * fx + fz * fz)
  if (fr > 0.86) {
    fx *= 0.86 / fr
    fz *= 0.86 / fr
  }
  return [fx, fz]
}

interface World {
  S: Float32Array
  LV: Uint8Array
  ANG: Float32Array
  RAD: Float32Array
  n: number
  L: number
  hAt: (x: number, z: number) => number
  P: Float32Array
  pn: number
}

const worlds = new Map<number, World>()

/** Seeded world: heightfield -> contour segments (marching squares) + particles. Built once per seed. */
function world(seed: number): World {
  const cached = worlds.get(seed)
  if (cached) return cached
  const r = rng(seed * 7919 + 13)
  const perm = new Uint8Array(512)
  const p: number[] = []
  for (let i = 0; i < 256; i++) p[i] = i
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(r() * (i + 1))
    const k = p[i]
    p[i] = p[j]
    p[j] = k
  }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255]
  const g = new Float32Array(256)
  for (let i = 0; i < 256; i++) g[i] = r()
  const vn = (x: number, y: number) => {
    let xi = Math.floor(x)
    let yi = Math.floor(y)
    const xf = x - xi
    const yf = y - yi
    xi &= 255
    yi &= 255
    const x1 = (xi + 1) & 255
    const y1 = (yi + 1) & 255
    const a = g[perm[xi + perm[yi]]]
    const b = g[perm[x1 + perm[yi]]]
    const c = g[perm[xi + perm[y1]]]
    const d = g[perm[x1 + perm[y1]]]
    const u = xf * xf * (3 - 2 * xf)
    const v = yf * yf * (3 - 2 * yf)
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v
  }
  const ox = r() * 100
  const oz = r() * 100
  const peaks: [number, number, number, number][] = []
  for (let i = 0; i < 3; i++) {
    const pr = Math.sqrt(r()) * 0.62
    const pa = r() * TAU
    peaks.push([Math.sin(pa) * pr, Math.cos(pa) * pr, 0.35 + r() * 0.55, 0.12 + r() * 0.16])
  }
  const h = (x: number, z: number) => {
    let s = 0
    let amp = 0.5
    let f = 1.7
    for (let o = 0; o < 4; o++) {
      s += amp * vn(x * f + ox, z * f + oz)
      amp *= 0.5
      f *= 2.03
    }
    for (const P of peaks) {
      const dx = x - P[0]
      const dz = z - P[1]
      s += P[2] * Math.exp(-(dx * dx + dz * dz) / (P[3] * P[3]))
    }
    return s
  }
  const N = 72
  const E = 1.05
  const st = (2 * E) / N
  const W1 = N + 1
  const grid = new Float32Array(W1 * W1)
  let mn = 1e9
  let mx = -1e9
  for (let j = 0; j <= N; j++) {
    for (let i = 0; i <= N; i++) {
      const v = h(-E + i * st, -E + j * st)
      grid[j * W1 + i] = v
      if (v < mn) mn = v
      if (v > mx) mx = v
    }
  }
  for (let i = 0; i < grid.length; i++) grid[i] = (grid[i] - mn) / (mx - mn)
  const hAt = (x: number, z: number) => {
    const fx = (x + E) / st
    const fz = (z + E) / st
    const i0 = clamp(Math.floor(fx), 0, N - 1)
    const j0 = clamp(Math.floor(fz), 0, N - 1)
    const u = fx - i0
    const w = fz - j0
    const a = grid[j0 * W1 + i0]
    const b = grid[j0 * W1 + i0 + 1]
    const c = grid[(j0 + 1) * W1 + i0]
    const d = grid[(j0 + 1) * W1 + i0 + 1]
    return (a * (1 - u) + b * u) * (1 - w) + (c * (1 - u) + d * u) * w
  }
  const L = 16
  const segs: number[] = []
  const pts: number[] = []
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const x0 = -E + i * st
      const z0 = -E + j * st
      const c0 = grid[j * W1 + i]
      const c1 = grid[j * W1 + i + 1]
      const c2 = grid[(j + 1) * W1 + i + 1]
      const c3 = grid[(j + 1) * W1 + i]
      const cmin = Math.min(c0, c1, c2, c3)
      const cmax = Math.max(c0, c1, c2, c3)
      for (let l = 0; l < L; l++) {
        const lv = (l + 0.5) / L
        if (lv < cmin || lv > cmax) continue
        let n = 0
        let t: number
        if ((c0 - lv) * (c1 - lv) < 0) {
          t = (lv - c0) / (c1 - c0)
          pts[n++] = x0 + t * st
          pts[n++] = z0
        }
        if ((c1 - lv) * (c2 - lv) < 0) {
          t = (lv - c1) / (c2 - c1)
          pts[n++] = x0 + st
          pts[n++] = z0 + t * st
        }
        if ((c2 - lv) * (c3 - lv) < 0) {
          t = (lv - c2) / (c3 - c2)
          pts[n++] = x0 + st - t * st
          pts[n++] = z0 + st
        }
        if ((c3 - lv) * (c0 - lv) < 0) {
          t = (lv - c3) / (c0 - c3)
          pts[n++] = x0
          pts[n++] = z0 + st - t * st
        }
        for (let m = 0; m + 3 < n; m += 4) {
          const ax = pts[m]
          const az = pts[m + 1]
          const bx = pts[m + 2]
          const bz = pts[m + 3]
          if (ax * ax + az * az < 1 && bx * bx + bz * bz < 1) segs.push(ax, az, bx, bz, l)
        }
      }
    }
  }
  const sn = segs.length / 5
  const S = new Float32Array(sn * 4)
  const LV = new Uint8Array(sn)
  const ANG = new Float32Array(sn)
  const RAD = new Float32Array(sn)
  for (let i = 0; i < sn; i++) {
    S[i * 4] = segs[i * 5]
    S[i * 4 + 1] = segs[i * 5 + 1]
    S[i * 4 + 2] = segs[i * 5 + 2]
    S[i * 4 + 3] = segs[i * 5 + 3]
    LV[i] = segs[i * 5 + 4]
    const mx2 = (S[i * 4] + S[i * 4 + 2]) / 2
    const mz2 = (S[i * 4 + 1] + S[i * 4 + 3]) / 2
    ANG[i] = Math.atan2(mx2, mz2)
    RAD[i] = Math.sqrt(mx2 * mx2 + mz2 * mz2)
  }
  const parts: number[] = []
  let tries = 0
  while (parts.length < 520 * 6 && tries < 20000) {
    tries++
    const rr = Math.sqrt(r())
    const aa = r() * TAU
    const px = Math.sin(aa) * rr * 0.99
    const pz = Math.cos(aa) * rr * 0.99
    const hh = hAt(px, pz)
    if (r() > 0.3 + 0.7 * hh) continue
    parts.push(px, hh * HS + (r() - 0.5) * 0.02, pz, r() * TAU, r() < 0.16 ? 1.6 : 1, Math.atan2(px, pz))
  }
  for (let i = 0; i < 46; i++) {
    const ra = r() * TAU
    const rd = Math.sqrt(r()) * 1.5
    parts.push(Math.sin(ra) * rd, 0.35 + r() * 1.1, Math.cos(ra) * rd, r() * TAU, 1, 99)
  }
  const w: World = { S, LV, ANG, RAD, n: sn, L, hAt, P: new Float32Array(parts), pn: parts.length / 6 }
  worlds.set(seed, w)
  return w
}

interface Colors {
  line: string
  grey: string
  accent: string
  bg: string
  mono: string
}

class Terrain {
  private readonly cv: HTMLCanvasElement
  private readonly ctx: CanvasRenderingContext2D
  private props: TerrainProps = TERRAIN_DEFAULTS
  private cfg: StateConfig = STATES.search
  private w: World = world(7)
  private c: Colors = { line: '#E9E9E4', grey: '#7A7A76', accent: '#5BFF8F', bg: '#070707', mono: 'monospace' }
  private fr: [number, number] = [0, 0]
  private buf = new Float32Array(0)
  private bin = new Uint8Array(0)
  private W = 390
  private H = 372
  private dpr = 1

  constructor(cv: HTMLCanvasElement) {
    this.cv = cv
    this.ctx = cv.getContext('2d') as CanvasRenderingContext2D
    this.set(TERRAIN_DEFAULTS)
    this.resize()
  }

  get state(): TerrainState {
    return this.props.state
  }

  set(props: TerrainProps): void {
    this.props = { ...props, name: props.name.toUpperCase() }
    this.cfg = STATES[props.state] ?? STATES.search
    const w = world(props.seed)
    if (w !== this.w || this.buf.length !== w.n * 4) {
      this.w = w
      this.buf = new Float32Array(w.n * 4)
      this.bin = new Uint8Array(w.n)
    }
    const cs = getComputedStyle(this.cv)
    const v = (n: string, f: string) => cs.getPropertyValue(n).trim() || f
    this.c = {
      line: v('--terrain-line', '#E9E9E4'),
      grey: v('--terrain-grey', '#7A7A76'),
      accent: v('--color-accent', '#5BFF8F'),
      bg: v('--color-bg', '#070707'),
      mono: v('--font-mono', 'monospace'),
    }
    this.fr = friendPoint(props.distance, props.bearing)
  }

  resize(): void {
    const b = this.cv.getBoundingClientRect()
    this.W = b.width || 390
    this.H = b.height || 372
    this.dpr = Math.min(2, window.devicePixelRatio || 1)
    this.cv.width = Math.round(this.W * this.dpr)
    this.cv.height = Math.round(this.H * this.dpr)
  }

  draw(time: number): void {
    const c = this.cfg
    const ctx = this.ctx
    const { W, H, w } = this
    const col = this.c
    const t = c.frozen ? 0 : time
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    ctx.clearRect(0, 0, W, H)
    ctx.setLineDash([])
    const yaw = -0.3 + 0.1 * Math.sin((t * TAU) / 90)
    const cy = Math.cos(yaw)
    const sy = Math.sin(yaw)
    const K = W * 0.36 * DIST
    const CX = W / 2
    const CY = H * 0.52
    const out = [0, 0, 0]
    const P = (x: number, y: number, z: number) => {
      const xr = x * cy - z * sy
      const zr = x * sy + z * cy
      const up = zr * CP + y * SP
      const dp = zr * SP - y * CP
      const s = K / (DIST + dp)
      out[0] = CX + xr * s
      out[1] = CY - up * s
      out[2] = dp
      return out
    }
    const ink = c.grey ? col.grey : col.line
    const sw = ((((t * TAU) / 14) % TAU) + TAU) % TAU
    const sweepBoost = (ang: number) => {
      let da = (sw - ang) % TAU
      if (da < 0) da += TAU
      return da < 1 ? 1 - da : 0
    }

    // Contours, bucketed by alpha so each bucket is one path.
    const { S, LV } = w
    const B = this.buf
    const bin = this.bin
    for (let i = 0; i < w.n; i++) {
      const yv = ((LV[i] + 0.5) / w.L) * HS
      P(S[i * 4], yv, S[i * 4 + 1])
      B[i * 4] = out[0]
      B[i * 4 + 1] = out[1]
      const dp = out[2]
      P(S[i * 4 + 2], yv, S[i * 4 + 3])
      B[i * 4 + 2] = out[0]
      B[i * 4 + 3] = out[1]
      let a = LV[i] % 4 === 3 ? 0.36 : 0.19
      a *= 1 - 0.6 * clamp((dp + 0.7) / 1.5, 0, 1)
      a *= Math.min(1, (1 - w.RAD[i]) / 0.14)
      if (c.sweep) a += 0.32 * sweepBoost(w.ANG[i])
      bin[i] = Math.min(15, Math.round(a * c.dim * 20))
    }
    ctx.lineWidth = 1
    ctx.strokeStyle = ink
    for (let b = 1; b < 16; b++) {
      ctx.globalAlpha = b / 20
      ctx.beginPath()
      for (let i = 0; i < w.n; i++) {
        if (bin[i] !== b) continue
        ctx.moveTo(B[i * 4], B[i * 4 + 1])
        ctx.lineTo(B[i * 4 + 2], B[i * 4 + 3])
      }
      ctx.stroke()
    }

    // Particles.
    const Pp = w.P
    ctx.fillStyle = ink
    for (let i = 0; i < w.pn; i++) {
      const k = i * 6
      P(Pp[k], Pp[k + 1], Pp[k + 2])
      if (out[0] < 0 || out[0] > W || out[1] < 0 || out[1] > H) continue
      let a = 0.16 + (c.frozen ? 0.1 : 0.2 * (0.5 + 0.5 * Math.sin(t * 0.7 + Pp[k + 3])))
      a *= 1 - 0.5 * clamp((out[2] + 0.7) / 1.5, 0, 1)
      if (Pp[k + 5] === 99) a *= 0.55
      else if (c.sweep) a += 0.4 * sweepBoost(Pp[k + 5])
      ctx.globalAlpha = a * c.dim
      const sz = Pp[k + 4]
      ctx.fillRect(out[0] - sz / 2, out[1] - sz / 2, sz, sz)
    }

    // Sweep arm.
    if (c.sweep) {
      P(0, 0, 0)
      const ax = out[0]
      const ay = out[1]
      P(Math.sin(sw) * 1.07, 0, Math.cos(sw) * 1.07)
      ctx.globalAlpha = 0.22
      ctx.strokeStyle = col.line
      ctx.beginPath()
      ctx.moveTo(ax, ay)
      ctx.lineTo(out[0], out[1])
      ctx.stroke()
    }

    // Compass ring.
    const RR = 1.07
    ctx.strokeStyle = ink
    ctx.lineWidth = 1
    ctx.globalAlpha = 0.34 * c.dim
    ctx.beginPath()
    for (let i = 0; i <= 120; i++) {
      const an = (i / 120) * TAU
      P(Math.sin(an) * RR, 0, Math.cos(an) * RR)
      if (i) ctx.lineTo(out[0], out[1])
      else ctx.moveTo(out[0], out[1])
    }
    ctx.stroke()
    ctx.beginPath()
    for (let i = 0; i < 72; i++) {
      const a2 = (i / 72) * TAU
      const len = i % 18 === 0 ? 0.07 : i % 2 === 0 ? 0.03 : 0.016
      P(Math.sin(a2) * RR, 0, Math.cos(a2) * RR)
      ctx.moveTo(out[0], out[1])
      P(Math.sin(a2) * (RR + len), 0, Math.cos(a2) * (RR + len))
      ctx.lineTo(out[0], out[1])
    }
    ctx.stroke()
    ctx.font = `10px ${col.mono}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillStyle = ink
    ;['N', 'E', 'S', 'W'].forEach((label, q) => {
      const an = (q * TAU) / 4
      P(Math.sin(an) * 1.2, 0, Math.cos(an) * 1.2)
      ctx.globalAlpha = (q === 0 ? 0.8 : 0.5) * Math.max(c.dim, 0.6)
      ctx.fillText(label, out[0], out[1])
    })

    // Markers.
    const you = YOU
    const fr = this.fr
    P(you[0], w.hAt(you[0], you[1]) * HS, you[1])
    const yx = out[0]
    const yy = out[1]
    P(fr[0], w.hAt(fr[0], fr[1]) * HS, fr[1])
    const fx = out[0]
    const fy = out[1]
    if (c.pin && c.route) {
      ctx.save()
      ctx.setLineDash([3, 4])
      if (c.pulse) ctx.lineDashOffset = -t * 6
      ctx.strokeStyle = col.line
      ctx.globalAlpha = 0.75 * c.route
      ctx.lineWidth = 1.25
      ctx.beginPath()
      for (let i = 0; i <= 32; i++) {
        const u = i / 32
        const x = you[0] + (fr[0] - you[0]) * u
        const z = you[1] + (fr[1] - you[1]) * u
        P(x, w.hAt(x, z) * HS + 0.004, z)
        if (i) ctx.lineTo(out[0], out[1])
        else ctx.moveTo(out[0], out[1])
      }
      ctx.stroke()
      ctx.restore()
    }
    if (c.halo) {
      ctx.save()
      ctx.translate(fx, fy)
      ctx.scale(1, CP)
      const gr = ctx.createRadialGradient(0, 0, 0, 0, 0, 62)
      gr.addColorStop(0, rgba(col.accent, 0.26))
      gr.addColorStop(0.6, rgba(col.accent, 0.09))
      gr.addColorStop(1, rgba(col.accent, 0))
      ctx.globalAlpha = 1
      ctx.fillStyle = gr
      ctx.beginPath()
      ctx.arc(0, 0, 62, 0, TAU)
      ctx.fill()
      ctx.restore()
    }
    if (c.ghost) {
      ctx.save()
      ctx.setLineDash([2, 3])
      ctx.strokeStyle = col.line
      ctx.globalAlpha = 0.45
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.ellipse(fx, fy, 11, 11 * CP, 0, 0, TAU)
      ctx.stroke()
      ctx.restore()
      ctx.globalAlpha = 0.35
      ctx.fillStyle = col.line
      ctx.fillRect(fx - 1, fy - 1, 2, 2)
    }
    if (c.pulse) {
      const ph = (t % 2.4) / 2.4
      const pr2 = 5 + 24 * ph
      ctx.globalAlpha = 0.6 * (1 - ph)
      ctx.strokeStyle = col.accent
      ctx.lineWidth = 1.25
      ctx.beginPath()
      ctx.ellipse(fx, fy, pr2, pr2 * CP, 0, 0, TAU)
      ctx.stroke()
    }
    // You: small white ring.
    const youInk = c.grey ? col.grey : col.line
    ctx.globalAlpha = 0.95
    ctx.strokeStyle = youInk
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.ellipse(yx, yy, 7, 7 * CP, 0, 0, TAU)
    ctx.stroke()
    ctx.fillStyle = youInk
    ctx.fillRect(yx - 1, yy - 1, 2, 2)
    ctx.globalAlpha = 0.55
    ctx.font = `9px ${col.mono}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'top'
    ctx.fillText('YOU', yx, yy + 9)
    // Friend pin.
    if (c.pin) {
      const solid = c.pin === 'solid'
      const pc = solid ? col.accent : col.line
      const pa = c.pin === 'faint' ? 0.4 : solid ? 1 : 0.75
      const hx = fx
      const hy = fy - 30
      ctx.globalAlpha = pa
      ctx.strokeStyle = pc
      ctx.lineWidth = 1.25
      ctx.beginPath()
      ctx.ellipse(fx, fy, 3, 3 * CP, 0, 0, TAU)
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(fx, fy)
      ctx.lineTo(hx, hy + 6)
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(hx, hy, 6, 0, TAU)
      if (solid) {
        ctx.fillStyle = pc
        ctx.fill()
      } else {
        ctx.globalAlpha = 1
        ctx.fillStyle = col.bg
        ctx.fill()
        ctx.globalAlpha = pa
        ctx.lineWidth = 1.5
        ctx.stroke()
      }
      const name = this.props.name
      if (name) {
        ctx.font = `500 10px ${col.mono}`
        const tw = ctx.measureText(name).width + 12
        let tx = hx + 11
        const ty = hy - 8
        if (tx + tw > W - 6) tx = hx - 11 - tw
        ctx.globalAlpha = 0.9
        ctx.fillStyle = col.bg
        ctx.fillRect(tx, ty, tw, 16)
        ctx.globalAlpha = pa * 0.55
        ctx.strokeStyle = pc
        ctx.lineWidth = 1
        ctx.strokeRect(tx + 0.5, ty + 0.5, tw - 1, 15)
        ctx.globalAlpha = pa
        ctx.fillStyle = pc
        ctx.textAlign = 'left'
        ctx.textBaseline = 'middle'
        ctx.fillText(name, tx + 6, ty + 8.5)
      }
    }
    ctx.globalAlpha = 1
  }
}

export interface TerrainHandle {
  /** Change what the terrain shows; redraws at once only if something changed. */
  update(props: TerrainProps): void
}

/** Mount the terrain on a canvas and start its loop. */
export function mountTerrain(cv: HTMLCanvasElement): TerrainHandle {
  const tr = new Terrain(cv)
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)')
  const t0 = performance.now()
  let last = 0
  let visible = true
  let current = ''
  const now = () => (reduce.matches ? 0 : (performance.now() - t0) / 1000)
  if ('IntersectionObserver' in window) {
    new IntersectionObserver((es) => es.forEach((e) => (visible = e.isIntersecting)), { rootMargin: '80px' }).observe(cv)
  }
  const tick = (ts: number) => {
    requestAnimationFrame(tick)
    if (document.hidden || reduce.matches || !visible || ts - last < 33) return
    last = ts
    tr.draw((ts - t0) / 1000)
  }
  const redraw = () => {
    tr.resize()
    tr.draw(now())
  }
  tr.draw(now())
  requestAnimationFrame(tick)
  window.addEventListener('resize', redraw)
  reduce.addEventListener?.('change', redraw)
  return {
    update(props) {
      const key = JSON.stringify(props)
      if (key === current) return
      current = key
      cv.dataset.state = props.state // for tests and screenshots
      tr.set(props)
      tr.draw(now())
    },
  }
}
