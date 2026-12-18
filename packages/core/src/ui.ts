import type { RoomSnapshot } from "./protocol.js";

/**
 * Props the web app passes to a game's TV and phone screens. Kept free of any
 * React import so the server can depend on core without pulling in UI code.
 */
export interface GameScreenProps<View, Action = unknown> {
  view: View;
  room: RoomSnapshot;
  sendAction(action: Action): void;
}

/** Props for a game's optional lobby panel, shown before the game starts. */
export interface LobbyPanelProps<View, Action = unknown> {
  view: View;
  room: RoomSnapshot;
  sendAction(action: Action): void;
}
