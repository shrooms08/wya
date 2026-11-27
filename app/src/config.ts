// App configuration. Change these two values to point at another server or session.
// API_BASE must also be listed in app.json -> permissions -> network -> whitelist.
// On real glasses "localhost" is the phone, so use your computer's LAN address there.
export const API_BASE = 'http://localhost:8787'
export const SESSION_CODE = 'DEMO01'

export const POLL_INTERVAL_MS = 3000
export const FETCH_TIMEOUT_MS = 5000

/** Arrow resolution: 8 or 16 directions. Switchable at runtime from the panel. */
export const ARROW_STEPS: 8 | 16 = 16
/** "image": 3D arrow images (default). "text": the 8 text arrows, no image (fallback). */
export const ARROW_RENDER: 'image' | 'text' = 'image'
/** Arrow look: "code" (built from small glowing marks, default) or "solid" (flat-shaded fallback). */
export const ARROW_STYLE: 'code' | 'solid' = 'code'
/** Arrow animation: "off", "turn" (assemble on each new direction, default) or "pulse" (turn + a pulse every 3 s). */
export const ARROW_ANIM: 'off' | 'turn' | 'pulse' = 'turn'
