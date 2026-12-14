import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import type { ClientMessage } from "@letsgame/core";
import { GAMES } from "./games.js";
import { RoomManager, type Connection } from "./rooms.js";

const PORT = Number(process.env.PORT ?? 8080);
const here = dirname(fileURLToPath(import.meta.url));
// Built web app: packages/web/dist (overridable for Docker layouts).
const WEB_DIST = resolve(process.env.WEB_DIST ?? join(here, "../../web/dist"));
const ROOM_IDLE_MS = 30 * 60 * 1000;

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
};

const manager = new RoomManager(GAMES);

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  if (url.pathname === "/healthz") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, rooms: manager.rooms.size }));
    return;
  }
  if (!existsSync(WEB_DIST)) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("Web app not built. In dev, open the Vite server (http://localhost:5173). For prod, run `npm run build`.");
    return;
  }
  // Static files, falling back to index.html for client-side routes (/host, /play).
  let file = normalize(join(WEB_DIST, decodeURIComponent(url.pathname)));
  if (!file.startsWith(WEB_DIST + sep) || !existsSync(file) || statSync(file).isDirectory()) {
    file = join(WEB_DIST, "index.html");
  }
  const isAsset = file.startsWith(join(WEB_DIST, "assets") + sep);
  res.writeHead(200, {
    "content-type": MIME[extname(file)] ?? "application/octet-stream",
    "cache-control": isAsset ? "public, max-age=31536000, immutable" : "no-cache",
  });
  createReadStream(file).pipe(res);
});

const wss = new WebSocketServer({ server, path: "/ws", maxPayload: 16 * 1024 });
const alive = new WeakMap<WebSocket, boolean>();

wss.on("connection", (ws) => {
  alive.set(ws, true);
  ws.on("pong", () => alive.set(ws, true));

  const conn: Connection = {
    send: (msg) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
    },
    close: () => ws.close(),
  };

  ws.on("message", (data) => {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      conn.send({ type: "error", message: "Bad message" });
      return;
    }
    manager.handle(conn, msg);
  });
  ws.on("close", () => manager.disconnect(conn));
  ws.on("error", () => ws.terminate());
});

// Heartbeat: find phones that vanished without closing (common on sleep),
// and keep proxies from killing idle sockets.
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!alive.get(ws)) {
      ws.terminate();
      continue;
    }
    alive.set(ws, false);
    ws.ping();
  }
}, 20_000);

const sweeper = setInterval(() => manager.sweep(ROOM_IDLE_MS), 60_000);

server.listen(PORT, () => {
  console.log(`letsgame server on http://localhost:${PORT} (games: ${GAMES.map((g) => g.meta.id).join(", ")})`);
});

function shutdown() {
  clearInterval(heartbeat);
  clearInterval(sweeper);
  wss.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
