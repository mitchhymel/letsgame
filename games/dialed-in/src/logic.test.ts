import { describe, expect, it } from "vitest";
import type { Actor, GameContext, Player } from "@letsgame/core";
import game, { pointsFor, ratingFor, scoreFor, STARTING_CARDS, type DialLobbyView, type DialState } from "./logic";
import { DECKS } from "./prompts";

function ctxFor(names: string[]): GameContext & { players: Player[] } {
  let seed = 42;
  const players = names.map((name, i) => ({ id: `p${i}`, name, connected: true, joinedAt: i }));
  return {
    players,
    vipId: players[0]?.id ?? null,
    // Deterministic PRNG so tests are stable.
    random: () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646,
    now: () => 0,
    roomData: {},
  };
}

const as = (id: string, isVip = false): Actor => ({ kind: "player", playerId: id, isVip });
const host: Actor = { kind: "host" };

function others(state: DialState, ctx: GameContext) {
  return ctx.players.filter((p) => p.id !== state.clueGiverId).map((p) => p.id);
}

/** Give a clue, set the shared needle, and have every guesser lock in. */
function playCard(s: DialState, ctx: GameContext, value: number) {
  game.handleAction(s, as(s.clueGiverId), { type: "clue", clue: "hmm" }, ctx);
  const gs = others(s, ctx);
  game.handleAction(s, as(gs[0]!), { type: "move", value }, ctx);
  for (const id of gs) game.handleAction(s, as(id), { type: "lock", value: s.needle }, ctx);
}

describe("Dialed In (co-op)", () => {
  it("scores by distance from the target; bullseye scores 3 and earns a bonus card", () => {
    expect(scoreFor(50, 50)).toEqual({ points: 3, bonusCard: true });
    expect(scoreFor(53, 50)).toEqual({ points: 3, bonusCard: true });
    expect(scoreFor(58, 50)).toEqual({ points: 3, bonusCard: false });
    expect(pointsFor(36, 50)).toBe(2);
    expect(pointsFor(30, 50)).toBe(0);
  });

  it("rates the final team score", () => {
    expect(ratingFor(0)).toBe("Are you sure it's plugged in?");
    expect(ratingFor(3)).toBe("Are you sure it's plugged in?");
    expect(ratingFor(4)).toBe("Try turning it off and back on again");
    expect(ratingFor(12)).toBe("Not bad! Not great, but not bad");
    expect(ratingFor(16)).toBe("You won!");
    expect(ratingFor(24)).toBe("Galaxy brain");
    expect(ratingFor(25)).toBe("Insane / Head exploding");
    expect(ratingFor(40)).toBe("Insane / Head exploding");
  });

  it("shares one needle that every guesser must agree on", () => {
    const ctx = ctxFor(["Ann", "Bob", "Cat"]);
    const s = game.setup(ctx);
    expect(s.totalRounds).toBe(STARTING_CARDS);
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

    // Any guesser moves the needle; everyone sees the same value.
    game.handleAction(s, as(g1), { type: "move", value: 20 }, ctx);
    expect(game.hostView(s, ctx).needle).toBe(20);
    expect(game.playerView(s, g2, ctx).needle).toBe(20);
    // The clue giver can't touch it.
    game.handleAction(s, as(giver), { type: "move", value: 90 }, ctx);
    expect(s.needle).toBe(20);

    game.handleAction(s, as(g1), { type: "lock", value: 20 }, ctx);
    expect(game.playerView(s, g1, ctx).iLocked).toBe(true);
    expect(s.phase).toBe("guess");

    // Moving it unlocks everyone.
    game.handleAction(s, as(g2), { type: "move", value: s.target }, ctx);
    expect(s.locked).toEqual([]);
    // A lock for a stale value is refused.
    expect(() => game.handleAction(s, as(g1), { type: "lock", value: 20 }, ctx)).toThrow(/needle just moved/);

    game.handleAction(s, as(g1), { type: "lock", value: s.target }, ctx);
    game.handleAction(s, as(g2), { type: "lock", value: s.target }, ctx);
    expect(s.phase).toBe("reveal");
    expect(s.score).toBe(3);
    expect(s.bullseye).toBe(true);
    expect(s.totalRounds).toBe(STARTING_CARDS + 1);
    expect(game.hostView(s, ctx).target).toBe(s.target);

    // Late drags after the reveal are ignored without an error.
    game.handleAction(s, as(g1), { type: "move", value: 0 }, ctx);
    expect(s.needle).toBe(s.target);

    expect(() => game.handleAction(s, as(g1), { type: "next" }, ctx)).toThrow(/host or VIP/);
    game.handleAction(s, host, { type: "next" }, ctx);
    expect(s.round).toBe(2);
    expect(s.phase).toBe("clue");
    expect(s.clueGiverId).not.toBe(giver);
    expect(s.needle).toBe(50);
  });

  it("plays 7 cards with a rotating clue giver and ends with a rating", () => {
    const ctx = ctxFor(["Ann", "Bob", "Cat"]);
    const s = game.setup(ctx);
    const givers: string[] = [];
    while (s.phase !== "final") {
      givers.push(s.clueGiverId);
      // Always miss, so no bonus cards.
      playCard(s, ctx, s.target > 50 ? 0 : 100);
      game.handleAction(s, host, { type: "next" }, ctx);
    }
    expect(givers).toHaveLength(7);
    expect(new Set(givers).size).toBe(3);
    for (let i = 1; i < givers.length; i++) expect(givers[i]).not.toBe(givers[i - 1]);
    expect(game.hostView(s, ctx)).toMatchObject({ score: 0, rating: "Are you sure it's plugged in?" });
  });

  it("keeps adding cards while the team hits bullseyes", () => {
    const ctx = ctxFor(["Ann", "Bob"]);
    const s = game.setup(ctx);
    let cards = 0;
    while (s.phase !== "final") {
      cards++;
      // Bullseye on the first 3 cards, then a 2-pointer.
      playCard(s, ctx, cards <= 3 ? s.target : s.target + (s.target > 50 ? -12 : 12));
      game.handleAction(s, host, { type: "next" }, ctx);
    }
    expect(cards).toBe(10);
    expect(s.score).toBe(3 * 3 + 7 * 2);
    expect(game.playerView(s, "p0", ctx).rating).toBe("Galaxy brain");
  });

  it("does not wait for offline guessers, and skips a departed clue giver", () => {
    const ctx = ctxFor(["Ann", "Bob", "Cat"]);
    const s = game.setup(ctx);
    game.handleAction(s, as(s.clueGiverId), { type: "clue", clue: "hmm" }, ctx);
    const [g1, g2] = others(s, ctx) as [string, string];
    ctx.players.find((p) => p.id === g2)!.connected = false;
    game.handleAction(s, as(g1), { type: "lock", value: s.needle }, ctx);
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
    expect(() => game.handleAction(s, as(g), { type: "move", value: "50" as never }, ctx)).toThrow(/Bad dial/);
    expect(() => game.handleAction(s, as("stranger"), { type: "lock", value: s.needle }, ctx)).toThrow(/Only guessers/);
  });

  it("adds custom spectrums in the lobby, kept in room data", () => {
    const ctx = ctxFor(["Ann", "Bob", "Cat"]);
    const lobby = (a: unknown, who: Actor = as("p1")) => game.handleLobbyAction!(who, a, ctx);
    lobby({ type: "addSpectrum", left: "  Soggy ", right: "Crispy" });
    expect(() => lobby({ type: "addSpectrum", left: "soggy", right: "CRISPY" })).toThrow(/already/);
    expect(() => lobby({ type: "addSpectrum", left: "Cold", right: "Hot" })).toThrow(/already/);
    expect(() => lobby({ type: "addSpectrum", left: "", right: "x" })).toThrow(/both/);
    expect(() => lobby({ type: "addSpectrum", left: "a", right: "b" }, host)).toThrow(/phone/);

    const view = (viewer: Parameters<NonNullable<typeof game.lobbyView>>[1]) => game.lobbyView!(ctx, viewer) as DialLobbyView;
    lobby({ type: "addSpectrum", left: "Wobbly", right: "Sturdy" }, as("p2"));
    lobby({ type: "addSpectrum", left: "Fizzy", right: "Flat" }, as("p2"));

    // Only the person who added a spectrum sees its words; everyone else sees counts.
    const bob = view({ role: "player", playerId: "p1", isVip: false });
    expect(bob.mine).toEqual([{ id: "1", left: "Soggy", right: "Crispy" }]);
    expect(bob.customCount).toBe(3);
    expect(bob.byPlayer).toEqual([{ name: "Cat", count: 2 }]);
    const ann = view({ role: "player", playerId: "p0", isVip: true });
    expect(ann.mine).toEqual([]);
    expect(ann.byPlayer).toEqual([{ name: "Bob", count: 1 }, { name: "Cat", count: 2 }]);
    const tv = view({ role: "host" });
    expect(tv.mine).toEqual([]);
    expect(tv.customCount).toBe(3);
    expect(JSON.stringify([ann, tv])).not.toMatch(/Soggy|Crispy|Wobbly|Sturdy|Fizzy|Flat/);

    expect(() => lobby({ type: "removeSpectrum", id: "1" }, as("p2"))).toThrow(/Only the person/);
    expect(() => lobby({ type: "removeSpectrum", id: "1" }, host)).toThrow(/Only the person/);
    lobby({ type: "removeSpectrum", id: "1" }, as("p1"));
    expect(view({ role: "host" }).customCount).toBe(2);
  });

  it("favours custom spectrums and never repeats one until the deck runs out, across games", () => {
    const ctx = ctxFor(["Ann", "Bob"]);
    for (let i = 0; i < 5; i++) game.handleLobbyAction!(as("p0"), { type: "addSpectrum", left: `L${i}`, right: `R${i}` }, ctx);
    const deckSize = DECKS[0]!.spectrums.length + 5;
    const seen: string[] = [];
    // Play several games in the same room (same roomData).
    while (seen.length < deckSize) {
      const s = game.setup(ctx);
      seen.push(`${s.spectrum.left}|${s.spectrum.right}`);
      while (s.phase !== "final") {
        game.handleAction(s, host, { type: "skip" }, ctx);
        if ((s.phase as string) !== "final") seen.push(`${s.spectrum.left}|${s.spectrum.right}`);
      }
    }
    const firstDeck = seen.slice(0, deckSize);
    expect(new Set(firstDeck).size).toBe(deckSize);
    // Custom ones (weight 3) should mostly come up early.
    const customPositions = firstDeck.map((k, i) => (/^L\d\|/.test(k) ? i : -1)).filter((i) => i >= 0);
    expect(customPositions.reduce((a, b) => a + b, 0) / customPositions.length).toBeLessThan(deckSize / 2);
  });

  it("lets the host or VIP pick the room's deck, and custom spectrums join it", () => {
    const ctx = ctxFor(["Ann", "Bob"]);
    const view = (viewer: Parameters<NonNullable<typeof game.lobbyView>>[1]) => game.lobbyView!(ctx, viewer) as DialLobbyView;
    const v = view({ role: "host" });
    expect(v.deckId).toBe("official");
    expect(v.decks).toEqual([{ id: "official", name: "Official", count: DECKS[0]!.spectrums.length }]);
    expect(v.canPickDeck).toBe(true);
    expect(view({ role: "player", playerId: "p0", isVip: true }).canPickDeck).toBe(true);
    expect(view({ role: "player", playerId: "p1", isVip: false }).canPickDeck).toBe(false);

    expect(() => game.handleLobbyAction!(as("p1"), { type: "selectDeck", deckId: "official" }, ctx)).toThrow(/host or VIP/);
    expect(() => game.handleLobbyAction!(host, { type: "selectDeck", deckId: "nope" }, ctx)).toThrow(/Unknown deck/);
    game.handleLobbyAction!(as("p0", true), { type: "selectDeck", deckId: "official" }, ctx);

    game.handleLobbyAction!(as("p1"), { type: "addSpectrum", left: "Soggy", right: "Crispy" }, ctx);
    const pool = new Set([...DECKS[0]!.spectrums, { left: "Soggy", right: "Crispy" }].map((sp) => `${sp.left}|${sp.right}`));
    const s = game.setup(ctx);
    expect(pool.has(`${s.spectrum.left}|${s.spectrum.right}`)).toBe(true);
  });

  it("has a clean Official deck", () => {
    const official = DECKS.find((d) => d.id === "official")!;
    expect(official.name).toBe("Official");
    expect(official.spectrums.length).toBeGreaterThan(150);
    const keys = official.spectrums.map((sp) => `${sp.left.toLowerCase()}|${sp.right.toLowerCase()}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const sp of official.spectrums) {
      expect(sp.left).toBe(sp.left.trim());
      expect(sp.right).toBe(sp.right.trim());
      expect(sp.left && sp.right).toBeTruthy();
    }
  });
});
