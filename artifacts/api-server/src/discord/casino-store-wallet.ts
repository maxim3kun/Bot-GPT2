import {
  DAILY_GAME_COINS,
  DAILY_GAME_COOLDOWN_MS,
  MAX_GAME_WAGER,
} from "./game-economy-logic.js";
import {
  CasinoStorageUnavailableError,
  InsufficientCoinsError,
  type CasinoWalletContext,
  type CasinoWalletService,
} from "./casino-store-shared.js";

export function createCasinoWalletMethods(
  context: CasinoWalletContext,
): Pick<
  CasinoWalletService,
  "balance" | "change" | "tip" | "tipSummary" | "claimDaily" | "lockGame" | "unlockGame" | "activeGame"
> {
  const { requireCollection, ensureWallet, now } = context;
  return {
    async balance(userId) {
      const collection = requireCollection();
      const wallet = await ensureWallet(collection, userId);
      return wallet.balance;
    },

    async change(userId, amount, operationId) {
      if (!Number.isSafeInteger(amount) || amount === 0) throw new RangeError("Coin change must be a non-zero integer.");
      if (!operationId || operationId.length > 120) throw new RangeError("A valid operation ID is required.");
      const collection = requireCollection();
      await ensureWallet(collection, userId);
      const filter: Record<string, unknown> = {
        _id: userId,
        recentOperationIds: { $ne: operationId },
      };
      if (amount < 0) filter.balance = { $gte: Math.abs(amount) };
      const result = await collection.updateOne(
        filter as never,
        {
          $inc: { balance: amount },
          $set: { updatedAt: now() },
          $push: { recentOperationIds: { $each: [operationId], $slice: -500 } },
        } as never,
      );
      const wallet = await collection.findOne({ _id: userId });
      if (!wallet) throw new CasinoStorageUnavailableError();
      if (result.matchedCount > 0) return { balance: wallet.balance, applied: true };
      if (wallet.recentOperationIds?.includes(operationId)) return { balance: wallet.balance, applied: false };
      if (amount < 0 && wallet.balance < Math.abs(amount)) throw new InsufficientCoinsError(wallet.balance);
      throw new CasinoStorageUnavailableError();
    },

    async tip(userId, amount, operationId) {
      if (!Number.isSafeInteger(amount) || amount < 1 || amount > MAX_GAME_WAGER) {
        throw new RangeError(`A tip must be from 1 to ${MAX_GAME_WAGER} coins.`);
      }
      if (!operationId || operationId.length > 120) throw new RangeError("A valid operation ID is required.");
      const collection = requireCollection();
      await ensureWallet(collection, userId);
      const timestamp = now();
      const result = await collection.updateOne(
        {
          _id: userId,
          recentOperationIds: { $ne: operationId },
          balance: { $gte: amount },
        } as never,
        {
          $inc: { balance: -amount, totalTipCoins: amount, tipCount: 1 },
          $set: { lastTipAt: timestamp, updatedAt: timestamp },
          $push: { recentOperationIds: { $each: [operationId], $slice: -500 } },
        } as never,
      );
      const wallet = await collection.findOne({ _id: userId });
      if (!wallet) throw new CasinoStorageUnavailableError();
      if (result.matchedCount > 0) {
        return {
          balance: wallet.balance,
          totalTipCoins: wallet.totalTipCoins ?? 0,
          tipCount: wallet.tipCount ?? 0,
          applied: true,
        };
      }
      if (wallet.recentOperationIds?.includes(operationId)) {
        return {
          balance: wallet.balance,
          totalTipCoins: wallet.totalTipCoins ?? 0,
          tipCount: wallet.tipCount ?? 0,
          applied: false,
        };
      }
      if (wallet.balance < amount) throw new InsufficientCoinsError(wallet.balance);
      throw new CasinoStorageUnavailableError();
    },

    async tipSummary(userId) {
      const collection = requireCollection();
      const wallet = await ensureWallet(collection, userId);
      return {
        totalTipCoins: wallet.totalTipCoins ?? 0,
        tipCount: wallet.tipCount ?? 0,
        lastTipAt: wallet.lastTipAt ?? null,
      };
    },

    async claimDaily(userId, operationId) {
      const collection = requireCollection();
      const timestamp = now();
      const cutoff = new Date(timestamp.getTime() - DAILY_GAME_COOLDOWN_MS);
      await ensureWallet(collection, userId);
      const result = await collection.updateOne(
        {
          _id: userId,
          recentOperationIds: { $ne: operationId },
          $or: [{ dailyClaimAt: { $exists: false } }, { dailyClaimAt: { $lte: cutoff } }],
        } as never,
        {
          $inc: { balance: DAILY_GAME_COINS },
          $set: { dailyClaimAt: timestamp, updatedAt: timestamp },
          $push: { recentOperationIds: { $each: [operationId], $slice: -500 } },
        } as never,
      );
      const wallet = await collection.findOne({ _id: userId });
      if (!wallet) throw new CasinoStorageUnavailableError();
      if (result.matchedCount > 0 || wallet.recentOperationIds?.includes(operationId)) {
        return { status: "claimed", balance: wallet.balance };
      }
      return {
        status: "cooldown",
        nextAt: new Date((wallet.dailyClaimAt?.getTime() ?? timestamp.getTime()) + DAILY_GAME_COOLDOWN_MS),
      };
    },

    async lockGame(userId, gameId) {
      const collection = requireCollection();
      await ensureWallet(collection, userId);
      const result = await collection.updateOne(
        {
          _id: userId,
          $or: [{ activeGameId: { $exists: false } }, { activeGameId: null }, { activeGameId: gameId }],
        } as never,
        { $set: { activeGameId: gameId, updatedAt: now() } } as never,
      );
      return result.matchedCount > 0;
    },

    async unlockGame(userId, gameId) {
      const collection = requireCollection();
      await collection.updateOne(
        { _id: userId, activeGameId: gameId } as never,
        { $set: { activeGameId: null, updatedAt: now() } } as never,
      );
    },

    async activeGame(userId) {
      const collection = requireCollection();
      const wallet = await ensureWallet(collection, userId);
      return wallet.activeGameId ?? null;
    },
  };
}
