import { startApp } from './app'

// Never let a stray error take the app down.
window.addEventListener('unhandledrejection', (e) => {
  console.warn('Unhandled rejection:', e.reason)
  e.preventDefault()
})

// Dev-only investigation labs (src/lab), never in production builds:
// open the app with ?lab=<name>, e.g. http://localhost:5173/?lab=imu
const lab = import.meta.env.DEV ? new URLSearchParams(location.search).get('lab') : null
if (lab) void import('./lab/lab').then((m) => m.runLab(lab))
else void startApp()
