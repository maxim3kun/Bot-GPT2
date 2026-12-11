import {
  DAILY_PLAY_REWARD_COINS,
  GAME_CHALLENGES,
  challengeGameProgress,
  gameChallengePeriod,
  type GameChallengeCadence,
} from "./game-economy-logic.js";
import {
  CasinoStorageUnavailableError,
  type CasinoWalletContext,
  type CasinoWalletService,
} from "./casino-store-shared.js";

export function createCasinoChallengeMethods(
  context: CasinoWalletContext,
): Pick<CasinoWalletService, "claimDailyPlayReward" | "gameChallengeProgress" | "claimGameChallenge"> {
  const { requireCollection, requireGamesCollection, ensureWallet, now } = context;

  async function readGameChallengeProgress(userId: string, cadence: GameChallengeCadence) {
    const gamesCollection = requireGamesCollection();
    const walletCollection = requireCollection();
    const period = gameChallengePeriod(cadence, now());
    const [games, wallet] = await Promise.all([
      gamesCollection.find({
        userId,
        status: "settled",
        updatedAt: { $gte: period.startsAt, $lt: period.endsAt },
      } as never, { projection: { game: 1 } }).toArray(),
      ensureWallet(walletCollection, userId),
    ]);
    const progress = challengeGameProgress(
      games.map(game => game.game),
      GAME_CHALLENGES[cadence].requiredGames,
    );
    const claimField = cadence === "daily"
      ? "dailyGameChallengeClaimPeriod"
      : "weeklyGameChallengeClaimPeriod";
    return {
      ...progress,
      claimed: wallet[claimField] === period.key,
      periodKey: period.key,
      endsAt: period.endsAt,
      boostsAvailable: wallet.challengeRewardBoosts ?? 0,
    };
  }

  return {
    async claimDailyPlayReward(userId, gameId) {
      if (!gameId) throw new RangeError("A completed game ID is required.");
      const collection = requireCollection();
      await ensureWallet(collection, userId);
      const timestamp = now();
      const today = timestamp.toISOString().slice(0, 10);
      const operationId = `play-reward:${gameId}`;
      const result = await collection.updateOne(
        {
          _id: userId,
          recentOperationIds: { $ne: operationId },
          $or: [
            { dailyPlayRewardDate: { $exists: false } },
            { dailyPlayRewardDate: { $lt: today } },
          ],
        } as never,
        {
          $inc: { balance: DAILY_PLAY_REWARD_COINS },
          $set: {
            dailyPlayRewardDate: today,
            dailyPlayRewardGameId: gameId,
            updatedAt: timestamp,
          },
          $push: { recentOperationIds: { $each: [operationId], $slice: -500 } },
        } as never,
      );
      const wallet = await collection.findOne({ _id: userId });
      if (!wallet) throw new CasinoStorageUnavailableError();
      if (result.matchedCount > 0
        || (wallet.dailyPlayRewardDate === today && wallet.dailyPlayRewardGameId === gameId)) {
        return { awarded: true, coins: DAILY_PLAY_REWARD_COINS };
      }
      return { awarded: false, coins: 0 };
    },

    async gameChallengeProgress(userId, cadence) {
      return readGameChallengeProgress(userId, cadence);
    },

    async claimGameChallenge(userId, cadence, periodKey, useBoost = false) {
      const definition = GAME_CHALLENGES[cadence];
      const period = gameChallengePeriod(cadence, now());
      if (periodKey !== period.key) throw new RangeError("The game challenge period has expired.");
      const progress = await readGameChallengeProgress(userId, cadence);
      if (!progress.complete) throw new RangeError("The game challenge is not complete.");
      if (useBoost && !progress.claimed && progress.boostsAvailable < 1) {
        throw new RangeError("No challenge reward boost is available.");
      }
      const collection = requireCollection();
      await ensureWallet(collection, userId);
      const claimField = cadence === "daily"
        ? "dailyGameChallengeClaimPeriod"
        : "weeklyGameChallengeClaimPeriod";
      const rewardCoins = definition.rewardCoins * (useBoost ? 2 : 1);
      const result = await collection.updateOne(
        {
          _id: userId,
          [claimField]: { $ne: periodKey },
          ...(useBoost ? { challengeRewardBoosts: { $gt: 0 } } : {}),
        } as never,
        {
          $inc: {
            balance: rewardCoins,
            ...(useBoost ? { challengeRewardBoosts: -1 } : {}),
          },
          $set: { [claimField]: periodKey, updatedAt: now() },
        } as never,
      );
      const updatedWallet = await collection.findOne({ _id: userId });
      if (!updatedWallet) throw new CasinoStorageUnavailableError();
      if (result.matchedCount > 0) {
        return {
          claimed: true,
          balance: updatedWallet.balance,
          coins: rewardCoins,
          ...(useBoost ? { boosted: true } : {}),
        };
      }
      if ((updatedWallet as Record<string, unknown>)[claimField] === periodKey) {
        return { claimed: false, balance: updatedWallet.balance, coins: 0 };
      }
      if (useBoost && (updatedWallet.challengeRewardBoosts ?? 0) < 1) {
        throw new RangeError("No challenge reward boost is available.");
      }
      throw new CasinoStorageUnavailableError();
    },
  };
}
