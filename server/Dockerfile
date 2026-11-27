# Wya server: Telegram bot (long polling) + HTTP API.
# Build:  docker build -t wya-server .
# Run:    docker run -e TELEGRAM_BOT_TOKEN=... -e ALLOW_DEV_ORIGINS=0 -p 8787:8787 -v wya-data:/data wya-server
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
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
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8787
# No watch mode in production. SIGTERM stops polling and closes the HTTP server cleanly.
CMD ["node", "dist/index.js"]
