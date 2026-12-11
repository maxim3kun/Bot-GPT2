import {
  casinoGamesCol,
  isMongoConnected,
  type CasinoGameDoc,
} from "../lib/db.js";
import { logger } from "../lib/logger.js";
import {
  ACTIVE_GAME_EXPIRY_MS,
  CasinoStorageUnavailableError,
  InsufficientCoinsError,
} from "./casino-store-shared.js";
import { casinoWallet } from "./casino-store-service.js";
import { findCasinoGame, updateCasinoGame } from "./casino-store-games.js";

export async function completeCasinoSettlement(
  gameId: string,
  settlement: Pick<CasinoGameDoc, "payout" | "netCoins" | "result" | "won">,
): Promise<CasinoGameDoc> {
  let game = await findCasinoGame(gameId);
  if (!game) throw new CasinoStorageUnavailableError();
  if (game.status === "settled") return applyDailyPlayReward(game);
  if (game.status === "cancelled") return game;

  if (game.status === "active" || game.status === "starting") {
    await updateCasinoGame(gameId, {
      ...settlement,
      status: "settling",
      revision: game.revision + 1,
    }, game.status, game.revision);
    game = await findCasinoGame(gameId);
    if (!game) throw new CasinoStorageUnavailableError();
  }

  if (game.status !== "settling") return game;
  const payout = game.payout ?? 0;
  if (payout > 0) {
    await casinoWallet.change(game.userId, payout, `payout:${gameId}`);
  }
  const cancelled = game.state?.settlementType === "refund";
  await updateCasinoGame(gameId, {
    status: cancelled ? "cancelled" : "settled",
    revision: game.revision + 1,
  }, "settling", game.revision);
  const settled = await findCasinoGame(gameId);
  if (!settled) throw new CasinoStorageUnavailableError();
  if (settled.status === "settled" || settled.status === "cancelled") {
    await casinoWallet.unlockGame(settled.userId, gameId);
  }
  return applyDailyPlayReward(settled);
}

async function applyDailyPlayReward(game: CasinoGameDoc, now = new Date()): Promise<CasinoGameDoc> {
  if (game.status !== "settled" || game.dailyPlayRewardCoins !== undefined) return game;
  const today = now.toISOString().slice(0, 10);
  if (game.updatedAt.toISOString().slice(0, 10) !== today) return game;

  try {
    const reward = await casinoWallet.claimDailyPlayReward(game.userId, game._id);
    const recorded = await updateCasinoGame(game._id, {
      dailyPlayRewardCoins: reward.coins,
    }, "settled", game.revision);
    if (!recorded) return (await findCasinoGame(game._id)) ?? game;
    return (await findCasinoGame(game._id)) ?? {
      ...game,
      dailyPlayRewardCoins: reward.coins,
    };
  } catch (err) {
    logger.error({ err, gameId: game._id }, "daily play reward could not be settled");
    return game;
  }
}

export async function cancelAndRefundCasinoGame(gameId: string, userId: string, reason: string): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const game = await findCasinoGame(gameId, userId);
    if (!game || !["starting", "active"].includes(game.status)) return false;

    if (game.wager > 0) {
      // Reapply the idempotent debit first. This distinguishes an interrupted
      // start (no debit yet) from a wager that was already taken.
      try {
        await casinoWallet.change(userId, -game.wager, `wager:${gameId}`);
      } catch (error) {
        if (error instanceof InsufficientCoinsError) {
          const rejected = await updateCasinoGame(
            gameId,
            { status: "rejected", result: "Insufficient balance", revision: game.revision + 1 },
            game.status,
            game.revision,
          );
          if (rejected) await casinoWallet.unlockGame(userId, gameId);
          continue;
        }
        throw error;
      }
    }

    const claimed = await updateCasinoGame(gameId, {
      status: "settling",
      state: { ...game.state, settlementType: "refund" },
      result: reason,
      payout: game.wager,
      netCoins: 0,
      won: false,
      revision: game.revision + 1,
    }, game.status, game.revision);
    if (!claimed) continue;

    const cancelled = await completeCasinoSettlement(gameId, {
      payout: game.wager,
      netCoins: 0,
      result: reason,
      won: false,
    });
    return cancelled.status === "cancelled";
  }
  return false;
}

export async function recoverUserCasinoGame(userId: string, now = new Date()): Promise<void> {
  const gameId = await casinoWallet.activeGame(userId);
  if (!gameId) {
    if (!isMongoConnected() || !casinoGamesCol) throw new CasinoStorageUnavailableError();
    const utcStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const game = await casinoGamesCol.findOne({
      userId,
      status: "settled",
      dailyPlayRewardCoins: { $exists: false },
      updatedAt: { $gte: utcStart },
    }, { sort: { updatedAt: -1 } });
    if (game) await applyDailyPlayReward(game, now);
    return;
  }
  const game = await findCasinoGame(gameId, userId);
  if (!game) {
    await casinoWallet.unlockGame(userId, gameId);
    return;
  }

  if (game.status === "settling") {
    await completeCasinoSettlement(game._id, {
      payout: game.payout ?? 0,
      netCoins: game.netCoins ?? 0,
      result: game.result ?? "Settled",
      won: game.won ?? false,
    });
    return;
  }

  if ((game.status === "active" || game.status === "starting")
    && now.getTime() - game.updatedAt.getTime() >= ACTIVE_GAME_EXPIRY_MS) {
    await cancelAndRefundCasinoGame(game._id, userId, "Expired; wager refunded.");
    return;
  }
  if (game.status === "settled") {
    await applyDailyPlayReward(game, now);
    await casinoWallet.unlockGame(userId, game._id);
    return;
  }
  if (["rejected", "cancelled"].includes(game.status)) {
    await casinoWallet.unlockGame(userId, game._id);
  }
}
