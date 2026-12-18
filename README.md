# letsgame

A framework for party games played together in one room: a **TV** shows the shared screen, and every player uses their **phone** as a controller. Games so far: **Dialed In**, a spectrum guessing game in the style of Wavelength, and **Crater Critters**, a turn-based artillery game.

## How it fits together

```
  TV browser (/host)          phones (/)
        \                       /
         \   WebSocket /ws     /
          v                   v
      +-----------------------------+
      |  Node server (Fly.io)       |
      |  - rooms + 4-letter codes   |
      |  - lobby, VIP, reconnects   |
      |  - runs game logic          |
      |  - serves the web app       |
      +-----------------------------+
```

- **One server, one deploy.** The server is the source of truth for every room and game. It also serves the TV and phone pages, so the "GameHost" is just a browser in fullscreen on the TV (smart TV browser, PC, Chromecast tab, etc).
- **The server is authoritative.** Phones and the TV only send *intents* (`lock my guess at 42`). The server validates them, updates state, and pushes each screen only what it is allowed to see. The clue giver's phone sees the target; nobody else's does.
- **Games are plugins.** The framework owns rooms, joining, the lobby, VIP controls and reconnects. A game only implements its own rules and screens.
- **Reconnects are built in.** Every TV and phone gets a token stored in `localStorage`. Refresh, lock your phone, lose Wi-Fi: you rejoin in the same seat. The host tab does the same, so reloading the TV keeps the room.
- **In memory, one machine.** Rooms live in memory. That is plenty for a party game; if it ever needs more than one machine, add Redis or sticky routing by room code.

## Layout

| Path | What it is |
| --- | --- |
| `packages/core` | Shared types: the `GameModule` interface and the WebSocket protocol. No runtime deps. |
| `packages/server` | Node HTTP + WebSocket server. `rooms.ts` is the room/lobby logic (unit tested, no sockets). |
| `packages/web` | Vite + React app. `/host` is the TV, `/` is the phone. Generic lobby UI lives here. |
| `games/dialed-in` | The first game: `logic.ts` (server-only rules) and `ui.tsx` (TV and phone screens). |
| `games/crater-critters` | Turn-based artillery: `world.ts` (terrain + weapons, shared), `sim.ts` (server physics), `logic.ts` (rules), `render.ts` + `ui.tsx` (TV canvas and phone controls). |

## Run it locally

Needs **Node 22.12 or newer** (`node -v` to check). On Windows, install the LTS from https://nodejs.org or use `nvm-windows` (`nvm install 22 && nvm use 22`). npm refuses to install on older Node versions.

```sh
npm install
npm run dev
```

This starts the server on `:8080` and the Vite dev server on `:5173` (it proxies `/ws` to the server).

- **TV:** open `http://localhost:5173/host`.
- **Phones:** the dev server listens on your LAN, so open `http://<your computer's LAN IP>:5173` on a phone on the same Wi-Fi and type the room code. Open the TV page via the LAN IP too, so its QR code points at the right address.
- **No phones handy?** Open a few normal or incognito browser windows at `http://localhost:5173` (each window profile needs its own `localStorage`, so use separate profiles or incognito windows).

Other scripts:

```sh
npm test           # unit tests (room manager + game rules)
npm run typecheck  # tsc over every package
npm run build      # builds web/dist and server/dist
npm start          # serves the built app on :8080
```

## Deploy to Fly.io

The `Dockerfile` builds the web app and the server bundle, then ships a small Node image that serves both on port 8080. Try it locally with:

```sh
docker build -t letsgame .
docker run --rm -p 8080:8080 letsgame   # then open http://localhost:8080/host
```

First deploy, from your machine (needs [flyctl](https://fly.io/docs/flyctl/install/)):

```sh
fly launch --no-deploy   # pick an app name; keep the existing fly.toml
fly deploy --ha=false    # one machine, since rooms are in memory
```

Then open `https://<app>.fly.dev/host` on the TV. `fly.toml` keeps one machine always running and health-checks `/healthz`.

### Deploy from GitHub Actions

`.github/workflows/deploy.yml` runs `flyctl deploy` when you start it by hand (Actions > Deploy to Fly.io > Run workflow, or `gh workflow run deploy.yml`). It does not run on pushes, so merging to main never restarts the server by itself. To set it up:

```sh
fly tokens create deploy   # copy the token it prints
```

Add it as a repository secret named `FLY_API_TOKEN` (GitHub: Settings > Secrets and variables > Actions). `.github/workflows/ci.yml` runs typecheck, tests, the build and a Docker smoke test on every pull request and every push to main.

Note: a deploy restarts the server, which ends any rooms in progress.

## Writing a new game

1. Create `games/<your-game>/` with a `package.json` like `games/dialed-in/package.json`.
2. Write `src/logic.ts` exporting `defineGame({...})` from `@letsgame/core`:
   - `meta`: id, name, description, min/max players
   - `setup(ctx)`: initial state
   - `handleAction(state, actor, action, ctx)`: mutate state; `throw new GameError("...")` to reject. Validate everything; actions come off the network.
   - `hostView(state, ctx)` and `playerView(state, playerId, ctx)`: what each screen sees. Never put another player's secret in a `playerView`.
   - Optional hooks: `onPlayerJoin`, `onPlayerLeave`, `onConnectionChange`.
   - `ctx.roomData` is the game's own data for the room. It survives restarts and trips back to the lobby, so use it for anything that should outlive one game.
   - Optional lobby setup: `handleLobbyAction(actor, action, ctx)` and `lobbyView(ctx, viewer)`, shown by a `LobbyPanel` component exported from `ui.tsx`.
3. Write `src/ui.tsx` exporting `HostScreen` and `PlayerScreen` React components. Each gets `{ view, room, sendAction }`.
4. Register it in `packages/server/src/games.ts` and `packages/web/src/games.ts`, and add an `--alias` for its logic entry to the server's `build` script. The `Dockerfile` picks up new games on its own.
5. Add tests next to the logic (see `games/dialed-in/src/logic.test.ts`).

## Dialed In rules

The whole room plays as one team, in the style of Wavelength's co-op mode. The game starts with 7 cards, and the clue giver rotates around the room. The clue giver's phone shows two opposites (say *Underrated* and *Overrated*) and a secret spot on a dial between them, and they type a one-line clue.

Everyone else shares a single needle. Any guesser can drag it, and it moves live on the TV and every phone. Moving it unlocks everyone, so the card is only revealed once every guesser has locked in on the same spot.

Within 3 of the target is a bullseye: it scores 3 and adds a bonus card. Within 8 scores 3, within 14 scores 2. After the last card the TV shows the team's total and its rating, from "Are you sure it's plugged in?" (0-3) up to "Insane / Head exploding" (25+). The clue giver can swap their card once per round, and the host or VIP can force a reveal or skip a turn if someone wanders off.

In the lobby, anyone can add their own spectrums from their phone. They stay for the life of the room and come up 3x as often as the built-in ones. A room never repeats a spectrum, across games too, until the whole deck has been played.

## Crater Critters rules

Every player commands a squad of critters (3 each with 2-3 players, 2 each with 4-8) on a hilly island in the sea. Turns go round the table, and each turn uses your next living critter.

On your turn your phone is the controller, and you have 40 seconds:

- **Walk** (hold) and **Hop** to reposition. Steps are limited per turn.
- **Pick a weapon:** Rocket (blows up on impact, pushed by the wind), Grenade (bounces, 3 second fuse), Cluster Bomb (bursts into five bomblets, 2 per game) or Dynamite (short lob, huge blast, 1 per game).
- **Aim** by dragging on the aim pad: the direction is where the shot goes, the distance from the centre is the power. The TV shows your aim live. Then hit **FIRE!**

Explosions blow craters in the ground, damage and fling critters, and anything that falls in the sea is out. After eight laps the tide starts rising every turn. The last squad standing wins. The host or VIP can skip a turn if someone wanders off.

How it works: the server simulates each shot start to finish the moment it is fired (fixed-step physics in `sim.ts`) and sends the TV a short recording of it (paths, explosions, damage) to play back. The terrain is never sent: both sides rebuild it from a seed plus the list of craters. The server has no timers, so the TV tells it when the turn clock runs out and the server checks the time itself.
