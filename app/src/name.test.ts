import { describe, expect, it } from 'vitest'
import { displayName } from './name'

describe('displayName', () => {
  it.each([
    ['Ada', 'ADA'],
    ['Ada 🦊', 'ADA'],
    ['🎉Tunde🎉', 'TUNDE'],
    ['José', 'JOSE'],
    ["Mary-Jane O'Neil", "MARY-JANE O'"],
    ['Alexandria Ocasio', 'ALEXANDRIA O'],
    ['  bob   smith ', 'BOB SMITH'],
    ['R2-D2', 'R2-D2'],
    ['🦊🦊', 'FRIEND'],
    ['李小龙', 'FRIEND'],
    ['', 'FRIEND'],
    [null, 'FRIEND'],
  ])('%s -> %s', (input, expected) => {
    expect(displayName(input)).toBe(expected)
  })
  it('never exceeds 12 characters', () => {
    expect(displayName('Abcdefghijklmnopqrstuvwxyz').length).toBe(12)
  })
})
