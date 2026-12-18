import type { ComponentType } from "react";
import type { GameScreenProps, LobbyPanelProps } from "@letsgame/core";
import * as craterCritters from "@letsgame/crater-critters/ui";
import * as dialedIn from "@letsgame/dialed-in/ui";

export interface GameUI {
  /** What the TV shows while this game runs. */
  HostScreen: ComponentType<GameScreenProps<any>>;
  /** What each phone shows while this game runs. */
  PlayerScreen: ComponentType<GameScreenProps<any>>;
  /** Optional lobby setup (TV and phones), fed by the game's lobbyView. */
  LobbyPanel?: ComponentType<LobbyPanelProps<any>>;
}

/** Screens for every game, keyed by game id. Must match the server's registry. */
export const GAME_UIS: Record<string, GameUI> = {
  "dialed-in": dialedIn,
  "crater-critters": craterCritters,
};
