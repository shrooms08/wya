# Wya

**Where you at? Follow the arrow.**

Wya is an app for Even Realities G2 glasses that shows an arrow and the distance to a friend who shares their Telegram live location with you, and lets you answer them with one press.

Demo video: TBA

Download: [Wya 0.1.2 (hackathon build)](https://github.com/shrooms08/wya/releases/tag/v0.1.2) · Live server: `https://wya-production-1804698f.up.railway.app` · Telegram bot: [@wya_g2_bot](https://t.me/wya_g2_bot)

Built for the Heads Up: Even Realities Hackathon (DoraHacks), Track 01 Messaging & News, with a Telegram integration at its core.

## Screens

Glasses: captured from the Even Hub simulator against a test server (fictional friend "Tunde").
Phone: the phone page in a headless browser against a mock server (fictional friend "Ada"); every state is in [docs/screens](docs/screens).

| | | |
|---|---|---|
| ![Arrow, name, distance and last update](docs/screens/arrow.png) | ![Reply menu](docs/screens/reply-menu.png) | ![A message from the friend](docs/screens/friend-message.png) |
| Arrow to the friend | Reply menu (one press) | The friend's text message |
| ![Ring and "Start walking"](docs/screens/start-walking.png) | ![Friend is close](docs/screens/is-close.png) | ![Friend stopped sharing](docs/screens/stopped-sharing.png) |
| No direction yet: "Start walking" | Under 30 m: "is close" | Friend stopped sharing |

| | |
|---|---|
| ![Phone page: link ready to send](docs/screens/phone-link.png) | ![Phone page: following a friend, 240 m](docs/screens/phone-live.png) |
| Phone: your link, ready to send | Phone: following a friend, with what the glasses show |

## The problem

"Where are you?" is one of the most common messages people send.
Answering it usually means two people on their phones, describing landmarks to each other.
Wya replaces that with an arrow on your glasses and a one-press reply, while your hands and eyes stay free.

## Who it is for

- Anyone meeting a friend in a crowded or unfamiliar place: a festival, a station, a market, a campus, an airport pickup.
- The wearer has G2 glasses and the Even Realities app.
- The friend needs only Telegram. No app to install, no account to create.

## How it works

**The wearer (glasses)**

1. Open Wya, enter your name and tap **Create my link**.
2. Send the link to one friend (Copy link, or Share where the phone offers it).
3. When the friend shares their live location, the glasses show an arrow, their name, the distance and how fresh the position is.
4. Walk. The arrow follows your direction of travel and turns as you go.
5. Press to reply ("On my way", "Where exactly?", "I can see you"), or long-press to send the best reply at once.

**The friend (Telegram only)**

1. Open the link: it starts a chat with [@wya_g2_bot](https://t.me/wya_g2_bot).
   The bot says who is looking for them ("**Tunde** is trying to find you.") and how to share.
2. Tap the paperclip, **Location**, **Share My Live Location**, and pick how long.
   The bot confirms: "You are sharing with **Tunde**. Their glasses are pointing to you now."
3. Optionally send a short text ("By the fountain, red jacket"); it appears on the wearer's glasses.
4. Stop sharing at any time in Telegram, or send /stop to disconnect. /help explains how Wya works.

## Read and write

One press or one short gesture does the common thing. The wearer never types.

| Screen | Press | Long press | Swipe up / down | Double press |
|---|---|---|---|---|
| Live, weak signal, stale up to 5 min, close | Open the reply menu | Send the top reply at once | Down: show the friend's last message again (if under 10 min old) | Exit the app |
| Reply menu | Send the selected reply | Send the selected reply | Move the selection | Close the menu (does not exit) |
| Friend's message (shown 10 s) | Open the reply menu | Send the top reply | | Close the message |
| Waiting for location, stopped, stale over 5 min ("Press to ask where they are") | Ask "Where are you?" | Ask "Where are you?" | Down: last message again | Exit the app |
| Sent / Not sent / Wait a moment (2 s) | | | | Close it |
| No link yet, friend left, no connection, waiting for friend | | | | Exit the app |

**Smart default.** The menu order and the long-press reply follow the distance:

- 30 m or more: "On my way" first, then "Where exactly?" and "I can see you".
- Under 30 m: "I can see you" first, then "Where exactly?" and "On my way".

**Other rules:**

- The menu closes by itself after 8 seconds without input.
- Replies are fixed presets, never free text. The friend receives them as "*Name*: On my way". "Where are you?" also tells them how to share their live location.
- The friend can answer in plain text. Messages up to 80 characters appear on the glasses for 10 seconds and can be shown again for 10 minutes.

## What the glasses show

The display is 576 × 288, monochrome green. The arrow is a 144 × 120 image on the left, with three text lines to its right.
Four screens without an arrow show a small still picture in the same place (sent once when the screen appears): a contour hill with a "you" ring (no link yet, waiting for a friend), the same hill with a hollow pin (paired, waiting for location), two markers with ripple rings (close), and the hill with a dashed ghost ring (stopped sharing).

| Screen | When it appears |
|---|---|
| WYA / Open Wya on your phone | No link created yet on this phone |
| WYA / Send your link | Link created, no friend has opened it |
| *NAME* / Paired. Waiting for location / Press to ask where they are | Friend opened the link but isn't sharing a live location |
| Arrow + *NAME* / distance / updated just now, *N* s ago, *N* min ago | Live location, good signal, the wearer is moving |
| Arrow + *NAME* / about *distance* / weak signal | Live location with accuracy worse than 50 m |
| Ring + *NAME* / distance / Start walking | Live location, but no direction yet (standing still, or before the first steps) |
| *NAME* is close / Look around · *distance* | Under 30 m |
| Arrow + *NAME* / distance / last seen *N* min ago | No update for over 2 minutes; after 5 minutes it adds "Press to ask where they are" |
| *NAME* stopped sharing / Press to ask where they are | The friend stopped sharing |
| *NAME* left / Send your link again | The friend sent /stop |
| REPLY TO *NAME* + three replies | After a press |
| Sent: *reply* / Not sent. Try again / Wait a moment | For 2 seconds after a reply |
| *NAME*: + message | For 10 seconds when the friend sends text |
| WYA / No connection | The server can't be reached; the app keeps retrying |

**The arrow:**

- It points 16 ways (8 can be chosen), with a little hysteresis so it doesn't flicker at a boundary.
- Its default "contour" style is a crisp 2-pixel outline with nested contour lines on the top face (each one dimmer) and strata lines on the sides. It assembles in three quick frames when the direction changes: part of the outline, then the outline with half the contours, then all of it.
- With no direction yet it shows a compass ring with tick marks and a centre point.
- Images are only sent when the direction changes, and text only when it changes.
- A text-arrow fallback (↑ ↗ → …), the earlier "code" arrow (small glowing marks) and the solid arrow are available in the phone page's Developer section.

Previews: [contour arrows](docs/arrows-preview.png), [animation frames](docs/arrows-anim-preview.png), [still pictures](docs/pictures-preview.png), [code arrows](docs/arrows-code-preview.png), [solid arrows](docs/arrows-solid-preview.png).

## Architecture

```
 Friend's phone                 Wya server (Railway, Docker)                 Wearer's phone + G2 glasses
 ─────────────                  ───────────────────────────                 ───────────────────────────
 Telegram app                   Telegram bot @wya_g2_bot                    Even Realities app
   live location  ──Bot API──▶    (grammY, long polling)                      └ Wya web app (WebView)
   text messages  ──Bot API──▶  HTTP API (Hono)  ◀── HTTPS, every 3 s ────       polls state, sends replies,
   ◀── preset replies ─────────   GET /api/state     Bearer wearer key           phone page for setup
                                  POST /api/reply                             Even Hub SDK over Bluetooth
                                memory: positions, messages                     └ G2: arrow image + text
                                disk: sessions and pairings only
```

- **Glasses app** (`app/`): TypeScript and Vite. It runs in the Even app's WebView and draws on the glasses with the Even Hub SDK: text containers, one image container and a text menu. It works out the distance and bearing, and the wearer's heading from the direction of travel. The phone page holds onboarding, the link, and the developer controls.
- **Server** (`server/`): Node.js and TypeScript, with grammY for the bot and Hono for the HTTP API. It runs as one process with long polling, so it needs no public webhook. It is live at `https://wya-production-1804698f.up.railway.app` (`GET /health`).
- **Telegram bot:** [@wya_g2_bot](https://t.me/wya_g2_bot). It reads live locations (including the ones Telegram sends as message edits), plain text, and /start, /help and /stop.
- **Position quality:**
  - Positions are timed by Telegram's timestamps, so a backlog after downtime resolves correctly.
  - A weak fix (worse than 50 m) doesn't replace a good one less than 2 minutes old.
  - A share is marked stopped when Telegram ends it, or when its live period runs out.
- **Tests:** 178 unit tests in the app (`cd app && npm test`): geometry, heading, arrow choice, image files, display queue, gestures, sessions, API client, and the phone page in every state. The server has 18 offline tests (`cd server && npm test`), fed fake Telegram updates with no network: bot messages, startup and deploy overlap, clearing the position, weak fixes, backlog after downtime, replies and rate limits, wearer keys, the pairing rule, link management, expiry, logs, CORS and restarts. CI (GitHub Actions) typechecks, tests and builds both on every push.

## Privacy and security

**What the friend shares, and how they stop.**

- The friend chooses to share their Telegram live location with the bot, for a duration they pick.
- They can stop at any time in Telegram, or send /stop to disconnect. /help explains how Wya works.
- Short text messages reach the glasses. Photos, voice notes and files don't; the bot says so.

**What the server keeps.**

- **In memory only, while sharing:** the friend's latest position, with its accuracy and heading. It is cleared when sharing stops or either side disconnects, and it is never written to disk.
- **In memory only, for at most 10 minutes:** the friend's latest text message.
- **On disk:** each session's public link code, the wearer's name, a SHA-256 fingerprint of the wearer key, when it was created and last used, and who the friend is (Telegram chat id and first name). Locations and messages are never written to disk.
- **Expiry:** sessions that never get a friend are deleted after 24 hours; sessions unused for 7 days are deleted.
- **Logs:** times and accuracy only. No coordinates, no names.

**The link and the key.**

- The link (`t.me/wya_g2_bot?start=CODE`) is public: it only lets one friend connect.
- Reading the friend's location needs the private wearer key: 32 random bytes, handed to the wearer's phone once when the link is created. The server keeps only its fingerprint.
- The key stays on the phone, in the Even app's storage.
- The code alone returns nothing: every wearer request without the key gets 401.

**One friend per link.**

- The first person to open the link becomes the friend; anyone else is turned away.
- "Unpair friend" frees the link, "New link" makes a fresh one (the old one stops working), and "Start over" deletes the session on the server. The friend is told each time.

**Limits:**

- Replies are fixed presets, at most one every 2 seconds and 20 a minute.
- New links: 5 per hour per network address.
- State polls: 2 per second per key.
- Requests are size-limited, carry security headers, and errors never include stack traces.

## Honest limits

| Limit | Why | What we did about it |
|---|---|---|
| The arrow follows the direction of travel, not where the wearer's head points | The G2 SDK has no compass or orientation API; its documented IMU data is plain x, y, z values | Heading comes from the phone's GPS heading while moving, or from successive positions (at least 8 m apart, accuracy 25 m or better, 0.3 to 4 m/s, two agreeing segments). Standing still shows "Start walking". GPS jumps are filtered out. |
| The friend's position updates about every 30 seconds (up to about 100 s seen in tests) | Telegram decides how often a live location is updated; bots can't ask for faster updates | The screen says how old the position is ("updated 20 s ago", "last seen 3 min ago"), turns stale after 2 minutes, and offers "Press to ask where they are" after 5. |
| Position accuracy varies from about 4 m to 100 m | Phone GPS indoors and between buildings | Fixes worse than 50 m are shown as "about *distance*" with "weak signal", and don't replace a recent good fix. |
| In the simulator, the wearer's position and heading are simulated | The simulator supports neither phone location nor the IMU | The Developer section on the phone page sets the position, turn and walk. The friend's location is real Telegram data from the server. |
| Not yet verified on physical glasses | We tested in the Even Hub simulator only | Not yet checked: the arrow image format (sent as PNG; raw 4-bit grey also rendered correctly in the simulator and could replace it), pulse-animation load on Bluetooth (the default animation is the lighter "turn"), long press versus the system menu, copying the link, and phone location (if it fails, the app falls back to the simulated position and says why). |
| The thin contour lines are verified in the simulator only | The simulator shows the 16 grey levels exactly; physical glasses may render dim, one-pixel lines fainter | The outline that carries the direction is 2 pixels at full brightness. If the inner lines look too faint on real glasses, switch the arrow style to "solid" in the Developer section (or set `ARROW_STYLE` in `app/src/config.ts`). |
| The packaged app's web origin is not documented | The Even Hub docs don't say what origin a packaged app sends | The server allows the origin through `ALLOWED_ORIGINS`, and logs any origin it refuses. The wearer key, not CORS, is the protection. |
| Some state is kept in memory only | Privacy: positions and messages never touch disk | Sessions and pairings are on disk (a Railway volume), so they survive restarts and new deploys. The friend's position returns with their next live-location update. |
| One server instance | A Telegram bot can be long-polled by one process at a time | Fine at hackathon scale. A webhook would allow more instances later. |

## Run it

The live server is `https://wya-production-1804698f.up.railway.app` and its bot is [@wya_g2_bot](https://t.me/wya_g2_bot). You need Node.js 22.18 or newer and git.

**(a) Simulator against the live server (quickest, for judges)**

1. `git clone https://github.com/shrooms08/wya.git && cd wya/app`
2. `npm install`
3. `npm run dev:live` (keep it running; it serves on port 5173, so stop anything else using that port first)
4. In a second terminal, in `wya/app`: `npm run simulate`
5. In the simulator's phone window, enter your name and tap **Create my link**. Open the link on a phone with Telegram (it opens @wya_g2_bot), tap Start, and share your live location.
6. In the **Developer** section on the phone page (open in development), place yourself (for example "Place me 150 m north of friend"), then turn and walk. The glasses window shows the arrow and the distance.

**(b) Simulator against a local server with your own bot**

1. Create a bot with [@BotFather](https://t.me/BotFather) and copy its token.
2. `cd wya/server && npm install && cp .env.example .env`, then paste the token after `TELEGRAM_BOT_TOKEN=` in `server/.env`.
3. `npm run dev` (server on port 8787; keep it running)
4. In a second terminal: `cd wya/app && npm install && npm run dev`
5. In a third terminal, in `wya/app`: `npm run simulate`, then create your link as in (a). The page shows "Server: local".

**(c) Real G2 glasses**

1. `git clone https://github.com/shrooms08/wya.git && cd wya/app && npm install`
2. `npm run pack` (writes `out.ehpk`, which talks to the live server only). The same file is attached to the [v0.1.2 release](https://github.com/shrooms08/wya/releases/tag/v0.1.2) as `wya-0.1.2.ehpk`.
3. `npx evenhub login`
4. `npx evenhub create out.ehpk --name Wya --tagline "Follow the arrow to your friend"` (for later versions: `npx evenhub upload out.ehpk -m "what changed"`)
5. In the Even Realities phone app: **Me → Apps → Private builds → Wya → Install**, then open Wya from the app's Even Hub tab.

For quick tests on real glasses without packaging: run `npm run dev:live`, then `npx evenhub qr --url http://<your-computer's-LAN-IP>:5173`, and scan the code in the Even app (Even Hub tab → Scan QR, with Developer Mode on).

Server in production: `npm run build && npm run start`, or `server/Dockerfile` (data in a volume at `DATA_DIR`). Settings are listed in `server/.env.example`.

## What existed before Nov 23

Nothing. The project started from the official [evenhub-templates/minimal](https://github.com/even-realities/evenhub-templates/tree/main/minimal) scaffold; all commits are in this repository's history.

Open-source libraries:

- **App:** `@evenrealities/even_hub_sdk`, Vite, TypeScript, Vitest, and pngjs (to generate the arrow images). Plus `@evenrealities/evenhub-cli` and `@evenrealities/evenhub-simulator` for packing and the simulator.
- **Server:** grammY (Telegram bot), Hono and `@hono/node-server` (HTTP API), TypeScript and tsx.

External services:

- Telegram Bot API (the friend's side).
- Railway (server hosting).
- GitHub (code and releases).
- Even Hub (SDK, CLI, simulator, app distribution).

## How it was built

The code was written with Claude Code, Anthropic's AI coding assistant, directed and tested by the author. The author specified each step; the work was checked with unit tests, offline simulations and the Even Hub simulator, and the Telegram side with real live-location tests.

## Roadmap

- **Real-time position:** a Telegram Mini App that shares position every few seconds while open, instead of Telegram's live-location interval.
- **Street-level directions** when the friend is far away, not only a straight-line arrow.
- **Spoken replies** with the G2 microphone, still mapped to short, safe messages.
- **More than one friend:** a small group, with the nearest or a chosen friend on the arrow.

## Feature requests

Gaps we hit while building:

1. **Even Hub SDK: a heading or compass API** (or fused device orientation). Without it, the arrow can only follow the direction of travel.
2. **Simulator: phone location and IMU support.** `getAppLocation` and `imuControl` are rejected in simulator 0.9.5, so both had to be simulated by hand.
3. **Text containers: a font-size, monospace or alignment option.** The single proportional font makes text wrapping and centring guesswork.
4. **WebView: a documented way to open external links and the system share sheet.** Also document the origin a packaged app sends, so servers can set CORS exactly.
5. **Telegram Bot API, for live location:**
   - a configurable or faster update interval;
   - an explicit "stopped sharing" event (today it is inferred from a location edit without `live_period`);
   - a keyboard button that requests a *live* location (`request_location` only asks for a one-time location).

## Licence

MIT. See [LICENSE](LICENSE).
