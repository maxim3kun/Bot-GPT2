import type { CasinoGameDoc } from "../lib/db.js";
import { MAX_GAME_WAGER } from "./game-economy-logic.js";

export function validateWager(wager: number): string | null {
  return Number.isSafeInteger(wager) && wager >= 1 && wager <= MAX_GAME_WAGER
    ? null
    : `La mise doit être un nombre entier entre 1 et ${MAX_GAME_WAGER.toLocaleString("fr-FR")} pièces.`;
}

export function makeBaseGame(
  id: string,
  userId: string,
  guildId: string,
  username: string,
  game: CasinoGameDoc["game"],
  wager: number,
  state?: Record<string, unknown>,
): CasinoGameDoc {
  const now = new Date();
  return {
    _id: id,
    userId,
    guildId,
    username,
    game,
    wager,
    status: "starting",
    state,
    revision: 0,
    createdAt: now,
    updatedAt: now,
  };
}
