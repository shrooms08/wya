/*
 * Generates the Wya direction arrows: a chunky 3D arrow lying flat on the ground,
 * seen from above and behind, rendered by a tiny software rasteriser at a low logical
 * resolution, quantised to the display's 16 grey levels and scaled up with nearest
 * neighbour for a pixel-art look.
 *
 * Run: npm run arrows   (plain Node >= 23 runs this TypeScript file directly)
 * Output:
 *   src/assets/arrows/arrow-00.png ... arrow-15.png  (index i points i * 22.5 deg clockwise
 *       from "straight ahead": 0 ahead, 4 right, 8 back toward the viewer, 12 left)
 *   src/assets/arrows/ring.png                        ("no direction yet")
 *   ../docs/arrows-preview.png                         (labelled contact sheet, green like the glasses)
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pngjs from 'pngjs'

const { PNG } = pngjs
const HERE = dirname(fileURLToPath(import.meta.url))
const OUT_DIR = join(HERE, '../src/assets/arrows')
const SHEET = join(HERE, '../../docs/arrows-preview.png')

// ---------- Image geometry ----------
const SCALE = 3
const W = 48 // logical pixels; final image is 144 x 120
const H = 40
const LEVELS = 16 // the display has 16 grey levels (4-bit)

// ---------- Camera and light ----------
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
const LIGHT = norm([-0.5, 1, -0.75]) // from above, left and toward the viewer: near sides mid, far/right sides dark
const TOP_INTENSITY = AMBIENT + (1 - AMBIENT) * LIGHT[1] // the brightest a face can be here

/** A flat polygon (convex) with its outward normal. */
interface Face {
  pts: V3[]
  normal: V3
}

// ---------- Models (x right, y up, z forward/away from viewer) ----------

/** Extrude a CCW (seen from above) outline into side walls; tops are given as convex parts. */
function extrude(outline: [number, number][], topParts: [number, number][][], thick: number): Face[] {
  const faces: Face[] = []
  for (const part of topParts) faces.push({ pts: part.map(([x, z]) => [x, thick, z] as V3), normal: [0, 1, 0] })
  for (let i = 0; i < outline.length; i++) {
    const [ax, az] = outline[i]
    const [bx, bz] = outline[(i + 1) % outline.length]
    // outward normal of a CCW outline edge in the (x, z) plane
    const n = norm([bz - az, 0, -(bx - ax)])
    faces.push({ pts: [[ax, 0, az], [bx, 0, bz], [bx, thick, bz], [ax, thick, az]], normal: n })
  }
  return faces
}

function arrowModel(): Face[] {
  const ws = 0.3 // shaft half-width
  const wh = 0.72 // head half-width
  const tail = -1.15
  const neck = 0.05
  const tip = 1.15
  const outline: [number, number][] = [
    [-ws, tail],
    [ws, tail],
    [ws, neck],
    [wh, neck],
    [0, tip],
    [-wh, neck],
    [-ws, neck],
  ]
  const shaft: [number, number][] = [
    [-ws, tail],
    [ws, tail],
    [ws, neck],
    [-ws, neck],
  ]
  const head: [number, number][] = [
    [-wh, neck],
    [wh, neck],
    [0, tip],
  ]
  return extrude(outline, [shaft, head], 0.42)
}

function ringModel(): Face[] {
  const faces: Face[] = []
  const rOut = 0.95
  const rIn = 0.6
  const t = 0.22
  const n = 32
  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * 2 * Math.PI
    const a1 = ((i + 1) / n) * 2 * Math.PI
    const p = (r: number, a: number, y: number): V3 => [r * Math.sin(a), y, r * Math.cos(a)]
    faces.push({ pts: [p(rIn, a0, t), p(rOut, a0, t), p(rOut, a1, t), p(rIn, a1, t)], normal: [0, 1, 0] })
    const mid = (a0 + a1) / 2
    faces.push({ pts: [p(rOut, a0, 0), p(rOut, a1, 0), p(rOut, a1, t), p(rOut, a0, t)], normal: [Math.sin(mid), 0, Math.cos(mid)] })
    faces.push({ pts: [p(rIn, a1, 0), p(rIn, a0, 0), p(rIn, a0, t), p(rIn, a1, t)], normal: [-Math.sin(mid), 0, -Math.cos(mid)] })
  }
  return faces
}

/** Rotate about the vertical axis, clockwise seen from above (90 deg turns "ahead" into "right"). */
function rotateY(faces: Face[], deg: number): Face[] {
  const a = (deg * Math.PI) / 180
  const c = Math.cos(a)
  const s = Math.sin(a)
  const r = (v: V3): V3 => [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c]
  return faces.map((f) => ({ pts: f.pts.map(r), normal: r(f.normal) }))
}

// ---------- Projection ----------

/** Camera space: x right, y up, z depth. */
function toCamera(p: V3): V3 {
  const d = sub(p, CAM)
  return [dot(d, RIGHT), dot(d, UP), dot(d, FWD)]
}

interface Projector {
  focal: number
  cy: number
}

function project(p: V3, pr: Projector): [number, number, number] {
  const [x, y, z] = toCamera(p)
  return [W / 2 + (pr.focal * x) / z, pr.cy - (pr.focal * y) / z, z]
}

/** Pick one focal length and vertical centre that fit every rotation (so sizes match across images). */
function fitProjector(models: Face[][]): Projector {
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
  const margin = 0.92
  const focal = Math.min((margin * W) / 2 / maxX, (margin * H) / (maxY - minY))
  const cy = H / 2 + (focal * (maxY + minY)) / 2
  return { focal, cy }
}

// ---------- Rasteriser ----------

function shade(normal: V3): number {
  const diffuse = Math.max(0, dot(normal, LIGHT))
  const i = (AMBIENT + (1 - AMBIENT) * diffuse) / TOP_INTENSITY // top face = 1.0
  return Math.max(1, Math.min(LEVELS - 1, Math.round(i * (LEVELS - 1))))
}

/** Render faces to a W x H array of grey levels 0..15 (0 = black background). */
function render(faces: Face[], pr: Projector): Uint8Array {
  const img = new Uint8Array(W * H)
  const depth = new Float32Array(W * H).fill(Infinity)
  for (const f of faces) {
    const center = f.pts.reduce<V3>((s, p) => [s[0] + p[0] / f.pts.length, s[1] + p[1] / f.pts.length, s[2] + p[2] / f.pts.length], [0, 0, 0])
    if (dot(f.normal, sub(CAM, center)) <= 0) continue // back face
    const level = shade(f.normal)
    const sp = f.pts.map((p) => project(p, pr))
    for (let k = 1; k + 1 < sp.length; k++) fillTriangle(sp[0], sp[k], sp[k + 1], level, img, depth)
  }
  return img
}

function fillTriangle(a: number[], b: number[], c: number[], level: number, img: Uint8Array, depth: Float32Array): void {
  const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
  if (Math.abs(area) < 1e-9) return
  const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0])))
  const x1 = Math.min(W - 1, Math.ceil(Math.max(a[0], b[0], c[0])))
  const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1])))
  const y1 = Math.min(H - 1, Math.ceil(Math.max(a[1], b[1], c[1])))
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5
      const py = y + 0.5
      const w0 = ((b[0] - px) * (c[1] - py) - (b[1] - py) * (c[0] - px)) / area
      const w1 = ((c[0] - px) * (a[1] - py) - (c[1] - py) * (a[0] - px)) / area
      const w2 = 1 - w0 - w1
      if (w0 < 0 || w1 < 0 || w2 < 0) continue
      const invZ = w0 / a[2] + w1 / b[2] + w2 / c[2] // perspective-correct depth
      const z = 1 / invZ
      const i = y * W + x
      if (z < depth[i]) {
        depth[i] = z
        img[i] = level
      }
    }
  }
}

// ---------- Output ----------

/** Nearest-neighbour upscale and encode as an 8-bit greyscale PNG holding 16 levels (0, 17, ..., 255). */
function toPng(levels: Uint8Array): Buffer {
  const png = new PNG({ width: W * SCALE, height: H * SCALE, colorType: 0, inputColorType: 0, bitDepth: 8 })
  const out = Buffer.alloc(W * SCALE * H * SCALE)
  for (let y = 0; y < H * SCALE; y++) {
    for (let x = 0; x < W * SCALE; x++) out[y * W * SCALE + x] = levels[Math.floor(y / SCALE) * W + Math.floor(x / SCALE)] * 17
  }
  png.data = out
  return PNG.sync.write(png, { colorType: 0, inputColorType: 0, bitDepth: 8 })
}

// Tiny 3x5 font for contact-sheet labels.
const FONT: Record<string, string> = {
  '0': '111101101101111', '1': '010110010010111', '2': '111001111100111', '3': '111001111001111',
  '4': '101101111001001', '5': '111100111001111', '6': '111100111101111', '7': '111001001001001',
  '8': '111101111101111', '9': '111101111001111', '#': '101111101111101', ' ': '000000000000000',
  R: '110101110101101', I: '111010010010111', N: '101111111111101', G: '111100101101111',
  D: '110101101101110', E: '111100110100111',
}

function contactSheet(arrows: Uint8Array[], ring: Uint8Array): Buffer {
  const cw = W * SCALE
  const chh = H * SCALE
  const pad = 8
  const label = 16
  const cols = 4
  const rows = 5
  const sw = cols * (cw + pad) + pad
  const sh = rows * (chh + label + pad) + pad
  const png = new PNG({ width: sw, height: sh })
  png.data.fill(0)
  for (let i = 3; i < png.data.length; i += 4) png.data[i] = 255
  const put = (x: number, y: number, r: number, g: number, b: number) => {
    if (x < 0 || y < 0 || x >= sw || y >= sh) return
    const o = (y * sw + x) * 4
    png.data[o] = r
    png.data[o + 1] = g
    png.data[o + 2] = b
  }
  const cell = (img: Uint8Array, cx: number, cy: number, text: string) => {
    for (let x = -1; x <= cw; x++) {
      put(cx + x, cy - 1, 40, 40, 40)
      put(cx + x, cy + chh, 40, 40, 40)
    }
    for (let y = -1; y <= chh; y++) {
      put(cx - 1, cy + y, 40, 40, 40)
      put(cx + cw, cy + y, 40, 40, 40)
    }
    for (let y = 0; y < chh; y++) {
      for (let x = 0; x < cw; x++) put(cx + x, cy + y, 0, img[Math.floor(y / SCALE) * W + Math.floor(x / SCALE)] * 17, 0)
    }
    let tx = cx
    for (const ch of text) {
      const g = FONT[ch] ?? FONT[' ']
      for (let gy = 0; gy < 5; gy++) for (let gx = 0; gx < 3; gx++) {
        if (g[gy * 3 + gx] === '1') for (let s = 0; s < 4; s++) put(tx + gx * 2 + (s & 1), cy + chh + 4 + gy * 2 + (s >> 1), 200, 200, 200)
      }
      tx += 8
    }
  }
  arrows.forEach((img, i) => {
    const deg = String(Math.round(i * 22.5 * 10) / 10).split('.')[0].padStart(3, '0')
    cell(img, pad + (i % cols) * (cw + pad), pad + Math.floor(i / cols) * (chh + label + pad), `${String(i).padStart(2, '0')}  ${deg} DEG`)
  })
  cell(ring, pad, pad + 4 * (chh + label + pad), 'RING')
  return PNG.sync.write(png)
}

// ---------- Main ----------

const arrowModels = Array.from({ length: 16 }, (_, i) => rotateY(arrowModel(), i * 22.5))
const ring = ringModel()
const projector = fitProjector([...arrowModels, ring])

mkdirSync(OUT_DIR, { recursive: true })
mkdirSync(dirname(SHEET), { recursive: true })
const rendered = arrowModels.map((m) => render(m, projector))
const ringImg = render(ring, projector)
const sizes: number[] = []
rendered.forEach((img, i) => {
  const buf = toPng(img)
  sizes.push(buf.length)
  writeFileSync(join(OUT_DIR, `arrow-${String(i).padStart(2, '0')}.png`), buf)
})
const ringBuf = toPng(ringImg)
writeFileSync(join(OUT_DIR, 'ring.png'), ringBuf)
writeFileSync(SHEET, contactSheet(rendered, ringImg))

// Sanity: every arrow must differ clearly from its neighbours.
let minDiff = Infinity
for (let i = 0; i < 16; i++) {
  const a = rendered[i]
  const b = rendered[(i + 1) % 16]
  let d = 0
  for (let k = 0; k < a.length; k++) if ((a[k] > 0) !== (b[k] > 0)) d++
  minDiff = Math.min(minDiff, d)
}
console.log(`arrows: 16 x ${W * SCALE}x${H * SCALE}, ${Math.min(...sizes)}-${Math.max(...sizes)} bytes; ring ${ringBuf.length} bytes`)
console.log(`min silhouette difference between neighbours: ${minDiff} of ${W * H} logical pixels`)
console.log(`wrote ${OUT_DIR} and ${SHEET}`)
