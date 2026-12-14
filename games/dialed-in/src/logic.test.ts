import { describe, expect, it } from "vitest";
import type { Actor, GameContext, Player } from "@letsgame/core";
import game, { pointsFor, type DialState } from "./logic";

function ctxFor(names: string[]): GameContext & { players: Player[] } {
  let seed = 42;
  const players = names.map((name, i) => ({ id: `p${i}`, name, connected: true, joinedAt: i }));
  return {
    players,
    vipId: players[0]?.id ?? null,
    // Deterministic PRNG so tests are stable.
    random: () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646,
    now: () => 0,
  };
}

const as = (id: string, isVip = false): Actor => ({ kind: "player", playerId: id, isVip });
const host: Actor = { kind: "host" };

function others(state: DialState, ctx: GameContext) {
  return ctx.players.filter((p) => p.id !== state.clueGiverId).map((p) => p.id);
}

describe("Dialed In", () => {
  it("scores by distance from the target", () => {
    expect(pointsFor(50, 50)).toBe(4);
    expect(pointsFor(53, 50)).toBe(4);
    expect(pointsFor(58, 50)).toBe(3);
    expect(pointsFor(36, 50)).toBe(2);
    expect(pointsFor(30, 50)).toBe(0);
  });

  it("plays a full round: clue, guesses, auto reveal, scoring", () => {
    const ctx = ctxFor(["Ann", "Bob", "Cat"]);
    const s = game.setup(ctx);
    expect(s.totalRounds).toBe(6); // small group plays two laps
    const giver = s.clueGiverId;
    const [g1, g2] = others(s, ctx) as [string, string];

    // Only the giver sees the target before the reveal.
    expect(game.playerView(s, giver, ctx).target).toBe(s.target);
    expect(game.playerView(s, g1, ctx).target).toBeNull();
    expect(game.hostView(s, ctx).target).toBeNull();

    expect(() => game.handleAction(s, as(g1), { type: "clue", clue: "x" }, ctx)).toThrow(/Only the clue giver/);
    game.handleAction(s, as(giver), { type: "clue", clue: "  lukewarm   tea " }, ctx);
    expect(s.phase).toBe("guess");
    expect(s.clue).toBe("lukewarm tea");

    game.handleAction(s, as(g1), { type: "lock", value: s.target }, ctx);
    expect(s.phase).toBe("guess");
    // Locked guesses stay hidden from the TV until the reveal.
    expect(game.hostView(s, ctx).guessers.find((g) => g.playerId === g1)).toMatchObject({ locked: true, value: null });

    game.handleAction(s, as(g2), { type: "lock", value: s.target > 50 ? 0 : 100 }, ctx);
    expect(s.phase).toBe("reveal");
    expect(s.scores[g1]).toBe(4);
    expect(s.scores[g2]).toBe(0);
    expect(s.scores[giver]).toBe(2); // average of 4 and 0
    expect(game.hostView(s, ctx).target).toBe(s.target);

    expect(() => game.handleAction(s, as(g1), { type: "next" }, ctx)).toThrow(/host or VIP/);
    game.handleAction(s, host, { type: "next" }, ctx);
    expect(s.round).toBe(2);
    expect(s.phase).toBe("clue");
    expect(s.clueGiverId).not.toBe(giver);
  });

  it("everyone gives a clue and the game ends with final scores", () => {
    const ctx = ctxFor(["Ann", "Bob", "Cat", "Dan", "Eve"]);
    const s = game.setup(ctx);
    expect(s.totalRounds).toBe(5);
    const givers = new Set<string>();
    while (s.phase !== "final") {
      givers.add(s.clueGiverId);
      game.handleAction(s, as(s.clueGiverId), { type: "clue", clue: "hmm" }, ctx);
      for (const id of others(s, ctx)) game.handleAction(s, as(id), { type: "lock", value: 50 }, ctx);
      game.handleAction(s, host, { type: "next" }, ctx);
    }
    expect(givers.size).toBe(5);
    expect(game.hostView(s, ctx).scores).toHaveLength(5);
  });

  it("does not wait for offline guessers, and skips a departed clue giver", () => {
    const ctx = ctxFor(["Ann", "Bob", "Cat"]);
    const s = game.setup(ctx);
    game.handleAction(s, as(s.clueGiverId), { type: "clue", clue: "hmm" }, ctx);
    const [g1, g2] = others(s, ctx) as [string, string];
    ctx.players.find((p) => p.id === g2)!.connected = false;
    game.handleAction(s, as(g1), { type: "lock", value: 10 }, ctx);
    expect(s.phase).toBe("reveal");

    game.handleAction(s, host, { type: "next" }, ctx);
    const leaving = ctx.players.find((p) => p.id === s.clueGiverId)!;
    ctx.players.splice(ctx.players.indexOf(leaving), 1);
    game.onPlayerLeave!(s, leaving, ctx);
    expect(s.round).toBe(3);
    expect(s.clueGiverId).not.toBe(leaving.id);
  });

  it("rejects junk actions", () => {
    const ctx = ctxFor(["Ann", "Bob"]);
    const s = game.setup(ctx);
    expect(() => game.handleAction(s, as("p0"), null as never, ctx)).toThrow();
    expect(() => game.handleAction(s, as("p0"), { type: "nope" } as never, ctx)).toThrow(/Unknown/);
    game.handleAction(s, as(s.clueGiverId), { type: "clue", clue: "hi" }, ctx);
    const g = others(s, ctx)[0]!;
    expect(() => game.handleAction(s, as(g), { type: "lock", value: "50" as never }, ctx)).toThrow(/Bad dial/);
  });
});
