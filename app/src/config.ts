// App configuration.
//
// API_BASE comes from the Vite environment variable VITE_API_BASE:
//   npm run dev       -> http://localhost:8787 (default: the local server and its dev bot)
//   npm run dev:live  -> the live server (app/.env.live)
//   npm run build/pack -> the live server (app/.env.production)
// Every origin used here must also be listed in app.json -> permissions -> network ->
// whitelist; `npm run pack` checks that and packs a manifest with the live origin only
// (scripts/prepare-pack.ts).
// On real glasses "localhost" is the phone itself, so use your computer's LAN address there.
export const API_BASE: string = (import.meta.env.VITE_API_BASE || 'http://localhost:8787').replace(/\/+$/, '')

export const POLL_INTERVAL_MS = 3000
export const FETCH_TIMEOUT_MS = 5000

/** Arrow resolution: 8 or 16 directions. Switchable at runtime from the panel. */
export const ARROW_STEPS: 8 | 16 = 16
/** "image": 3D arrow images (default). "text": the 8 text arrows, no image (fallback). */
export const ARROW_RENDER: 'image' | 'text' = 'image'
/**
 * Arrow look: "contour" (2 px outline with nested contour lines, default), "code" (built from
 * small glowing marks) or "solid" (flat-shaded; the fallback if thin lines are too faint).
 */
export const ARROW_STYLE: 'contour' | 'code' | 'solid' = 'contour'
/** Arrow animation: "off", "turn" (assemble on each new direction, default) or "pulse" (turn + a pulse every 3 s). */
export const ARROW_ANIM: 'off' | 'turn' | 'pulse' = 'turn'
