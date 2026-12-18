import type { Viewer } from "./protocol.js";

/**
 * The contract every game implements. The framework owns rooms, players,
 * joining, reconnects and the lobby; a game only owns its own state.
 *
 * Game logic runs ONLY on the server. Clients never see the raw state, only
 * the views the game derives from it (hostView for the TV, playerView for each
 * phone), so hidden information stays hidden.
 */

export interface Player {
  id: string;
  name: string;
  connected: boolean;
  joinedAt: number;
}

export interface GameMeta {
  id: string;
  name: string;
  description: string;
  minPlayers: number;
  maxPlayers: number;
}

export interface GameContext {
  /** Everyone currently in the room, in join order. */
  players: readonly Player[];
  /** Earliest-joined player; usually the one driving the game from a phone. */
  vipId: string | null;
  random(): number;
  now(): number;
  /**
   * This game's own data for this room. It starts as {} and survives
   * restarts and trips back to the lobby, so it suits things like custom
   * content or "don't repeat what we've already seen". It goes when the room
   * closes. Mutate it in place; it never reaches clients directly.
   */
  roomData: Record<string, unknown>;
}

/** Who sent an action: the TV, or one of the players' phones. */
export type Actor =
  | { kind: "host" }
  | { kind: "player"; playerId: string; isVip: boolean };

/**
 * Throw this from handleAction to reject an action. The message is shown to
 * the sender only and the state is left unchanged.
 */
export class GameError extends Error {}

export interface GameModule<State = unknown, Action = unknown, HostView = unknown, PlayerView = unknown> {
  meta: GameMeta;
  /** Build the initial state when the game starts. */
  setup(ctx: GameContext): State;
  /**
   * Apply an action. Mutate `state` in place. Throw GameError to reject.
   * The action arrives straight off the network, so validate it.
   */
  handleAction(state: State, actor: Actor, action: Action, ctx: GameContext): void;
  /** What the shared TV screen shows. */
  hostView(state: State, ctx: GameContext): HostView;
  /** What one player's phone shows. Never leak other players' secrets here. */
  playerView(state: State, playerId: string, ctx: GameContext): PlayerView;
  /** A player joined mid-game. */
  onPlayerJoin?(state: State, player: Player, ctx: GameContext): void;
  /** A player left the room for good (kicked or left). */
  onPlayerLeave?(state: State, player: Player, ctx: GameContext): void;
  /** A player's phone disconnected or reconnected. */
  onConnectionChange?(state: State, player: Player, ctx: GameContext): void;
  /**
   * Optional lobby setup for this game, such as adding custom content before
   * the game starts. Runs while the room is in the lobby with this game
   * selected. Store what you need in ctx.roomData; throw GameError to reject.
   */
  handleLobbyAction?(actor: Actor, action: unknown, ctx: GameContext): void;
  /** What the lobby shows for this game, per viewer (TV or a phone). */
  lobbyView?(ctx: GameContext, viewer: Viewer): unknown;
}

/** Helper so game files get type inference without repeating generics. */
export function defineGame<S, A, HV, PV>(game: GameModule<S, A, HV, PV>): GameModule<S, A, HV, PV> {
  return game;
}
