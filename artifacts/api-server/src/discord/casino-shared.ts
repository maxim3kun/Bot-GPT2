import type { CasinoGameDoc } from "../lib/db.js";
import { MAX_GAME_WAGER } from "./game-economy-logic.js";

export function validateWager(wager: number, french = true): string | null {
  if (Number.isSafeInteger(wager) && wager >= 1 && wager <= MAX_GAME_WAGER) return null;
  return french
    ? `La mise doit être un nombre entier entre 1 et ${MAX_GAME_WAGER.toLocaleString("fr-FR")} pièces.`
    : `The wager must be a whole number between 1 and ${MAX_GAME_WAGER.toLocaleString("en-US")} coins.`;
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
