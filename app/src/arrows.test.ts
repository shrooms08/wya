import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { imageKey, keyOfPath, PICTURES, pictureUrl } from './arrows'

const ASSETS = new URL('./assets/arrows/', import.meta.url)
const FRAMES = ['a1', 'a2', 'full', 'p1', 'p2', 'p3']

describe('arrow image files', () => {
  it('every style has 16 directions and a ring; contour and code have all animation frames', () => {
    for (const style of ['contour', 'code']) {
      for (let d = 0; d < 16; d++) {
        for (const f of FRAMES) expect(existsSync(new URL(`${style}/arrow-${String(d).padStart(2, '0')}-${f}.png`, ASSETS))).toBe(true)
      }
      expect(existsSync(new URL(`${style}/ring.png`, ASSETS))).toBe(true)
    }
    for (let d = 0; d < 16; d++) expect(existsSync(new URL(`solid/arrow-${String(d).padStart(2, '0')}.png`, ASSETS))).toBe(true)
    for (const p of PICTURES) expect(existsSync(new URL(`pic/${p}.png`, ASSETS))).toBe(true)
  })

  it('file paths map to lookup keys; pictures ignore the style', () => {
    expect(keyOfPath('./assets/arrows/contour/arrow-03-p2.png')).toBe('contour/03/p2')
    expect(keyOfPath('./assets/arrows/contour/ring.png')).toBe('contour/ring/full')
    expect(keyOfPath('./assets/arrows/solid/arrow-15.png')).toBe('solid/15/full')
    expect(keyOfPath('./assets/arrows/pic/hill-pin.png')).toBe('pic/hill-pin/full')
    expect(imageKey('solid', 'ghost', 'p1')).toBe('pic/ghost/full')
    expect(keyOfPath('./assets/arrows/other/x.png')).toBeNull()
  })

  it('the phone preview can show the ring and every picture', () => {
    expect(pictureUrl('contour', 'ring')).toBeTruthy()
    for (const p of PICTURES) expect(pictureUrl('solid', p)).toBeTruthy()
    expect(pictureUrl('contour', 'nope')).toBeNull()
  })
})
