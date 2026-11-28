# Wya server: Telegram bot (long polling) + HTTP API.
#
# Build context: this folder (server/). Railway: root directory /server.
#   docker build -t wya-server .
#   docker run -e TELEGRAM_BOT_TOKEN=... -e ALLOW_DEV_ORIGINS=0 -p 8787:8787 -v wya-data:/data wya-server
#
# No VOLUME instruction (Railway rejects it): persistent storage is a platform volume
# mounted at DATA_DIR (/data); the app creates the folder if it is missing.
# Runs as root on purpose (RAILWAY_RUN_UID=0) so it can write to the mounted volume.
# No secrets here: TELEGRAM_BOT_TOKEN and the rest come from the platform's variables.

FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
# --include=dev: TypeScript is a dev dependency and is needed to build, even if the
# platform passes NODE_ENV=production into the build.
RUN npm ci --include=dev
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

FROM node:24-slim
ENV NODE_ENV=production \
    PORT=8787 \
    DATA_DIR=/data
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
RUN mkdir -p /data
EXPOSE 8787
# The production start script ("npm run start" = node dist/index.js), run directly so Node
# receives SIGTERM itself and shuts down cleanly. No watch mode. Listens on 0.0.0.0:$PORT.
CMD ["node", "dist/index.js"]
