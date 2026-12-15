import { GameError, defineGame, type Actor, type GameContext, type Player } from "@letsgame/core";
import { SPECTRUMS, type Spectrum } from "./prompts.js";

/**
 * Dialed In: a spectrum guessing game.
 *
 * Each round one player is the clue giver. They see a secret target on a dial
 * between two opposites (e.g. Cold ... Hot) and type a one-line clue. Everyone
 * else turns their own dial to where they think the target is. Closer guesses
 * score more, and the clue giver earns the average of the guessers' points.
 */

export const DIAL_MAX = 100;
/** Scoring bands: distance from target -> points. Checked in order. */
export const BANDS = [
  { within: 3, points: 4 },
  { within: 8, points: 3 },
  { within: 14, points: 2 },
] as const;
export const MAX_CLUE_LENGTH = 60;
const REROLLS_PER_ROUND = 1;

export type Phase = "clue" | "guess" | "reveal" | "final";

export interface DialState {
  phase: Phase;
  round: number;
  totalRounds: number;
  /** Clue-giver rotation. */
  order: string[];
  clueGiverId: string;
  spectrum: Spectrum;
  target: number;
  clue: string | null;
  rerollsLeft: number;
  guesses: Record<string, number>;
  scores: Record<string, number>;
  roundPoints: Record<string, number>;
  usedSpectrums: number[];
}

export type DialAction =
  | { type: "clue"; clue: string }
  | { type: "reroll" }
  | { type: "lock"; value: number }
  | { type: "unlock" }
  | { type: "reveal" }
  | { type: "next" }
  | { type: "skip" };

export interface ScoreRow {
  playerId: string;
  name: string;
  score: number;
}

export interface DialHostView {
  phase: Phase;
  round: number;
  totalRounds: number;
  spectrum: Spectrum;
  clue: string | null;
  clueGiver: { id: string; name: string };
  /** Only once revealed. */
  target: number | null;
  /** Who still owes a guess, and who has locked in. Values only once revealed. */
  guessers: { playerId: string; name: string; locked: boolean; value: number | null; points: number | null }[];
  clueGiverPoints: number | null;
  scores: ScoreRow[];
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
  myGuess: number | null;
  myRoundPoints: number | null;
  lockedCount: number;
  guesserCount: number;
  scores: ScoreRow[];
}

export function pointsFor(guess: number, target: number): number {
  const d = Math.abs(guess - target);
  return BANDS.find((b) => d <= b.within)?.points ?? 0;
}

function shuffle<T>(items: T[], random: () => number): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

function pickSpectrum(state: Pick<DialState, "usedSpectrums">, random: () => number): Spectrum {
  let unused = SPECTRUMS.map((_, i) => i).filter((i) => !state.usedSpectrums.includes(i));
  if (unused.length === 0) {
    state.usedSpectrums = [];
    unused = SPECTRUMS.map((_, i) => i);
  }
  const idx = unused[Math.floor(random() * unused.length)]!;
  state.usedSpectrums.push(idx);
  return SPECTRUMS[idx]!;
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
  state.spectrum = pickSpectrum(state, ctx.random);
  state.target = pickTarget(ctx.random);
  state.clue = null;
  state.rerollsLeft = REROLLS_PER_ROUND;
  state.guesses = {};
  state.roundPoints = {};
}

function guessers(state: DialState, ctx: GameContext): readonly Player[] {
  return ctx.players.filter((p) => p.id !== state.clueGiverId);
}

/**
 * Reveal once every connected guesser has locked in. A phone that is offline
 * when the last guess arrives is not waited for; a phone that drops mid-round
 * (often just a refresh) does not trigger a reveal by itself. The host or VIP
 * can always force the reveal.
 */
function revealIfEveryoneLocked(state: DialState, ctx: GameContext): void {
  if (state.phase !== "guess") return;
  const waiting = guessers(state, ctx).filter((p) => p.connected && state.guesses[p.id] === undefined);
  const anyLocked = Object.keys(state.guesses).length > 0;
  if (waiting.length === 0 && anyLocked) reveal(state, ctx);
}

function reveal(state: DialState, ctx: GameContext): void {
  const points: Record<string, number> = {};
  const earned: number[] = [];
  for (const p of guessers(state, ctx)) {
    const g = state.guesses[p.id];
    if (g === undefined) continue;
    const pts = pointsFor(g, state.target);
    points[p.id] = pts;
    earned.push(pts);
  }
  points[state.clueGiverId] = earned.length ? Math.round(earned.reduce((a, b) => a + b, 0) / earned.length) : 0;
  for (const [id, pts] of Object.entries(points)) state.scores[id] = (state.scores[id] ?? 0) + pts;
  state.roundPoints = points;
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

function scoreRows(state: DialState, ctx: GameContext): ScoreRow[] {
  return ctx.players
    .map((p) => ({ playerId: p.id, name: p.name, score: state.scores[p.id] ?? 0 }))
    .sort((a, b) => b.score - a.score);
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
    description: "One player sees a secret spot between two opposites and gives a clue. Everyone else dials in their guess.",
    minPlayers: 2,
    maxPlayers: 16,
  },

  setup(ctx) {
    const order = shuffle(
      ctx.players.map((p) => p.id),
      ctx.random,
    );
    // Small groups go around twice so everyone gets a couple of turns.
    const laps = order.length <= 4 ? 2 : 1;
    const state: DialState = {
      phase: "clue",
      round: 1,
      totalRounds: order.length * laps,
      order,
      clueGiverId: order[0]!,
      spectrum: SPECTRUMS[0]!,
      target: 50,
      clue: null,
      rerollsLeft: REROLLS_PER_ROUND,
      guesses: {},
      scores: Object.fromEntries(order.map((id) => [id, 0])),
      roundPoints: {},
      usedSpectrums: [],
    };
    startRound(state, ctx);
    return state;
  },

  handleAction(state, actor, action, ctx) {
    if (!action || typeof action !== "object") throw new GameError("Bad action");
    const playerId = actor.kind === "player" ? actor.playerId : null;
    const isGiver = playerId === state.clueGiverId;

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
        state.spectrum = pickSpectrum(state, ctx.random);
        state.target = pickTarget(ctx.random);
        return;
      }
      case "lock": {
        if (state.phase !== "guess") throw new GameError("It's not time to guess");
        if (!playerId || isGiver) throw new GameError("Only guessers can lock in");
        state.guesses[playerId] = requireNumber(action.value);
        revealIfEveryoneLocked(state, ctx);
        return;
      }
      case "unlock": {
        if (state.phase !== "guess" || !playerId) throw new GameError("Too late to change");
        delete state.guesses[playerId];
        return;
      }
      case "reveal": {
        requireController(actor);
        if (state.phase !== "guess") throw new GameError("Nothing to reveal yet");
        reveal(state, ctx);
        return;
      }
      case "next": {
        requireController(actor);
        if (state.phase !== "reveal") throw new GameError("Finish this round first");
        advance(state, ctx);
        return;
      }
      case "skip": {
        // Escape hatch when the clue giver wandered off.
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
      guessers: guessers(state, ctx).map((p) => {
        const g = state.guesses[p.id];
        return {
          playerId: p.id,
          name: p.name,
          locked: g !== undefined,
          value: revealed && g !== undefined ? g : null,
          points: revealed ? (state.roundPoints[p.id] ?? null) : null,
        };
      }),
      clueGiverPoints: revealed ? (state.roundPoints[state.clueGiverId] ?? 0) : null,
      scores: scoreRows(state, ctx),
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
      myGuess: state.guesses[playerId] ?? null,
      myRoundPoints: revealed ? (state.roundPoints[playerId] ?? null) : null,
      lockedCount: gs.filter((p) => state.guesses[p.id] !== undefined).length,
      guesserCount: gs.length,
      scores: scoreRows(state, ctx),
    };
  },

  onPlayerJoin(state, player) {
    state.scores[player.id] ??= 0;
    if (!state.order.includes(player.id)) state.order.push(player.id);
  },

  onPlayerLeave(state, player, ctx) {
    delete state.guesses[player.id];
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
