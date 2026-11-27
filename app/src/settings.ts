import { ARROW_RENDER, ARROW_STEPS } from './config'
import type { ArrowSteps } from './direction'

/** Runtime arrow settings (defaults from config.ts), switchable from the panel and remembered. */
export type ArrowRender = 'image' | 'text'

export interface Settings {
  arrowSteps: ArrowSteps
  arrowRender: ArrowRender
}

const KEY = 'wya.settings'
const listeners = new Set<() => void>()

function load(): Settings {
  const s: Settings = { arrowSteps: ARROW_STEPS, arrowRender: ARROW_RENDER }
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Settings> | null
    if (saved?.arrowSteps === 8 || saved?.arrowSteps === 16) s.arrowSteps = saved.arrowSteps
    if (saved?.arrowRender === 'image' || saved?.arrowRender === 'text') s.arrowRender = saved.arrowRender
  } catch {
    // storage unavailable: defaults
  }
  return s
}

let current = load()

export function getSettings(): Readonly<Settings> {
  return current
}

export function updateSettings(patch: Partial<Settings>): void {
  current = { ...current, ...patch }
  try {
    localStorage.setItem(KEY, JSON.stringify(current))
  } catch {
    // ignore
  }
  for (const l of listeners) l()
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
