# Build the web app and the server bundle, then ship a slim runtime image.
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/server/package.json packages/server/
COPY packages/web/package.json packages/web/
COPY games/dialed-in/package.json games/dialed-in/
COPY games/crater-critters/package.json games/crater-critters/
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=8080
# The server bundle only needs `ws` at runtime.
RUN npm init -y >/dev/null && npm install ws@8 --omit=dev --no-audit --no-fund
COPY --from=build /app/packages/server/dist ./server
COPY --from=build /app/packages/web/dist ./web
ENV WEB_DIST=/app/web
EXPOSE 8080
CMD ["node", "server/index.js"]
