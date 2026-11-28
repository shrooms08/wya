# Wya app (Even G2)

The glasses app and its phone-side page. The glasses show an arrow and the distance to a
friend who shares their Telegram live location with the Wya server.

```bash
npm install
npm run dev        # Vite dev server on :5173, talking to the local server (http://localhost:8787)
npm run dev:live   # the same, talking to the live server (app/.env.live, bot @wya_g2_bot)
npm run simulate   # Even Hub simulator pointed at the dev server
npm test           # unit tests
npm run pack       # production build (live server) + manifest with the live origin only + out.ehpk (not committed)
```

- `app.json`: package `com.wya.glasses`, name "Wya". The network whitelist lists the local and the live server; `npm run pack` checks it and packs `build/app.json`, which whitelists the live server only.
- `.env.production` / `.env.live`: the live server URL (public, no secrets). The phone page shows "Server: local" or "Server: live", and each server keeps its own stored session.
- `npm run arrows`: regenerates the arrow images, previews in `../docs/`, and `public/icon.png`.
- Developer tools (simulated position, heading, walking, arrow settings) are in the "Developer" section of the phone page (labelled SIMULATED): open in development, collapsed in a production build. The page design is docs/design/phone-page.html; the terrain at the top is src/terrain.ts.
