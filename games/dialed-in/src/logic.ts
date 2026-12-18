import { GameError, defineGame, type Actor, type GameContext, type Player, type Viewer } from "@letsgame/core";
import { DECKS, deckById, type Spectrum } from "./prompts.js";

/**
 * Dialed In: a cooperative spectrum guessing game.
 *
 * The whole room is one team. Each card, one player is the clue giver: they see
 * a secret target on a dial between two opposites (e.g. Cold ... Hot) and type
 * a one-line clue. Everyone else shares ONE needle: any guesser can move it,
 * every phone and the TV show it live, and the card is revealed once every
 * guesser has locked in on the same spot. Moving the needle clears all locks,
 * so the team has to agree.
 *
 * The game starts with 7 cards. A bullseye scores 3 and adds a bonus card.
 * At the end the team's total is given a rating.
 *
 * Before starting, the host or VIP picks a deck of spectrums for the room.
 * In the lobby, players can add their own spectrums, which join whichever
 * deck is picked. Only the person who added one sees its words; everyone else
 * (and the TV) just sees how many each player added, so they're a surprise
 * when drawn. They are kept for the
 * rest of the room's life and come up more often than the built-in ones. No
 * spectrum repeats within a room until every one has been played.
 */

export const DIAL_MAX = 100;
export const STARTING_CARDS = 7;
/** Scoring bands: distance from target -> points. Checked in order. */
export const BANDS = [
  { within: 3, points: 3, bonusCard: true },
  { within: 8, points: 3, bonusCard: false },
  { within: 14, points: 2, bonusCard: false },
] as const;
export const MAX_CLUE_LENGTH = 60;
const REROLLS_PER_ROUND = 1;
export const MAX_SIDE_LENGTH = 24;
export const MAX_CUSTOM_SPECTRUMS = 100;
/** A custom spectrum is this many times likelier to be drawn than a built-in one. */
export const CUSTOM_WEIGHT = 3;

/** End-of-game team ratings, from the lowest score up. */
export const RATINGS = [
  { min: 0, title: "Are you sure it's plugged in?" },
  { min: 4, title: "Try turning it off and back on again" },
  { min: 7, title: "Blow into the bottom of the device" },
  { min: 10, title: "Not bad! Not great, but not bad" },
  { min: 13, title: "So close" },
  { min: 16, title: "You won!" },
  { min: 19, title: "You're on the same... wavelength" },
  { min: 22, title: "Galaxy brain" },
  { min: 25, title: "Insane / Head exploding" },
] as const;

export function ratingFor(score: number): string {
  let title: string = RATINGS[0].title;
  for (const r of RATINGS) if (score >= r.min) title = r.title;
  return title;
}

export type Phase = "clue" | "guess" | "reveal" | "final";

export interface DialState {
  phase: Phase;
  /** 1-based card number. */
  round: number;
  /** STARTING_CARDS plus one per bullseye. */
  totalRounds: number;
  /** Clue-giver rotation. */
  order: string[];
  clueGiverId: string;
  spectrum: Spectrum;
  target: number;
  clue: string | null;
  rerollsLeft: number;
  /** The one shared needle. */
  needle: number;
  /** Guessers who agree with the current needle. Cleared whenever it moves. */
  locked: string[];
  /** Team total. */
  score: number;
  /** Set at the reveal. */
  roundPoints: number | null;
  bullseye: boolean;
  bullseyes: number;
}

export interface CustomSpectrum extends Spectrum {
  id: string;
  byId: string;
  byName: string;
}

/** Kept in ctx.roomData, so it outlives a single game. */
interface DialRoomData {
  /** The deck this room plays with. Defaults to DEFAULT_DECK_ID. */
  deckId?: string;
  custom?: CustomSpectrum[];
  /** Keys of spectrums already played in this room. */
  used?: string[];
  nextId?: number;
}

export type DialLobbyAction =
  | { type: "addSpectrum"; left: string; right: string }
  | { type: "removeSpectrum"; id: string }
  | { type: "selectDeck"; deckId: string };

export interface DialLobbyView {
  /** The viewer's own custom spectrums. Nobody else gets to see the words. */
  mine: { id: string; left: string; right: string }[];
  /** How many custom spectrums everyone has added, the viewer's own included. */
  customCount: number;
  /** How many each other player has added (everyone, on the TV), so the words stay a surprise. */
  byPlayer: { name: string; count: number }[];
  /** Every deck the room can pick from. */
  decks: { id: string; name: string; count: number }[];
  /** The room's current deck. */
  deckId: string;
  /** Whether this viewer may change the deck (the TV or the VIP). */
  canPickDeck: boolean;
  /** Spectrums in the current deck, not counting custom ones. */
  builtInCount: number;
  /** How many of the whole pool have been played since the last reshuffle. */
  usedCount: number;
}

export type DialAction =
  | { type: "clue"; clue: string }
  | { type: "reroll" }
  | { type: "move"; value: number }
  | { type: "lock"; value: number }
  | { type: "unlock" }
  | { type: "reveal" }
  | { type: "next" }
  | { type: "skip" };

export interface DialHostView {
  phase: Phase;
  round: number;
  totalRounds: number;
  spectrum: Spectrum;
  clue: string | null;
  clueGiver: { id: string; name: string };
  /** Only once revealed. */
  target: number | null;
  needle: number;
  guessers: { playerId: string; name: string; locked: boolean }[];
  score: number;
  roundPoints: number | null;
  bullseye: boolean;
  bullseyes: number;
  /** Only at the end. */
  rating: string | null;
}

export interface DialPlayerView {
  phase: Phase;
  round: number;
  totalRounds: number;
  role: "clueGiver" | "guesser" | "spectator";
  spectrum: Spectrum;
  clue: string | null;
  clueGiverName: string;
  /** The clue giver always sees it; everyone sees it after the reveal. */
  target: number | null;
  rerollsLeft: number;
  needle: number;
  iLocked: boolean;
  lockedCount: number;
  guesserCount: number;
  score: number;
  roundPoints: number | null;
  bullseye: boolean;
  rating: string | null;
}

export function scoreFor(guess: number, target: number): { points: number; bonusCard: boolean } {
  const d = Math.abs(guess - target);
  const band = BANDS.find((b) => d <= b.within);
  return { points: band?.points ?? 0, bonusCard: band?.bonusCard ?? false };
}

export function pointsFor(guess: number, target: number): number {
  return scoreFor(guess, target).points;
}

function shuffle<T>(items: T[], random: () => number): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

function roomData(ctx: GameContext): DialRoomData {
  return ctx.roomData as DialRoomData;
}

const keyOf = (sp: Spectrum) => `${sp.left.toLowerCase()}|${sp.right.toLowerCase()}`;

/**
 * Draw a spectrum nobody in this room has played yet, weighted towards the
 * custom ones. Once the whole pool is used up it starts over.
 */
function pickSpectrum(ctx: GameContext): Spectrum {
  const data = roomData(ctx);
  data.used ??= [];
  const pool: { spectrum: Spectrum; weight: number }[] = [
    ...deckById(data.deckId).spectrums.map((spectrum) => ({ spectrum, weight: 1 })),
    ...(data.custom ?? []).map(({ left, right }) => ({ spectrum: { left, right }, weight: CUSTOM_WEIGHT })),
  ];
  let unused = pool.filter((p) => !data.used!.includes(keyOf(p.spectrum)));
  if (unused.length === 0) {
    data.used = [];
    unused = pool;
  }
  let roll = ctx.random() * unused.reduce((sum, p) => sum + p.weight, 0);
  let pick = unused[unused.length - 1]!;
  for (const p of unused) {
    roll -= p.weight;
    if (roll < 0) {
      pick = p;
      break;
    }
  }
  data.used.push(keyOf(pick.spectrum));
  return pick.spectrum;
}

function cleanSide(v: unknown): string {
  return typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, MAX_SIDE_LENGTH) : "";
}

/** Keep targets off the very edges so there is always room either side. */
function pickTarget(random: () => number): number {
  return 5 + Math.floor(random() * 91);
}

function startRound(state: DialState, ctx: GameContext): void {
  const present = new Set(ctx.players.map((p) => p.id));
  state.order = state.order.filter((id) => present.has(id));
  // Prefer a connected clue giver; skip anyone whose phone is off.
  const connected = new Set(ctx.players.filter((p) => p.connected).map((p) => p.id));
  const giverIdx = (state.round - 1) % state.order.length;
  let giver = state.order[giverIdx]!;
  for (let i = 0; i < state.order.length; i++) {
    const candidate = state.order[(giverIdx + i) % state.order.length]!;
    if (connected.has(candidate)) {
      giver = candidate;
      break;
    }
  }
  state.phase = "clue";
  state.clueGiverId = giver;
  state.spectrum = pickSpectrum(ctx);
  state.target = pickTarget(ctx.random);
  state.clue = null;
  state.rerollsLeft = REROLLS_PER_ROUND;
  state.needle = DIAL_MAX / 2;
  state.locked = [];
  state.roundPoints = null;
  state.bullseye = false;
}

function guessers(state: DialState, ctx: GameContext): readonly Player[] {
  return ctx.players.filter((p) => p.id !== state.clueGiverId);
}

/**
 * Reveal once every connected guesser has locked in. A phone that is offline
 * when the last lock arrives is not waited for; a phone that drops mid-round
 * (often just a refresh) does not trigger a reveal by itself. The host or VIP
 * can always force the reveal.
 */
function revealIfEveryoneLocked(state: DialState, ctx: GameContext): void {
  if (state.phase !== "guess") return;
  const waiting = guessers(state, ctx).filter((p) => p.connected && !state.locked.includes(p.id));
  if (waiting.length === 0 && state.locked.length > 0) reveal(state);
}

function reveal(state: DialState): void {
  const { points, bonusCard } = scoreFor(state.needle, state.target);
  state.score += points;
  state.roundPoints = points;
  state.bullseye = bonusCard;
  if (bonusCard) {
    state.bullseyes += 1;
    state.totalRounds += 1;
  }
  state.phase = "reveal";
}

function advance(state: DialState, ctx: GameContext): void {
  if (state.round >= state.totalRounds) {
    state.phase = "final";
    return;
  }
  state.round += 1;
  startRound(state, ctx);
}

function nameOf(ctx: GameContext, id: string): string {
  return ctx.players.find((p) => p.id === id)?.name ?? "Someone";
}

function requireController(actor: Actor): void {
  if (actor.kind === "player" && !actor.isVip) throw new GameError("Only the host or VIP can do that");
}

function requireNumber(v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new GameError("Bad dial value");
  return Math.max(0, Math.min(DIAL_MAX, Math.round(v)));
}

export default defineGame<DialState, DialAction, DialHostView, DialPlayerView>({
  meta: {
    id: "dialed-in",
    name: "Dialed In",
    description: "Play as one team. One player sees a secret spot between two opposites and gives a clue; everyone else agrees on one shared guess.",
    minPlayers: 2,
    maxPlayers: 16,
  },

  setup(ctx) {
    const order = shuffle(
      ctx.players.map((p) => p.id),
      ctx.random,
    );
    const state: DialState = {
      phase: "clue",
      round: 1,
      totalRounds: STARTING_CARDS,
      order,
      clueGiverId: order[0]!,
      spectrum: { left: "", right: "" },
      target: 50,
      clue: null,
      rerollsLeft: REROLLS_PER_ROUND,
      needle: DIAL_MAX / 2,
      locked: [],
      score: 0,
      roundPoints: null,
      bullseye: false,
      bullseyes: 0,
    };
    startRound(state, ctx);
    return state;
  },

  handleAction(state, actor, action, ctx) {
    if (!action || typeof action !== "object") throw new GameError("Bad action");
    const playerId = actor.kind === "player" ? actor.playerId : null;
    const isGiver = playerId === state.clueGiverId;
    const isGuesser = !!playerId && !isGiver && ctx.players.some((p) => p.id === playerId);

    switch (action.type) {
      case "clue": {
        if (state.phase !== "clue") throw new GameError("It's not time for a clue");
        if (!isGiver) throw new GameError("Only the clue giver can give the clue");
        const clue = typeof action.clue === "string" ? action.clue.replace(/\s+/g, " ").trim().slice(0, MAX_CLUE_LENGTH) : "";
        if (!clue) throw new GameError("Type a clue");
        state.clue = clue;
        state.phase = "guess";
        return;
      }
      case "reroll": {
        if (state.phase !== "clue" || !isGiver) throw new GameError("You can't swap the card now");
        if (state.rerollsLeft <= 0) throw new GameError("No swaps left this round");
        state.rerollsLeft -= 1;
        state.spectrum = pickSpectrum(ctx);
        state.target = pickTarget(ctx.random);
        return;
      }
      case "move": {
        const value = requireNumber(action.value);
        // Drags still in flight after the reveal are dropped quietly.
        if (state.phase !== "guess" || !isGuesser) return;
        if (value === state.needle) return;
        state.needle = value;
        state.locked = [];
        return;
      }
      case "lock": {
        if (state.phase !== "guess") throw new GameError("It's not time to guess");
        if (!isGuesser) throw new GameError("Only guessers can lock in");
        // Someone else may have moved the needle since this phone last saw it.
        if (requireNumber(action.value) !== state.needle) throw new GameError("The needle just moved. Check it and lock in again.");
        if (!state.locked.includes(playerId!)) state.locked.push(playerId!);
        revealIfEveryoneLocked(state, ctx);
        return;
      }
      case "unlock": {
        if (state.phase !== "guess" || !playerId) throw new GameError("Too late to change");
        state.locked = state.locked.filter((id) => id !== playerId);
        return;
      }
      case "reveal": {
        requireController(actor);
        if (state.phase !== "guess") throw new GameError("Nothing to reveal yet");
        reveal(state);
        return;
      }
      case "next": {
        requireController(actor);
        if (state.phase !== "reveal") throw new GameError("Finish this round first");
        advance(state, ctx);
        return;
      }
      case "skip": {
        // Escape hatch when the clue giver wandered off. The card is used up.
        requireController(actor);
        if (state.phase !== "clue" && state.phase !== "guess") throw new GameError("Nothing to skip");
        advance(state, ctx);
        return;
      }
      default:
        throw new GameError("Unknown action");
    }
  },

  hostView(state, ctx) {
    const revealed = state.phase === "reveal" || state.phase === "final";
    return {
      phase: state.phase,
      round: state.round,
      totalRounds: state.totalRounds,
      spectrum: state.spectrum,
      clue: state.clue,
      clueGiver: { id: state.clueGiverId, name: nameOf(ctx, state.clueGiverId) },
      target: revealed ? state.target : null,
      needle: state.needle,
      guessers: guessers(state, ctx).map((p) => ({ playerId: p.id, name: p.name, locked: state.locked.includes(p.id) })),
      score: state.score,
      roundPoints: state.roundPoints,
      bullseye: state.bullseye,
      bullseyes: state.bullseyes,
      rating: state.phase === "final" ? ratingFor(state.score) : null,
    };
  },

  playerView(state, playerId, ctx) {
    const revealed = state.phase === "reveal" || state.phase === "final";
    const isGiver = playerId === state.clueGiverId;
    const inGame = ctx.players.some((p) => p.id === playerId);
    const gs = guessers(state, ctx);
    return {
      phase: state.phase,
      round: state.round,
      totalRounds: state.totalRounds,
      role: isGiver ? "clueGiver" : inGame ? "guesser" : "spectator",
      spectrum: state.spectrum,
      clue: state.clue,
      clueGiverName: nameOf(ctx, state.clueGiverId),
      target: isGiver || revealed ? state.target : null,
      rerollsLeft: isGiver ? state.rerollsLeft : 0,
      needle: state.needle,
      iLocked: state.locked.includes(playerId),
      lockedCount: gs.filter((p) => state.locked.includes(p.id)).length,
      guesserCount: gs.length,
      score: state.score,
      roundPoints: state.roundPoints,
      bullseye: state.bullseye,
      rating: state.phase === "final" ? ratingFor(state.score) : null,
    };
  },

  handleLobbyAction(actor, raw, ctx) {
    const action = raw as DialLobbyAction;
    if (!action || typeof action !== "object") throw new GameError("Bad action");
    const data = roomData(ctx);
    data.custom ??= [];
    switch (action.type) {
      case "addSpectrum": {
        if (actor.kind !== "player") throw new GameError("Add spectrums from a phone");
        const left = cleanSide(action.left);
        const right = cleanSide(action.right);
        if (!left || !right) throw new GameError("Fill in both ends");
        if (left.toLowerCase() === right.toLowerCase()) throw new GameError("The two ends need to be different");
        if (data.custom.length >= MAX_CUSTOM_SPECTRUMS) throw new GameError("That's plenty of custom spectrums!");
        const spectrum = { left, right };
        const key = keyOf(spectrum);
        if (deckById(data.deckId).spectrums.some((s) => keyOf(s) === key) || data.custom.some((s) => keyOf(s) === key)) {
          throw new GameError("That one's already in the deck");
        }
        data.nextId = (data.nextId ?? 0) + 1;
        data.custom.push({ ...spectrum, id: String(data.nextId), byId: actor.playerId, byName: nameOf(ctx, actor.playerId) });
        return;
      }
      case "removeSpectrum": {
        const target = data.custom.find((s) => s.id === action.id);
        if (!target) return;
        if (actor.kind !== "player" || actor.playerId !== target.byId) throw new GameError("Only the person who added it can remove it");
        data.custom = data.custom.filter((s) => s !== target);
        return;
      }
      case "selectDeck": {
        requireController(actor);
        if (!DECKS.some((d) => d.id === action.deckId)) throw new GameError("Unknown deck");
        data.deckId = action.deckId;
        return;
      }
      default:
        throw new GameError("Unknown action");
    }
  },

  lobbyView(ctx, viewer: Viewer): DialLobbyView {
    const data = roomData(ctx);
    const custom = data.custom ?? [];
    const meId = viewer.role === "player" ? viewer.playerId : undefined;
    const counts = new Map<string, { name: string; count: number }>();
    for (const s of custom) {
      if (s.byId === meId) continue;
      const entry = counts.get(s.byId) ?? { name: s.byName, count: 0 };
      entry.count++;
      counts.set(s.byId, entry);
    }
    const deck = deckById(data.deckId);
    const poolKeys = new Set([...deck.spectrums, ...custom].map(keyOf));
    return {
      mine: custom.filter((s) => s.byId === meId).map(({ id, left, right }) => ({ id, left, right })),
      customCount: custom.length,
      byPlayer: [...counts.values()],
      decks: DECKS.map((d) => ({ id: d.id, name: d.name, count: d.spectrums.length })),
      deckId: deck.id,
      canPickDeck: viewer.role === "host" || viewer.isVip,
      builtInCount: deck.spectrums.length,
      usedCount: (data.used ?? []).filter((k) => poolKeys.has(k)).length,
    };
  },

  onPlayerJoin(state, player) {
    if (!state.order.includes(player.id)) state.order.push(player.id);
  },

  onPlayerLeave(state, player, ctx) {
    state.locked = state.locked.filter((id) => id !== player.id);
    state.order = state.order.filter((id) => id !== player.id);
    if (state.order.length === 0) {
      state.phase = "final";
      return;
    }
    if (player.id === state.clueGiverId && (state.phase === "clue" || state.phase === "guess")) {
      advance(state, ctx);
      return;
    }
    revealIfEveryoneLocked(state, ctx);
  },

});
