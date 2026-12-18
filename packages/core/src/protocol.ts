import type { GameMeta } from "./game.js";

/** Messages sent from the TV or a phone to the server. */
export type ClientMessage =
  | { type: "host:create" }
  | { type: "host:resume"; code: string; token: string }
  | { type: "player:join"; code: string; name: string }
  | { type: "player:resume"; code: string; token: string }
  | { type: "player:leave" }
  | { type: "lobby:select"; gameId: string }
  | { type: "lobby:start" }
  | { type: "lobby:kick"; playerId: string }
  /** A lobby setup action for the selected game (see GameModule.handleLobbyAction). */
  | { type: "lobby:gameAction"; gameId: string; action: unknown }
  | { type: "room:backToLobby" }
  | { type: "room:restart" }
  | { type: "game:action"; action: unknown };

/** Messages sent from the server. */
export type ServerMessage =
  /** You are now attached to a room. Store the token to reconnect later. */
  | { type: "session"; role: "host" | "player"; code: string; token: string; playerId?: string }
  /** The full room as you are allowed to see it. Sent after every change. */
  | { type: "room"; room: RoomSnapshot }
  /**
   * fatal: your session is gone (room closed, kicked); forget the token.
   * replaced: another tab took over this seat; stop reconnecting.
   */
  | { type: "error"; message: string; fatal?: boolean; replaced?: boolean };

export interface PlayerSummary {
  id: string;
  name: string;
  connected: boolean;
  isVip: boolean;
}

export type Viewer = { role: "host" } | { role: "player"; playerId: string; isVip: boolean };

export interface RoomSnapshot {
  code: string;
  phase: "lobby" | "playing";
  players: PlayerSummary[];
  hostConnected: boolean;
  games: GameMeta[];
  selectedGameId: string | null;
  you: Viewer;
  /** The game's hostView or playerView for you, while a game is running. */
  game: { id: string; view: unknown } | null;
  /** The selected game's lobbyView for you, in the lobby, if it has one. */
  lobby: { gameId: string; view: unknown } | null;
}

export const MAX_PLAYERS_PER_ROOM = 16;
export const MAX_NAME_LENGTH = 16;
/** Room codes avoid letters that are easy to confuse (I, O, etc). */
export const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ";
export const ROOM_CODE_LENGTH = 4;
