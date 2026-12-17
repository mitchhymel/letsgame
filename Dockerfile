# syntax=docker/dockerfile:1
# Build the web app and the server bundle, then ship a slim runtime image.

FROM node:22-alpine AS build
WORKDIR /app
# Copy only the manifests first so `npm ci` is cached until dependencies change.
# --parents keeps the folder layout, so new games under games/* are picked up
# without editing this file.
COPY package.json package-lock.json ./
COPY --parents packages/*/package.json games/*/package.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=8080 WEB_DIST=/app/web
# The server is bundled with esbuild; its only external runtime dependency is
# `ws` (which has no dependencies of its own), copied at the locked version.
RUN echo '{"type":"module","private":true}' > package.json
COPY --from=build /app/node_modules/ws ./node_modules/ws
COPY --from=build /app/packages/server/dist ./server
COPY --from=build /app/packages/web/dist ./web
USER node
EXPOSE 8080
CMD ["node", "server/index.js"]
