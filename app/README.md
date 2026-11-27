# Wya app (Even G2)

The glasses app and its phone-side page. The glasses show an arrow and the distance to a
friend who shares their Telegram live location with the Wya server.

```bash
npm install
npm run dev        # Vite dev server on :5173 (API: VITE_API_BASE, default http://localhost:8787)
npm run simulate   # Even Hub simulator pointed at the dev server
npm test           # unit tests
npm run pack       # production build + whitelist check + out.ehpk (not committed)
```

- `app.json`: package `com.wya.glasses`, name "Wya". Keep `permissions.network.whitelist` in step with `VITE_API_BASE` (`npm run pack` checks).
- `.env.production`: the marked place for the production server URL.
- `npm run arrows`: regenerates the arrow images, previews in `../docs/`, and `public/icon.png`.
- Developer tools (simulated position, heading, walking, arrow settings) are in the collapsible "Simulator controls" section of the phone page; in a production build they sit behind "Developer".
