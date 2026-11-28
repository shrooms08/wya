import { ARROW_STYLES, type ArrowStyle } from './arrows'
import { ARROW_ANIM, ARROW_RENDER, ARROW_STEPS, ARROW_STYLE } from './config'
import type { ArrowSteps } from './direction'
import type { AnimMode } from './display'

/** Runtime arrow settings (defaults from config.ts), switchable from the panel and remembered. */
export type ArrowRender = 'image' | 'text'

export interface Settings {
  arrowSteps: ArrowSteps
  arrowRender: ArrowRender
  arrowStyle: ArrowStyle
  arrowAnim: AnimMode
}

const KEY = 'wya.settings'
const listeners = new Set<() => void>()

function load(): Settings {
  const s: Settings = { arrowSteps: ARROW_STEPS, arrowRender: ARROW_RENDER, arrowStyle: ARROW_STYLE, arrowAnim: ARROW_ANIM }
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Settings> | null
    if (saved?.arrowSteps === 8 || saved?.arrowSteps === 16) s.arrowSteps = saved.arrowSteps
    if (saved?.arrowRender === 'image' || saved?.arrowRender === 'text') s.arrowRender = saved.arrowRender
    if (saved?.arrowStyle && ARROW_STYLES.includes(saved.arrowStyle)) s.arrowStyle = saved.arrowStyle
    if (saved?.arrowAnim === 'off' || saved?.arrowAnim === 'turn' || saved?.arrowAnim === 'pulse') s.arrowAnim = saved.arrowAnim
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
