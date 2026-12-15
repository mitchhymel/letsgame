import type { GameModule } from "@letsgame/core";
import dialedIn from "@letsgame/dialed-in/logic";

/** Every game the server can run. Add new games here (and in the web app's registry). */
export const GAMES: GameModule<any, any, any, any>[] = [dialedIn];

export function findGame(id: string) {
  return GAMES.find((g) => g.meta.id === id);
}
