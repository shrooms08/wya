# Wya

Where you at? Follow the arrow. Even G2 app for the Heads Up hackathon.

## What existed before Nov 23

Nothing. The project starts from the official [evenhub-templates/minimal](https://github.com/even-realities/evenhub-templates/tree/main/minimal) scaffold.

## Server

1. `cd server && npm install`
2. Paste your bot token from @BotFather into `server/.env` (`TELEGRAM_BOT_TOKEN=`); see `server/.env.example` for the other keys.
3. `npm run dev` starts the Telegram bot (long polling) and the HTTP API on port 8787, and prints the friend link.
4. Locations are kept in memory only; restarting the server forgets everything.
