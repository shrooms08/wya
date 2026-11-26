// App configuration. Change these two values to point at another server or session.
// API_BASE must also be listed in app.json -> permissions -> network -> whitelist.
// On real glasses "localhost" is the phone, so use your computer's LAN address there.
export const API_BASE = 'http://localhost:8787'
export const SESSION_CODE = 'DEMO01'

export const POLL_INTERVAL_MS = 3000
export const FETCH_TIMEOUT_MS = 5000
