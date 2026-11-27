/*
 * Generates the Wya direction arrows from one 3D model (a chunky arrow lying flat on the
 * ground, seen from above and behind, 16 rotations in 22.5 deg steps):
 *
 *  "code" style (default): the arrow is built from small geometric marks (dot, dashes,
 *    plus, square) laid on a regular screen grid across its visible faces, with a crisp
 *    outline. Brightness = face shading x tip-to-tail gradient x small seeded variation.
 *    Animation frames per direction: A1, A2 (assemble), full, P1, P2, P3 (pulse).
 *  "solid" style (fallback): flat-shaded faces, rendered at 48x40 and scaled x3.
 *
 * Index i points i * 22.5 deg clockwise from "straight ahead": 0 ahead, 4 right,
 * 8 back toward the viewer, 12 left. All images are 144 x 120, black background,
 * 16 grey levels (0, 17, ..., 255). Output is deterministic.
 *
 * Run: npm run arrows   (plain Node >= 23 runs this TypeScript file directly)
 */
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pngjs from 'pngjs'

const { PNG } = pngjs
const HERE = dirname(fileURLToPath(import.meta.url))
const ASSETS = join(HERE, '../src/assets/arrows')
const DOCS = join(HERE, '../../docs')

const OUT_W = 144
const OUT_H = 120
const LEVELS = 16 // the display has 16 grey levels (4-bit)

// ---------- Camera and light (shared by both styles) ----------
const PITCH = (52 * Math.PI) / 180 // looking forward and down
const CAM_DIST = 4 // distance from the arrow's centre: mild perspective
const AMBIENT = 0.16

type V3 = [number, number, number]
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const norm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2])
  return [a[0] / l, a[1] / l, a[2] / l]
}

const CAM: V3 = [0, CAM_DIST * Math.sin(PITCH), -CAM_DIST * Math.cos(PITCH)]
const FWD: V3 = [0, -Math.sin(PITCH), Math.cos(PITCH)]
const UP: V3 = [0, Math.cos(PITCH), Math.sin(PITCH)]
const RIGHT: V3 = [1, 0, 0]
const LIGHT = norm([-0.5, 1, -0.75]) // from above, left and toward the viewer
const TOP_INTENSITY = AMBIENT + (1 - AMBIENT) * LIGHT[1]

/** A flat convex polygon: world points, model-space points (before rotation) and outward normal. */
interface Face {
  pts: V3[]
  local: V3[]
  normal: V3
  top: boolean
}

// ---------- Models (x right, y up, z forward / away from viewer) ----------

const TAIL = -1.15
const TIP = 1.15

function face(pts: V3[], normal: V3, top: boolean): Face {
  return { pts, local: pts.map((p) => [...p] as V3), normal, top }
}

function extrude(outline: [number, number][], topParts: [number, number][][], thick: number): Face[] {
  const faces: Face[] = []
  for (const part of topParts) faces.push(face(part.map(([x, z]) => [x, thick, z] as V3), [0, 1, 0], true))
  for (let i = 0; i < outline.length; i++) {
    const [ax, az] = outline[i]
    const [bx, bz] = outline[(i + 1) % outline.length]
    const n = norm([bz - az, 0, -(bx - ax)]) // outward normal of a CCW outline edge
    faces.push(face([[ax, 0, az], [bx, 0, bz], [bx, thick, bz], [ax, thick, az]], n, false))
  }
  return faces
}

function arrowModel(): Face[] {
  const ws = 0.3
  const wh = 0.72
  const neck = 0.05
  const outline: [number, number][] = [[-ws, TAIL], [ws, TAIL], [ws, neck], [wh, neck], [0, TIP], [-wh, neck], [-ws, neck]]
  const shaft: [number, number][] = [[-ws, TAIL], [ws, TAIL], [ws, neck], [-ws, neck]]
  const head: [number, number][] = [[-wh, neck], [wh, neck], [0, TIP]]
  return extrude(outline, [shaft, head], 0.42)
}

function ringModel(): Face[] {
  const faces: Face[] = []
  const rOut = 0.95
  const rIn = 0.6
  const t = 0.22
  const n = 32
  const p = (r: number, a: number, y: number): V3 => [r * Math.sin(a), y, r * Math.cos(a)]
  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * 2 * Math.PI
    const a1 = ((i + 1) / n) * 2 * Math.PI
    const mid = (a0 + a1) / 2
    faces.push(face([p(rIn, a0, t), p(rOut, a0, t), p(rOut, a1, t), p(rIn, a1, t)], [0, 1, 0], true))
    faces.push(face([p(rOut, a0, 0), p(rOut, a1, 0), p(rOut, a1, t), p(rOut, a0, t)], [Math.sin(mid), 0, Math.cos(mid)], false))
    faces.push(face([p(rIn, a1, 0), p(rIn, a0, 0), p(rIn, a0, t), p(rIn, a1, t)], [-Math.sin(mid), 0, -Math.cos(mid)], false))
  }
  return faces
}

/** Rotate about the vertical axis, clockwise seen from above (90 deg turns "ahead" into "right"). */
function rotateY(faces: Face[], deg: number): Face[] {
  const a = (deg * Math.PI) / 180
  const c = Math.cos(a)
  const s = Math.sin(a)
  const r = (v: V3): V3 => [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c]
  return faces.map((f) => ({ ...f, pts: f.pts.map(r), normal: r(f.normal) }))
}

// ---------- Projection ----------

function toCamera(p: V3): V3 {
  const d = sub(p, CAM)
  return [dot(d, RIGHT), dot(d, UP), dot(d, FWD)]
}

interface Projector {
  w: number
  h: number
  focal: number
  cy: number
}

/** One focal length and vertical centre that fit every model, so sizes match across images. */
function fitProjector(models: Face[][], w: number, h: number): Projector {
  let maxX = 0
  let minY = Infinity
  let maxY = -Infinity
  for (const m of models) {
    for (const f of m) {
      for (const p of f.pts) {
        const [x, y, z] = toCamera(p)
        maxX = Math.max(maxX, Math.abs(x / z))
        minY = Math.min(minY, y / z)
        maxY = Math.max(maxY, y / z)
      }
    }
  }
  const margin = 0.9
  const focal = Math.min((margin * w) / 2 / maxX, (margin * h) / (maxY - minY))
  return { w, h, focal, cy: h / 2 + (focal * (maxY + minY)) / 2 }
}

function project(p: V3, pr: Projector): [number, number, number] {
  const [x, y, z] = toCamera(p)
  return [pr.w / 2 + (pr.focal * x) / z, pr.cy - (pr.focal * y) / z, z]
}

function faceIntensity(normal: V3): number {
  const diffuse = Math.max(0, dot(normal, LIGHT))
  return Math.min(1, (AMBIENT + (1 - AMBIENT) * diffuse) / TOP_INTENSITY) // top face = 1.0
}

// ---------- Rasteriser (per-pixel face buffers) ----------

interface Buffers {
  w: number
  h: number
  /** 0 = empty, 1 = top face, 2 = side face */
  kind: Uint8Array
  /** face intensity 0..1 */
  light: Float32Array
  /** position along the arrow, 0 = tail, 1 = tip */
  along: Float32Array
}

function rasterise(faces: Face[], pr: Projector): Buffers {
  const { w, h } = pr
  const b: Buffers = { w, h, kind: new Uint8Array(w * h), light: new Float32Array(w * h), along: new Float32Array(w * h) }
  const depth = new Float32Array(w * h).fill(Infinity)
  for (const f of faces) {
    const n = f.pts.length
    const center = f.pts.reduce<V3>((s, p) => [s[0] + p[0] / n, s[1] + p[1] / n, s[2] + p[2] / n], [0, 0, 0])
    if (dot(f.normal, sub(CAM, center)) <= 0) continue // back face
    const sp = f.pts.map((p) => project(p, pr))
    const t = f.local.map((p) => Math.min(1, Math.max(0, (p[2] - TAIL) / (TIP - TAIL))))
    const light = faceIntensity(f.normal)
    for (let k = 1; k + 1 < n; k++) {
      fillTriangle(b, depth, [sp[0], sp[k], sp[k + 1]], [t[0], t[k], t[k + 1]], f.top ? 1 : 2, light)
    }
  }
  return b
}

function fillTriangle(b: Buffers, depth: Float32Array, v: number[][], t: number[], kind: number, light: number): void {
  const [a, bb, c] = v
  const area = (bb[0] - a[0]) * (c[1] - a[1]) - (bb[1] - a[1]) * (c[0] - a[0])
  if (Math.abs(area) < 1e-9) return
  const x0 = Math.max(0, Math.floor(Math.min(a[0], bb[0], c[0])))
  const x1 = Math.min(b.w - 1, Math.ceil(Math.max(a[0], bb[0], c[0])))
  const y0 = Math.max(0, Math.floor(Math.min(a[1], bb[1], c[1])))
  const y1 = Math.min(b.h - 1, Math.ceil(Math.max(a[1], bb[1], c[1])))
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5
      const py = y + 0.5
      const w0 = ((bb[0] - px) * (c[1] - py) - (bb[1] - py) * (c[0] - px)) / area
      const w1 = ((c[0] - px) * (a[1] - py) - (c[1] - py) * (a[0] - px)) / area
      const w2 = 1 - w0 - w1
      if (w0 < 0 || w1 < 0 || w2 < 0) continue
      const z = 1 / (w0 / a[2] + w1 / bb[2] + w2 / c[2]) // perspective-correct
      const i = y * b.w + x
      if (z >= depth[i]) continue
      depth[i] = z
      b.kind[i] = kind
      b.light[i] = light
      b.along[i] = z * ((w0 * t[0]) / a[2] + (w1 * t[1]) / bb[2] + (w2 * t[2]) / c[2])
    }
  }
}

// ---------- Style "solid" (Phase 3B look, kept as fallback) ----------

function renderSolid(faces: Face[], pr: Projector, scale: number): Uint8Array {
  const b = rasterise(faces, pr)
  const out = new Uint8Array(OUT_W * OUT_H)
  for (let y = 0; y < OUT_H; y++) {
    for (let x = 0; x < OUT_W; x++) {
      const i = Math.floor(y / scale) * b.w + Math.floor(x / scale)
      out[y * OUT_W + x] = b.kind[i] ? Math.max(1, Math.round(b.light[i] * (LEVELS - 1))) : 0
    }
  }
  return out
}

// ---------- Style "code" ----------

/** Grid pitch in pixels; marks fit in a 3 x 3 box, leaving at least a 2 px gap. */
const GRID = 5
const MARK_MAX = 12 // brightest regular mark; the outline (15) stays on top
const OUTLINE = 15 // outer pixel of the 2 px silhouette
const OUTLINE_INNER = 13 // inner pixel of the silhouette
const TOP_EDGE = 12

type Mark = 'dot' | 'hdash' | 'vdash' | 'plus' | 'square'
const MARK_PIXELS: Record<Mark, [number, number][]> = {
  dot: [[0, 0], [1, 0], [0, 1], [1, 1]],
  hdash: [[-1, 0], [0, 0], [1, 0]],
  vdash: [[0, -1], [0, 0], [0, 1]],
  plus: [[0, -1], [-1, 0], [0, 0], [1, 0], [0, 1]],
  square: [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]],
}
const TOP_MARKS: Mark[] = ['plus', 'square', 'dot', 'plus', 'vdash']
const SIDE_MARKS: Mark[] = ['hdash', 'hdash', 'dot'] // horizontal dashes read as the wall's thickness

/** Small deterministic PRNG (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface CellMark {
  cx: number
  cy: number
  mark: Mark
  value: number // 0..1 brightness before quantisation
  along: number
  reveal: number // 0..1: marks below the frame's threshold are shown while assembling
}

/** The marks of one direction. One seed per direction, so all its frames share mark positions. */
function layoutMarks(b: Buffers, seed: number, gradient: boolean): CellMark[] {
  const marks: CellMark[] = []
  for (let cy = 2; cy < b.h; cy += GRID) {
    for (let cx = 2; cx < b.w; cx += GRID) {
      const i = cy * b.w + cx
      if (!b.kind[i]) continue
      const r = rng(seed * 100003 + cx * 7919 + cy * 104729)
      const shapes = b.kind[i] === 1 ? TOP_MARKS : SIDE_MARKS
      const mark = shapes[Math.floor(r() * shapes.length)]
      const grad = gradient ? 0.55 + 0.45 * b.along[i] : 0.85 // tip brightest, fading toward the tail
      const jitter = 0.85 + 0.15 * r()
      marks.push({ cx, cy, mark, value: b.light[i] * grad * jitter, along: b.along[i], reveal: r() })
    }
  }
  return marks
}

/**
 * Silhouette (2 px: outer = covered next to empty, inner = next to the outer ring) and
 * top-face edge pixels (top next to side).
 */
function edges(b: Buffers): { outline: Uint8Array; inner: Uint8Array; topEdge: Uint8Array } {
  const outline = new Uint8Array(b.w * b.h)
  const inner = new Uint8Array(b.w * b.h)
  const topEdge = new Uint8Array(b.w * b.h)
  for (let y = 0; y < b.h; y++) {
    for (let x = 0; x < b.w; x++) {
      const i = y * b.w + x
      const k = b.kind[i]
      if (!k) continue
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx
        const ny = y + dy
        const nk = nx < 0 || ny < 0 || nx >= b.w || ny >= b.h ? 0 : b.kind[ny * b.w + nx]
        if (nk === 0) outline[i] = 1
        else if (k === 1 && nk === 2) topEdge[i] = 1
      }
    }
  }
  for (let y = 1; y < b.h - 1; y++) {
    for (let x = 1; x < b.w - 1; x++) {
      const i = y * b.w + x
      if (b.kind[i] && !outline[i] && (outline[i - 1] || outline[i + 1] || outline[i - b.w] || outline[i + b.w])) inner[i] = 1
    }
  }
  return { outline, inner, topEdge }
}

type CodeFrame = 'a1' | 'a2' | 'full' | 'p1' | 'p2' | 'p3'

function renderCode(b: Buffers, marks: CellMark[], e: ReturnType<typeof edges>, frame: CodeFrame): Uint8Array {
  const out = new Uint8Array(b.w * b.h)
  const reveal = frame === 'a1' ? 0.3 : frame === 'a2' ? 0.65 : 1
  const outlineLevel = frame === 'a1' ? 5 : frame === 'a2' ? 10 : OUTLINE
  const innerLevel = frame === 'a1' ? 3 : frame === 'a2' ? 8 : OUTLINE_INNER
  const topEdgeLevel = frame === 'a1' ? 4 : frame === 'a2' ? 8 : TOP_EDGE
  const band = frame === 'p1' ? [0, 1 / 3] : frame === 'p2' ? [1 / 3, 2 / 3] : frame === 'p3' ? [2 / 3, 1.01] : null

  for (const m of marks) {
    if (m.reveal >= reveal) continue
    let level = Math.max(2, Math.round(m.value * MARK_MAX))
    if (band) level = m.along >= band[0] && m.along < band[1] ? LEVELS - 1 : Math.max(2, Math.round(level * 0.7))
    for (const [dx, dy] of MARK_PIXELS[m.mark]) {
      const x = m.cx + dx
      const y = m.cy + dy
      if (x < 0 || y < 0 || x >= b.w || y >= b.h) continue
      const i = y * b.w + x
      if (b.kind[i]) out[i] = Math.max(out[i], level) // marks never spill outside the arrow
    }
  }
  for (let i = 0; i < out.length; i++) {
    if (e.outline[i]) out[i] = outlineLevel
    else if (e.inner[i]) out[i] = innerLevel
    else if (e.topEdge[i]) out[i] = Math.max(out[i], topEdgeLevel)
  }
  return out
}

// ---------- PNG output ----------

/** Encode a 16-level image (values 0..15) as an 8-bit greyscale PNG (0, 17, ..., 255). */
function toPng(levels: Uint8Array): Buffer {
  const png = new PNG({ width: OUT_W, height: OUT_H, colorType: 0, inputColorType: 0, bitDepth: 8 })
  png.data = Buffer.from(levels.map((v) => v * 17))
  return PNG.sync.write(png, { colorType: 0, inputColorType: 0, bitDepth: 8, deflateLevel: 9 })
}

// ---------- Contact sheets (green like the glasses) ----------

const FONT: Record<string, string> = {
  '0': '111101101101111', '1': '010110010010111', '2': '111001111100111', '3': '111001111001111',
  '4': '101101111001001', '5': '111100111001111', '6': '111100111101111', '7': '111001001001001',
  '8': '111101111101111', '9': '111101111001111', ' ': '000000000000000',
  A: '010101111101101', D: '110101101101110', E: '111100110100111', F: '111100110100100',
  G: '111100101101111', I: '111010010010111', L: '100100100100111', N: '101111111111101',
  P: '111101111100100', R: '110101110101101', U: '101101101101111',
}

function sheet(cells: { img: Uint8Array; label: string }[], cols: number, file: string): void {
  const pad = 8
  const labelH = 16
  const rows = Math.ceil(cells.length / cols)
  const sw = cols * (OUT_W + pad) + pad
  const sh = rows * (OUT_H + labelH + pad) + pad
  const png = new PNG({ width: sw, height: sh })
  for (let i = 0; i < png.data.length; i += 4) png.data.set([0, 0, 0, 255], i)
  const put = (x: number, y: number, r: number, g: number, bl: number) => {
    if (x >= 0 && y >= 0 && x < sw && y < sh) png.data.set([r, g, bl], (y * sw + x) * 4)
  }
  cells.forEach(({ img, label }, n) => {
    const cx = pad + (n % cols) * (OUT_W + pad)
    const cy = pad + Math.floor(n / cols) * (OUT_H + labelH + pad)
    for (let x = -1; x <= OUT_W; x++) {
      put(cx + x, cy - 1, 45, 45, 45)
      put(cx + x, cy + OUT_H, 45, 45, 45)
    }
    for (let y = -1; y <= OUT_H; y++) {
      put(cx - 1, cy + y, 45, 45, 45)
      put(cx + OUT_W, cy + y, 45, 45, 45)
    }
    for (let y = 0; y < OUT_H; y++) for (let x = 0; x < OUT_W; x++) put(cx + x, cy + y, 0, img[y * OUT_W + x] * 17, 0)
    let tx = cx
    for (const ch of label) {
      const g = FONT[ch] ?? FONT[' ']
      for (let gy = 0; gy < 5; gy++) {
        for (let gx = 0; gx < 3; gx++) {
          if (g[gy * 3 + gx] !== '1') continue
          for (let s = 0; s < 4; s++) put(tx + gx * 2 + (s & 1), cy + OUT_H + 4 + gy * 2 + (s >> 1), 200, 200, 200)
        }
      }
      tx += 8
    }
  })
  writeFileSync(file, PNG.sync.write(png))
}

// ---------- Main ----------

const arrowModels = Array.from({ length: 16 }, (_, i) => rotateY(arrowModel(), i * 22.5))
const ring = ringModel()
const two = (n: number) => String(n).padStart(2, '0')
const degLabel = (i: number) => `${two(i)}  ${String(Math.floor(i * 22.5)).padStart(3, '0')} DEG`

rmSync(ASSETS, { recursive: true, force: true })
mkdirSync(join(ASSETS, 'solid'), { recursive: true })
mkdirSync(join(ASSETS, 'code'), { recursive: true })
mkdirSync(DOCS, { recursive: true })

// Solid: 48 x 40 logical pixels, scaled x3.
const solidPr = fitProjector([...arrowModels, ring], 48, 40)
const solid = arrowModels.map((m) => renderSolid(m, solidPr, 3))
const solidRing = renderSolid(ring, solidPr, 3)
solid.forEach((img, i) => writeFileSync(join(ASSETS, 'solid', `arrow-${two(i)}.png`), toPng(img)))
writeFileSync(join(ASSETS, 'solid', 'ring.png'), toPng(solidRing))

// Code: full resolution 144 x 120.
const codePr = fitProjector([...arrowModels, ring], OUT_W, OUT_H)
const FRAMES: CodeFrame[] = ['a1', 'a2', 'full', 'p1', 'p2', 'p3']
const code = arrowModels.map((m, i) => {
  const b = rasterise(m, codePr)
  const marks = layoutMarks(b, i + 1, true)
  const e = edges(b)
  const frames = {} as Record<CodeFrame, Uint8Array>
  for (const f of FRAMES) {
    frames[f] = renderCode(b, marks, e, f)
    writeFileSync(join(ASSETS, 'code', `arrow-${two(i)}-${f}.png`), toPng(frames[f]))
  }
  return frames
})
const ringBuf = rasterise(ring, codePr)
const codeRing = renderCode(ringBuf, layoutMarks(ringBuf, 99, false), edges(ringBuf), 'full')
writeFileSync(join(ASSETS, 'code', 'ring.png'), toPng(codeRing))

// Previews.
sheet([...code.map((f, i) => ({ img: f.full, label: degLabel(i) })), { img: codeRing, label: 'RING' }], 4, join(DOCS, 'arrows-preview.png'))
sheet([...solid.map((img, i) => ({ img, label: degLabel(i) })), { img: solidRing, label: 'RING' }], 4, join(DOCS, 'arrows-solid-preview.png'))
sheet(
  [0, 2, 8, 12].flatMap((d) => FRAMES.map((f) => ({ img: code[d][f], label: `${two(d)} ${f.toUpperCase()}` }))),
  6,
  join(DOCS, 'arrows-anim-preview.png'),
)

// App icon: 24 x 24 greyscale arrow (Even Hub expects a monochrome public/icon.png).
{
  const N = 24
  const icon = new Uint8Array(N * N)
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const cx = x + 0.5 - N / 2
      const head = y >= 2 && y < 13 && Math.abs(cx) <= (y - 2) * 0.95 + 0.5 // triangle, tip at the top
      const shaft = y >= 13 && y < 22 && Math.abs(cx) <= 3
      icon[y * N + x] = head || shaft ? 15 : 0
    }
  }
  const png = new PNG({ width: N, height: N, colorType: 0, inputColorType: 0, bitDepth: 8 })
  png.data = Buffer.from(icon.map((v) => v * 17))
  mkdirSync(join(HERE, '../public'), { recursive: true })
  writeFileSync(join(HERE, '../public/icon.png'), PNG.sync.write(png, { colorType: 0, inputColorType: 0, bitDepth: 8 }))
}

// Report sizes.
for (const style of ['code', 'solid']) {
  const sizes = readdirSync(join(ASSETS, style)).map((f) => statSync(join(ASSETS, style, f)).size)
  const total = sizes.reduce((s, x) => s + x, 0)
  console.log(`${style}: ${sizes.length} images ${OUT_W}x${OUT_H}, ${Math.min(...sizes)}-${Math.max(...sizes)} bytes each, ${total} bytes total`)
}
console.log(`wrote ${ASSETS} and previews in ${DOCS}`)
