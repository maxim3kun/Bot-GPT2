import {
  cancelAndRefundCasinoGame,
  completeCasinoSettlement,
  findCasinoGame,
} from "./casino-store.js";

export async function recoverOrphanedShellGame(gameId: string, userId: string): Promise<boolean> {
  const game = await findCasinoGame(gameId, userId);
  if (!game) return false;
  if (game.status === "settling") {
    const settled = await completeCasinoSettlement(gameId, {
      payout: game.payout ?? 0,
      netCoins: game.netCoins ?? 0,
      result: game.result ?? "Settled",
      won: game.won ?? false,
    });
    return settled.status === "settled" || settled.status === "cancelled";
  }
  return cancelAndRefundCasinoGame(gameId, userId, "Interrupted; wager refunded.");
}
