import { GameError, defineGame, type Actor, type GameContext } from "@letsgame/core";
import { simulateHop, simulateShot, type Anim, type SimCritter, type SimResult } from "./sim.js";
import {
  CRITTER_RADIUS,
  MAX_HP,
  START_WATER_Y,
  TEAM_COLORS,
  Terrain,
  WEAPONS,
  WORLD_W,
  weaponSpec,
  type Crater,
  type WeaponId,
} from "./world.js";

/**
 * Crater Critters: a turn-based artillery game.
 *
 * Every player commands a small squad of critters on a destructible island.
 * On your turn your phone is the controller: shuffle along the ground, hop,
 * pick a weapon, drag to aim and fire. The server simulates the whole shot at
 * once and the TV plays it back. Last squad standing wins.
 */

export const TURN_MS = 40_000;
/** Pause before the first turn so everyone can find their critters. */
const INTRO_MS = 3_000;
/** Pause after a turn ends before the next one starts. */
const BETWEEN_TURNS_MS = 900;
/** Actions this early before a deadline are accepted, to absorb network lag. */
const SLACK_MS = 250;
export const MOVE_BUDGET = 150;
const WALK_STEP = 2;
const WALK_PER_ACTION = 14;
const MAX_CLIMB = 6;
export const JUMP_COST = 40;
/** After this many laps of the table, the sea starts rising every turn. */
const SUDDEN_DEATH_LAPS = 8;
const WATER_RISE = 16;

const NAMES = [
  "Pip", "Nugget", "Biscuit", "Tofu", "Pebble", "Mochi", "Sprout", "Waffle", "Bean", "Noodle", "Pickle", "Dumpling",
  "Fig", "Muffin", "Button", "Crumb", "Pudding", "Toast", "Nacho", "Gizmo", "Bramble", "Clover", "Ziggy", "Pogo",
  "Taco", "Scone", "Bubbles", "Chip", "Ruffles", "Puddle", "Bonbon", "Jellybean", "Sesame", "Tater", "Kiwi", "Sushi",
];

export type Phase = "playing" | "final";

export interface Critter extends SimCritter {
  name: string;
  facing: 1 | -1;
  drowned: boolean;
}

export interface Squad {
  playerId: string;
  color: string;
  critterIds: string[];
  /** Which critter goes next, round robin. */
  next: number;
  ammo: Record<WeaponId, number | null>;
  damageDealt: number;
  /** Turn number on which the squad was wiped out. */
  outOnTurn: number | null;
}

export interface Turn {
  number: number;
  playerId: string;
  critterId: string;
  /** Controls unlock at this time (after the previous animation). */
  readyAt: number;
  endsAt: number;
  moveLeft: number;
  weapon: WeaponId;
  angle: number;
  power: number;
}

export interface CCState {
  phase: Phase;
  seed: number;
  terrain: Terrain;
  craters: Crater[];
  waterY: number;
  wind: number;
  critters: Critter[];
  squads: Squad[];
  turn: Turn;
  anim: Anim | null;
  animStartedAt: number;
  animSeq: number;
  winnerId: string | null;
}

export type CCAction =
  | { type: "aim"; angle: number; power: number }
  | { type: "weapon"; weapon: WeaponId }
  | { type: "walk"; dir: -1 | 1 }
  | { type: "jump" }
  | { type: "fire"; angle: number; power: number }
  | { type: "timeout" }
  | { type: "skip" };

export interface CritterView {
  id: string;
  ownerId: string;
  name: string;
  x: number;
  y: number;
  hp: number;
  alive: boolean;
  drowned: boolean;
  facing: 1 | -1;
}

export interface SquadView {
  playerId: string;
  name: string;
  color: string;
  hp: number;
  alive: number;
  total: number;
  damageDealt: number;
  connected: boolean;
}

export interface TurnView {
  number: number;
  playerId: string;
  playerName: string;
  color: string;
  critterId: string;
  critterName: string;
  weapon: WeaponId;
  angle: number;
  power: number;
  moveLeft: number;
  readyInMs: number;
  msLeft: number;
}

export interface Standing {
  playerId: string;
  name: string;
  color: string;
  place: number;
  survivors: number;
  damageDealt: number;
}

export interface CCHostView {
  phase: Phase;
  seed: number;
  /** Flattened [x, y, r, x, y, r, ...]. */
  craters: number[];
  waterY: number;
  wind: number;
  critters: CritterView[];
  squads: SquadView[];
  turn: TurnView | null;
  /** The latest shot/jump, while it is still playing. */
  anim: (Anim & { ageMs: number }) | null;
  suddenDeath: boolean;
  standings: Standing[];
  winner: { name: string; color: string } | null;
}

export interface CCPlayerView {
  phase: Phase;
  role: "player" | "spectator";
  color: string;
  critters: { name: string; hp: number; alive: boolean }[];
  ammo: Record<WeaponId, number | null>;
  myTurn: boolean;
  /** Which of my critters is up (when it's my turn). */
  critterName: string | null;
  turn: TurnView | null;
  wind: number;
  standings: Standing[];
  winner: { name: string; color: string } | null;
}

/* ------------------------------ Helpers ------------------------------ */

function shuffle<T>(items: T[], random: () => number): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

function critter(state: CCState, id: string): Critter {
  const c = state.critters.find((c) => c.id === id);
  if (!c) throw new GameError("No such critter");
  return c;
}

function aliveCritters(state: CCState, playerId: string): Critter[] {
  return state.critters.filter((c) => c.ownerId === playerId && c.alive);
}

function nameOf(ctx: GameContext, id: string): string {
  return ctx.players.find((p) => p.id === id)?.name ?? "Someone";
}

function squadOf(state: CCState, playerId: string): Squad | undefined {
  return state.squads.find((s) => s.playerId === playerId);
}

function finiteNumber(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new GameError(`Bad ${what}`);
  return v;
}

function rollWind(random: () => number): number {
  // Mostly gentle, occasionally strong.
  const w = (random() * 2 - 1) ** 3 * 0.6 + (random() * 2 - 1) * 0.4;
  return Math.round(Math.max(-1, Math.min(1, w)) * 100) / 100;
}

function placeCritters(state: CCState, ctx: GameContext, perSquad: number): void {
  const total = state.squads.length * perSquad;
  const left = 180;
  const right = WORLD_W - 180;
  const gap = (right - left) / total;
  // Interleave squads so nobody starts in a clump.
  const slots = shuffle(
    Array.from({ length: total }, (_, i) => i),
    ctx.random,
  );
  const names = shuffle(NAMES, ctx.random);
  let n = 0;
  for (let round = 0; round < perSquad; round++) {
    for (const squad of state.squads) {
      const slot = slots[n]!;
      let x = Math.round(left + gap * (slot + 0.5) + (ctx.random() - 0.5) * gap * 0.5);
      let y = state.terrain.surfaceY(x) - CRITTER_RADIUS - 1;
      // Avoid spawning in the sea; nudge toward the middle until there is ground.
      while (y > state.waterY - 40 && Math.abs(x - WORLD_W / 2) > 20) {
        x += x < WORLD_W / 2 ? 10 : -10;
        y = state.terrain.surfaceY(x) - CRITTER_RADIUS - 1;
      }
      let guard = 0;
      while (state.terrain.bodyBlocked(x, y) && guard++ < 40) y -= 1;
      guard = 0;
      while (!state.terrain.supported(x, y) && guard++ < 40) y += 1;
      const id = `c${n}`;
      state.critters.push({
        id,
        ownerId: squad.playerId,
        name: names[n % names.length]!,
        x,
        y,
        hp: MAX_HP,
        alive: true,
        drowned: false,
        facing: x < WORLD_W / 2 ? 1 : -1,
      });
      squad.critterIds.push(id);
      n++;
    }
  }
}

function playAnim(state: CCState, ctx: GameContext, result: SimResult): Anim {
  state.animSeq += 1;
  const anim: Anim = { ...result.anim, seq: state.animSeq };
  state.anim = anim;
  state.animStartedAt = ctx.now();
  for (const d of anim.deaths) {
    const c = state.critters.find((c) => c.id === d.id);
    if (c) c.drowned = d.drowned;
  }
  for (const [ownerHit, amount] of Object.entries(result.damageTo)) {
    // Friendly fire doesn't count toward your stats.
    if (ownerHit === state.turn.playerId) continue;
    const squad = squadOf(state, state.turn.playerId);
    if (squad) squad.damageDealt += amount;
  }
  return anim;
}

function markEliminations(state: CCState): void {
  for (const s of state.squads) {
    if (s.outOnTurn === null && aliveCritters(state, s.playerId).length === 0) s.outOnTurn = state.turn.number;
  }
}

function checkGameOver(state: CCState): boolean {
  markEliminations(state);
  const standing = state.squads.filter((s) => s.outOnTurn === null);
  if (standing.length > 1) return false;
  state.phase = "final";
  state.winnerId = standing[0]?.playerId ?? null;
  return true;
}

/** End the current turn and set up the next one, after `delayMs` of animation. */
function endTurn(state: CCState, ctx: GameContext, delayMs: number): void {
  if (state.phase === "final") return;
  if (checkGameOver(state)) return;

  const order = state.squads.map((s) => s.playerId);
  const laps = state.turn.number / order.length;
  if (laps >= SUDDEN_DEATH_LAPS) {
    state.waterY -= WATER_RISE;
    for (const c of state.critters) {
      if (c.alive && c.y > state.waterY) {
        c.alive = false;
        c.hp = 0;
        c.drowned = true;
      }
    }
    if (checkGameOver(state)) return;
  }

  // Next squad with critters left, preferring players whose phones are on.
  const present = new Set(ctx.players.map((p) => p.id));
  const connected = new Set(ctx.players.filter((p) => p.connected).map((p) => p.id));
  const from = order.indexOf(state.turn.playerId);
  const candidates: string[] = [];
  for (let i = 1; i <= order.length; i++) {
    const id = order[(from + i) % order.length]!;
    if (present.has(id) && aliveCritters(state, id).length > 0) candidates.push(id);
  }
  const nextPlayer = candidates.find((id) => connected.has(id)) ?? candidates[0];
  if (!nextPlayer) {
    state.phase = "final";
    state.winnerId = null;
    return;
  }
  startTurn(state, ctx, nextPlayer, state.turn.number + 1, delayMs + BETWEEN_TURNS_MS);
}

function startTurn(state: CCState, ctx: GameContext, playerId: string, number: number, delayMs: number): void {
  const squad = squadOf(state, playerId)!;
  let critterId = squad.critterIds[0]!;
  for (let i = 0; i < squad.critterIds.length; i++) {
    const id = squad.critterIds[(squad.next + i) % squad.critterIds.length]!;
    if (critter(state, id).alive) {
      critterId = id;
      squad.next = (squad.critterIds.indexOf(id) + 1) % squad.critterIds.length;
      break;
    }
  }
  const c = critter(state, critterId);
  const readyAt = ctx.now() + delayMs;
  const keepWeapon = state.turn?.playerId === playerId ? state.turn.weapon : "rocket";
  const weapon = squad.ammo[keepWeapon] === 0 ? "rocket" : keepWeapon;
  state.wind = rollWind(ctx.random);
  state.turn = {
    number,
    playerId,
    critterId,
    readyAt,
    endsAt: readyAt + TURN_MS,
    moveLeft: MOVE_BUDGET,
    weapon,
    angle: c.facing === 1 ? Math.PI / 4 : (Math.PI * 3) / 4,
    power: 0.6,
  };
}

/** The sender must be the player whose turn it is, and the turn must be live. */
function requireActive(state: CCState, actor: Actor, ctx: GameContext): Critter {
  if (state.phase !== "playing") throw new GameError("The game is over");
  if (actor.kind !== "player" || actor.playerId !== state.turn.playerId) throw new GameError("It's not your turn");
  if (ctx.now() < state.turn.readyAt - SLACK_MS) throw new GameError("Hang on, watch the TV");
  if (ctx.now() > state.turn.endsAt + SLACK_MS) throw new GameError("Time's up!");
  return critter(state, state.turn.critterId);
}

function requireController(actor: Actor): void {
  if (actor.kind === "player" && !actor.isVip) throw new GameError("Only the host or VIP can do that");
}

function walk(state: CCState, c: Critter, dir: -1 | 1, ctx: GameContext): void {
  const { terrain } = state;
  c.facing = dir;
  if (!terrain.supported(c.x, c.y)) return;
  let moved = 0;
  while (moved < WALK_PER_ACTION && state.turn.moveLeft > 0) {
    const nx = c.x + dir * WALK_STEP;
    let climb = -1;
    for (let h = 0; h <= MAX_CLIMB; h++) {
      if (!terrain.bodyBlocked(nx, c.y - h)) {
        climb = h;
        break;
      }
    }
    if (climb < 0) break; // Wall.
    c.x = nx;
    c.y -= climb;
    moved += WALK_STEP;
    state.turn.moveLeft -= WALK_STEP;
    // Follow the ground down small slopes.
    let drop = 0;
    while (drop < MAX_CLIMB && !terrain.bodyBlocked(c.x, c.y + 1)) {
      c.y += 1;
      drop++;
    }
    if (!terrain.supported(c.x, c.y)) {
      // Walked off a ledge.
      hop(state, c, dir * 50, 0, ctx);
      return;
    }
  }
}

function hop(state: CCState, c: Critter, vx: number, vy: number, ctx: GameContext): void {
  const result = simulateHop(state, c, vx, vy);
  const anim = playAnim(state, ctx, result);
  if (!c.alive || aliveCritters(state, state.turn.playerId).length === 0) {
    endTurn(state, ctx, anim.duration);
    return;
  }
  // Freeze the controls (and the clock) while the TV shows the hop.
  state.turn.readyAt = ctx.now() + anim.duration - 400;
  state.turn.endsAt += anim.duration;
}

/* ------------------------------- Views ------------------------------- */

function critterView(c: Critter): CritterView {
  return {
    id: c.id,
    ownerId: c.ownerId,
    name: c.name,
    x: Math.round(c.x),
    y: Math.round(c.y),
    hp: Math.max(0, c.hp),
    alive: c.alive,
    drowned: c.drowned,
    facing: c.facing,
  };
}

function squadViews(state: CCState, ctx: GameContext): SquadView[] {
  return state.squads.map((s) => {
    const mine = state.critters.filter((c) => c.ownerId === s.playerId);
    const p = ctx.players.find((p) => p.id === s.playerId);
    return {
      playerId: s.playerId,
      name: p?.name ?? "Gone",
      color: s.color,
      hp: mine.reduce((sum, c) => sum + (c.alive ? Math.max(0, c.hp) : 0), 0),
      alive: mine.filter((c) => c.alive).length,
      total: mine.length,
      damageDealt: s.damageDealt,
      connected: p?.connected ?? false,
    };
  });
}

function standings(state: CCState, ctx: GameContext): Standing[] {
  if (state.phase !== "final") return [];
  const rows = state.squads.map((s) => ({
    playerId: s.playerId,
    name: nameOf(ctx, s.playerId),
    color: s.color,
    place: 0,
    survivors: aliveCritters(state, s.playerId).length,
    damageDealt: s.damageDealt,
    out: s.outOnTurn ?? Infinity,
  }));
  rows.sort((a, b) => b.out - a.out || b.survivors - a.survivors || b.damageDealt - a.damageDealt);
  return rows.map(({ out: _out, ...r }, i) => ({ ...r, place: i + 1 }));
}

function turnView(state: CCState, ctx: GameContext): TurnView | null {
  if (state.phase !== "playing") return null;
  const t = state.turn;
  const c = critter(state, t.critterId);
  const now = ctx.now();
  return {
    number: t.number,
    playerId: t.playerId,
    playerName: nameOf(ctx, t.playerId),
    color: squadOf(state, t.playerId)?.color ?? "#fff",
    critterId: t.critterId,
    critterName: c.name,
    weapon: t.weapon,
    angle: t.angle,
    power: t.power,
    moveLeft: t.moveLeft,
    readyInMs: Math.max(0, t.readyAt - now),
    msLeft: Math.max(0, t.endsAt - Math.max(now, t.readyAt)),
  };
}

function winnerOf(state: CCState, ctx: GameContext): CCHostView["winner"] {
  if (state.phase !== "final" || !state.winnerId) return null;
  return { name: nameOf(ctx, state.winnerId), color: squadOf(state, state.winnerId)?.color ?? "#fff" };
}

/* -------------------------------- Game -------------------------------- */

export default defineGame<CCState, CCAction, CCHostView, CCPlayerView>({
  meta: {
    id: "crater-critters",
    name: "Crater Critters",
    description: "Turn-based artillery. Aim from your phone and blast the other squads off a crumbling island. Last squad standing wins.",
    minPlayers: 2,
    maxPlayers: 8,
  },

  setup(ctx) {
    const seed = Math.floor(ctx.random() * 2 ** 31);
    const seats = shuffle(
      ctx.players.map((p) => p.id),
      ctx.random,
    );
    const state: CCState = {
      phase: "playing",
      seed,
      terrain: Terrain.generate(seed),
      craters: [],
      waterY: START_WATER_Y,
      wind: 0,
      critters: [],
      squads: seats.map((playerId, i) => ({
        playerId,
        color: TEAM_COLORS[i % TEAM_COLORS.length]!,
        critterIds: [],
        next: 0,
        ammo: Object.fromEntries(WEAPONS.map((w) => [w.id, w.ammo])) as Record<WeaponId, number | null>,
        damageDealt: 0,
        outOnTurn: null,
      })),
      turn: undefined as unknown as Turn,
      anim: null,
      animStartedAt: 0,
      animSeq: 0,
      winnerId: null,
    };
    placeCritters(state, ctx, seats.length <= 3 ? 3 : 2);
    startTurn(state, ctx, seats[0]!, 1, INTRO_MS);
    return state;
  },

  handleAction(state, actor, action, ctx) {
    if (!action || typeof action !== "object") throw new GameError("Bad action");

    switch (action.type) {
      case "aim": {
        requireActive(state, actor, ctx);
        const angle = finiteNumber(action.angle, "angle");
        const power = finiteNumber(action.power, "power");
        state.turn.angle = angle;
        state.turn.power = Math.max(0, Math.min(1, power));
        const c = critter(state, state.turn.critterId);
        c.facing = Math.cos(angle) >= 0 ? 1 : -1;
        return;
      }
      case "weapon": {
        requireActive(state, actor, ctx);
        if (!WEAPONS.some((w) => w.id === action.weapon)) throw new GameError("Unknown weapon");
        const squad = squadOf(state, state.turn.playerId)!;
        if (squad.ammo[action.weapon] === 0) throw new GameError(`Out of ${weaponSpec(action.weapon).name}`);
        state.turn.weapon = action.weapon;
        return;
      }
      case "walk": {
        const c = requireActive(state, actor, ctx);
        if (action.dir !== 1 && action.dir !== -1) throw new GameError("Bad direction");
        if (state.turn.moveLeft <= 0) throw new GameError("Out of steps this turn");
        walk(state, c, action.dir, ctx);
        return;
      }
      case "jump": {
        const c = requireActive(state, actor, ctx);
        if (state.turn.moveLeft < JUMP_COST) throw new GameError("Out of steps this turn");
        if (!state.terrain.supported(c.x, c.y)) throw new GameError("You need solid ground to jump");
        state.turn.moveLeft -= JUMP_COST;
        hop(state, c, c.facing * 170, -330, ctx);
        return;
      }
      case "fire": {
        const c = requireActive(state, actor, ctx);
        const angle = finiteNumber(action.angle, "angle");
        const power = Math.max(0, Math.min(1, finiteNumber(action.power, "power")));
        const squad = squadOf(state, state.turn.playerId)!;
        const weapon = state.turn.weapon;
        const ammo = squad.ammo[weapon];
        if (ammo === 0) throw new GameError(`Out of ${weaponSpec(weapon).name}`);
        if (ammo !== null) squad.ammo[weapon] = ammo - 1;
        state.turn.angle = angle;
        state.turn.power = power;
        c.facing = Math.cos(angle) >= 0 ? 1 : -1;
        const result = simulateShot(state, { weapon, shooter: c, angle, power });
        const anim = playAnim(state, ctx, result);
        endTurn(state, ctx, anim.duration);
        return;
      }
      case "timeout": {
        // The TV calls this when its countdown hits zero. Early calls (clock
        // drift) are ignored rather than rejected so the TV can just retry.
        if (state.phase !== "playing" || ctx.now() < state.turn.endsAt - SLACK_MS) return;
        endTurn(state, ctx, 0);
        return;
      }
      case "skip": {
        requireController(actor);
        if (state.phase !== "playing") throw new GameError("The game is over");
        endTurn(state, ctx, 0);
        return;
      }
      default:
        throw new GameError("Unknown action");
    }
  },

  hostView(state, ctx) {
    const ageMs = ctx.now() - state.animStartedAt;
    return {
      phase: state.phase,
      seed: state.seed,
      craters: state.craters.flat(),
      waterY: state.waterY,
      wind: state.wind,
      critters: state.critters.map(critterView),
      squads: squadViews(state, ctx),
      turn: turnView(state, ctx),
      anim: state.anim && ageMs < state.anim.duration ? { ...state.anim, ageMs } : null,
      suddenDeath: state.waterY < START_WATER_Y,
      standings: standings(state, ctx),
      winner: winnerOf(state, ctx),
    };
  },

  playerView(state, playerId, ctx) {
    const squad = squadOf(state, playerId);
    const turn = turnView(state, ctx);
    const myTurn = !!turn && turn.playerId === playerId;
    return {
      phase: state.phase,
      role: squad ? "player" : "spectator",
      color: squad?.color ?? "#a69fd6",
      critters: state.critters
        .filter((c) => c.ownerId === playerId)
        .map((c) => ({ name: c.name, hp: Math.max(0, c.hp), alive: c.alive })),
      ammo: squad?.ammo ?? (Object.fromEntries(WEAPONS.map((w) => [w.id, 0])) as Record<WeaponId, number | null>),
      myTurn,
      critterName: myTurn ? turn.critterName : null,
      turn,
      wind: state.wind,
      standings: standings(state, ctx),
      winner: winnerOf(state, ctx),
    };
  },

  onPlayerLeave(state, player, ctx) {
    // A departed player's squad leaves the island with them.
    for (const c of state.critters) {
      if (c.ownerId === player.id && c.alive) {
        c.alive = false;
        c.hp = 0;
      }
    }
    if (state.phase !== "playing") return;
    if (state.turn.playerId === player.id) endTurn(state, ctx, 0);
    else checkGameOver(state);
  },
});
