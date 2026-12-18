import { describe, expect, it } from "vitest";
import type { Actor, GameContext, Player } from "@letsgame/core";
import game, { JUMP_COST, MOVE_BUDGET, TURN_MS, type CCState } from "./logic";
import { simulateShot } from "./sim";
import { CRITTER_RADIUS, Terrain, WORLD_W } from "./world";

function ctxFor(names: string[]) {
  let seed = 7;
  let time = 1_000_000;
  const players: Player[] = names.map((name, i) => ({ id: `p${i}`, name, connected: true, joinedAt: i }));
  const ctx: GameContext & { players: Player[]; advance(ms: number): void } = {
    players,
    vipId: players[0]?.id ?? null,
    random: () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646,
    now: () => time,
    roomData: {},
    advance(ms: number) {
      time += ms;
    },
  };
  return ctx;
}

const as = (id: string, isVip = false): Actor => ({ kind: "player", playerId: id, isVip });
const host: Actor = { kind: "host" };

/** Skip past the intro / animation so the current turn's controls are live. */
function ready(s: CCState, ctx: ReturnType<typeof ctxFor>) {
  ctx.advance(Math.max(0, s.turn.readyAt - ctx.now()) + 1);
}

describe("terrain", () => {
  it("is deterministic from its seed and craters", () => {
    const a = Terrain.build(1234, [[640, 420, 40]]);
    const b = Terrain.build(1234, [[640, 420, 40]]);
    expect(Buffer.from(a.grid).equals(Buffer.from(b.grid))).toBe(true);
    expect(a.solid(640, 420)).toBe(false);
    // Both ends slope into the sea.
    expect(a.surfaceY(4)).toBeGreaterThan(672);
    expect(a.surfaceY(WORLD_W - 4)).toBeGreaterThan(672);
  });
});

describe("Crater Critters", () => {
  it("places squads on solid ground and hides nothing secret", () => {
    const ctx = ctxFor(["Ann", "Bob"]);
    const s = game.setup(ctx);
    expect(s.critters).toHaveLength(6); // 3 each for two players
    for (const c of s.critters) {
      expect(s.terrain.bodyBlocked(c.x, c.y)).toBe(false);
      expect(s.terrain.supported(c.x, c.y)).toBe(true);
      expect(c.y).toBeLessThan(s.waterY);
    }
    const hv = game.hostView(s, ctx);
    expect(hv.turn?.readyInMs).toBeGreaterThan(0);
    expect(game.playerView(s, s.turn.playerId, ctx).myTurn).toBe(true);
  });

  it("only the active player can act, and only once the intro is over", () => {
    const ctx = ctxFor(["Ann", "Bob"]);
    const s = game.setup(ctx);
    const me = s.turn.playerId;
    const other = me === "p0" ? "p1" : "p0";
    expect(() => game.handleAction(s, as(me), { type: "walk", dir: 1 }, ctx)).toThrow(/watch the TV/);
    ready(s, ctx);
    expect(() => game.handleAction(s, as(other), { type: "walk", dir: 1 }, ctx)).toThrow(/not your turn/);
    expect(() => game.handleAction(s, as(me), { type: "fire", angle: "x" as never, power: 1 }, ctx)).toThrow(/Bad angle/);
    expect(() => game.handleAction(s, as(me), { type: "weapon", weapon: "nuke" as never }, ctx)).toThrow(/Unknown weapon/);
    expect(() => game.handleAction(s, as(me), { type: "nope" } as never, ctx)).toThrow(/Unknown action/);
  });

  it("walking uses up the move budget and jumping costs more", () => {
    const ctx = ctxFor(["Ann", "Bob"]);
    const s = game.setup(ctx);
    ready(s, ctx);
    const me = s.turn.playerId;
    const c = s.critters.find((c) => c.id === s.turn.critterId)!;
    const startX = c.x;
    const dir = c.x < WORLD_W / 2 ? 1 : -1;
    game.handleAction(s, as(me), { type: "walk", dir }, ctx);
    if (s.turn.playerId === me && s.turn.moveLeft < MOVE_BUDGET) {
      expect(Math.sign(c.x - startX)).toBe(dir);
    }
    // Burn the rest of the budget; it never goes negative.
    for (let i = 0; i < 40 && s.turn.playerId === me && s.turn.moveLeft > 0; i++) {
      ready(s, ctx);
      try {
        game.handleAction(s, as(me), { type: "walk", dir }, ctx);
      } catch {
        break;
      }
    }
    expect(s.turn.moveLeft).toBeGreaterThanOrEqual(0);
    if (s.turn.playerId === me && s.turn.moveLeft < JUMP_COST) {
      expect(() => game.handleAction(s, as(me), { type: "jump" }, ctx)).toThrow(/Out of steps/);
    }
  });

  it("a shot simulates, damages, cratering the map, and passes the turn", () => {
    const ctx = ctxFor(["Ann", "Bob"]);
    const s = game.setup(ctx);
    ready(s, ctx);
    const me = s.turn.playerId;
    const shooter = s.critters.find((c) => c.id === s.turn.critterId)!;
    // Put a target right next to the shooter so the rocket can't miss.
    const target = s.critters.find((c) => c.ownerId !== me)!;
    target.x = shooter.x + 60;
    target.y = shooter.y;
    s.terrain.carve(shooter.x + 30, shooter.y - 30, 25); // clear a line of fire
    game.handleAction(s, as(me), { type: "fire", angle: 0, power: 0.8 }, ctx);
    expect(s.anim).not.toBeNull();
    expect(s.anim!.explosions.length).toBeGreaterThan(0);
    expect(s.craters.length).toBe(s.anim!.explosions.length);
    expect(target.hp).toBeLessThan(100);
    expect(s.squads.find((q) => q.playerId === me)!.damageDealt).toBeGreaterThan(0);
    expect(s.turn.playerId).not.toBe(me);
    // The next turn waits for the replay.
    expect(s.turn.readyAt).toBeGreaterThan(ctx.now() + s.anim!.duration - 1);
    expect(game.hostView(s, ctx).anim?.seq).toBe(1);
  });

  it("limited weapons run out", () => {
    const ctx = ctxFor(["Ann", "Bob"]);
    const s = game.setup(ctx);
    ready(s, ctx);
    const me = s.turn.playerId;
    game.handleAction(s, as(me), { type: "weapon", weapon: "dynamite" }, ctx);
    game.handleAction(s, as(me), { type: "fire", angle: Math.PI / 2, power: 0 }, ctx);
    expect(s.squads.find((q) => q.playerId === me)!.ammo.dynamite).toBe(0);
    expect(s.anim!.explosions[0]!.r).toBeGreaterThan(50);
    // Back to my turn: dynamite is gone.
    while (s.phase === "playing" && s.turn.playerId !== me) {
      ctx.advance(TURN_MS * 2);
      game.handleAction(s, host, { type: "timeout" }, ctx);
    }
    if (s.phase !== "playing") return;
    ready(s, ctx);
    expect(s.turn.weapon).toBe("rocket");
    expect(() => game.handleAction(s, as(me), { type: "weapon", weapon: "dynamite" }, ctx)).toThrow(/Out of Dynamite/);
  });

  it("timeouts pass the turn, but not early", () => {
    const ctx = ctxFor(["Ann", "Bob", "Cat"]);
    const s = game.setup(ctx);
    const first = s.turn.playerId;
    game.handleAction(s, host, { type: "timeout" }, ctx);
    expect(s.turn.playerId).toBe(first);
    ctx.advance(TURN_MS + 5_000);
    game.handleAction(s, host, { type: "timeout" }, ctx);
    expect(s.turn.playerId).not.toBe(first);
    expect(s.turn.number).toBe(2);
  });

  it("skips disconnected players and ends when one squad is left", () => {
    const ctx = ctxFor(["Ann", "Bob", "Cat"]);
    const s = game.setup(ctx);
    const order = s.squads.map((q) => q.playerId);
    const second = order[1]!;
    ctx.players.find((p) => p.id === second)!.connected = false;
    game.handleAction(s, host, { type: "skip" }, ctx);
    expect(s.turn.playerId).toBe(order[2]);

    const leaving = ctx.players.find((p) => p.id === order[0])!;
    ctx.players.splice(ctx.players.indexOf(leaving), 1);
    game.onPlayerLeave!(s, leaving, ctx);
    expect(s.phase).toBe("playing");
    for (const c of s.critters) if (c.ownerId === second) c.alive = false;
    ctx.advance(TURN_MS * 2);
    game.handleAction(s, host, { type: "timeout" }, ctx);
    expect(s.phase).toBe("final");
    const hv = game.hostView(s, ctx);
    expect(hv.winner?.name).toBe("Cat");
    expect(hv.standings[0]!.playerId).toBe(order[2]);
    expect(() => game.handleAction(s, as("p2"), { type: "jump" }, ctx)).toThrow(/over/);
  });

  it("damages critters caught in a blast", () => {
    const terrain = Terrain.generate(99);
    const x = 180;
    let y = terrain.surfaceY(x) - CRITTER_RADIUS - 1;
    while (!terrain.supported(x, y)) y++;
    const victim = { id: "v", ownerId: "b", x, y, hp: 100, alive: true };
    const shooter = { id: "s", ownerId: "a", x: x + 300, y: 0, hp: 100, alive: true };
    // Blow the ground out from right under the victim, near the shore.
    const world = { terrain, critters: [victim, shooter], craters: [] as [number, number, number][], waterY: 672, wind: 0 };
    const r = simulateShot(world, { weapon: "rocket", shooter: { ...shooter, x: x + 15, y: y - 40 }, angle: -Math.PI / 2 - 0.3, power: 0.2 });
    expect(r.anim.explosions.length).toBeGreaterThan(0);
    expect(r.anim.damages.some((d) => d.id === "v")).toBe(true);
  });
});
