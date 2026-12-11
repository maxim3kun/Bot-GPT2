import {
  getProfileCosmeticItem,
  MAX_CHALLENGE_REWARD_BOOSTS,
} from "./profile-cosmetics-catalog.js";
import {
  CasinoStorageUnavailableError,
  type CasinoWalletContext,
  type CasinoWalletService,
} from "./casino-store-shared.js";

export function createCasinoCosmeticsMethods(
  context: CasinoWalletContext,
): Pick<
  CasinoWalletService,
  "profileCosmetics" | "buyProfileCosmetic" | "checkoutProfileCosmetics" | "equipProfileCosmetic" | "buyChallengeRewardBoost"
> {
  const { requireCollection, ensureWallet, now } = context;
  return {
    async profileCosmetics(userId) {
      const collection = requireCollection();
      const wallet = await collection.findOne({ _id: userId });
      return {
        ownedItemIds: wallet?.ownedProfileCosmetics ?? [],
        equipped: wallet?.equippedProfileCosmetics ?? {},
        challengeRewardBoosts: wallet?.challengeRewardBoosts ?? 0,
      };
    },

    async buyProfileCosmetic(userId, itemId, price, operationId) {
      if (!itemId || !Number.isSafeInteger(price) || price < 1 || !operationId || operationId.length > 120) {
        throw new RangeError("Invalid profile cosmetic purchase.");
      }
      const collection = requireCollection();
      await ensureWallet(collection, userId);
      const result = await collection.updateOne(
        {
          _id: userId,
          balance: { $gte: price },
          recentOperationIds: { $ne: operationId },
          ownedProfileCosmetics: { $ne: itemId },
        } as never,
        {
          $inc: { balance: -price },
          $addToSet: { ownedProfileCosmetics: itemId },
          $set: { updatedAt: now() },
          $push: { recentOperationIds: { $each: [operationId], $slice: -500 } },
        } as never,
      );
      const wallet = await collection.findOne({ _id: userId });
      if (!wallet) throw new CasinoStorageUnavailableError();
      if (result.matchedCount > 0) {
        return { status: "purchased", balance: wallet.balance, applied: true };
      }
      if (wallet.recentOperationIds?.includes(operationId)
        && wallet.ownedProfileCosmetics?.includes(itemId)) {
        return { status: "purchased", balance: wallet.balance, applied: false };
      }
      if (wallet.ownedProfileCosmetics?.includes(itemId)) {
        return { status: "already_owned", balance: wallet.balance, applied: false };
      }
      if (wallet.balance < price) {
        return { status: "insufficient", balance: wallet.balance, applied: false };
      }
      throw new CasinoStorageUnavailableError();
    },

    async checkoutProfileCosmetics(userId, items, operationId) {
      if (!items.length || items.length > 25 || !operationId || operationId.length > 120) {
        throw new RangeError("Invalid profile cosmetic checkout.");
      }
      const itemIds = items.map(item => item.itemId);
      if (new Set(itemIds).size !== itemIds.length) {
        throw new RangeError("A profile cosmetic can only appear once in a cart.");
      }
      const catalogItems = items.map(item => {
        const catalogItem = getProfileCosmeticItem(item.itemId);
        if (!catalogItem || catalogItem.price !== item.price
          || !Number.isSafeInteger(item.price) || item.price < 0) {
          throw new RangeError("Invalid profile cosmetic cart item.");
        }
        return catalogItem;
      });
      const totalCost = items.reduce((total, item) => total + item.price, 0);
      if (!Number.isSafeInteger(totalCost)) throw new RangeError("Invalid profile cosmetic cart total.");

      const cosmeticIds = catalogItems
        .filter(item => item.kind !== "challenge-boost")
        .map(item => item.id);
      const boostCount = catalogItems.filter(item => item.kind === "challenge-boost").length;
      const collection = requireCollection();
      await ensureWallet(collection, userId);

      const filter: Record<string, unknown> = {
        _id: userId,
        balance: { $gte: totalCost },
        recentOperationIds: { $ne: operationId },
      };
      if (cosmeticIds.length) filter.ownedProfileCosmetics = { $nin: cosmeticIds };
      if (boostCount) {
        filter.$or = [
          { challengeRewardBoosts: { $lte: MAX_CHALLENGE_REWARD_BOOSTS - boostCount } },
          { challengeRewardBoosts: { $exists: false } },
        ];
      }

      const update: Record<string, unknown> = {
        $set: { updatedAt: now() },
        $push: { recentOperationIds: { $each: [operationId], $slice: -500 } },
      };
      const increments: Record<string, number> = {};
      if (totalCost) increments.balance = -totalCost;
      if (boostCount) increments.challengeRewardBoosts = boostCount;
      if (Object.keys(increments).length) update.$inc = increments;
      if (cosmeticIds.length) update.$addToSet = { ownedProfileCosmetics: { $each: cosmeticIds } };

      const result = await collection.updateOne(filter as never, update as never);
      const wallet = await collection.findOne({ _id: userId });
      if (!wallet) throw new CasinoStorageUnavailableError();
      const boostsAvailable = wallet.challengeRewardBoosts ?? 0;
      if (result.matchedCount > 0) {
        return { status: "purchased", balance: wallet.balance, totalCost, boostsAvailable, applied: true };
      }
      if (wallet.recentOperationIds?.includes(operationId)) {
        return { status: "purchased", balance: wallet.balance, totalCost, boostsAvailable, applied: false };
      }
      const alreadyOwned = cosmeticIds.filter(itemId => wallet.ownedProfileCosmetics?.includes(itemId));
      if (alreadyOwned.length) {
        return { status: "already_owned", balance: wallet.balance, totalCost, itemIds: alreadyOwned };
      }
      if (boostCount && boostsAvailable + boostCount > MAX_CHALLENGE_REWARD_BOOSTS) {
        return { status: "boost_full", balance: wallet.balance, totalCost, boostsAvailable };
      }
      if (wallet.balance < totalCost) {
        return { status: "insufficient", balance: wallet.balance, totalCost };
      }
      throw new CasinoStorageUnavailableError();
    },

    async equipProfileCosmetic(userId, slot, itemId) {
      const collection = requireCollection();
      if (itemId === null) {
        const result = await collection.updateOne(
          { _id: userId },
          {
            $unset: { [`equippedProfileCosmetics.${slot}`]: "" },
            $set: { updatedAt: now() },
          } as never,
        );
        return result.matchedCount > 0;
      }
      const result = await collection.updateOne(
        { _id: userId, ownedProfileCosmetics: itemId } as never,
        {
          $set: {
            [`equippedProfileCosmetics.${slot}`]: itemId,
            updatedAt: now(),
          },
        } as never,
      );
      return result.matchedCount > 0;
    },

    async buyChallengeRewardBoost(userId, operationId, price) {
      if (!Number.isSafeInteger(price) || price < 1 || !operationId || operationId.length > 120) {
        throw new RangeError("Invalid challenge boost purchase.");
      }
      const collection = requireCollection();
      await ensureWallet(collection, userId);
      const result = await collection.updateOne(
        {
          _id: userId,
          balance: { $gte: price },
          recentOperationIds: { $ne: operationId },
          $or: [
            { challengeRewardBoosts: { $lt: MAX_CHALLENGE_REWARD_BOOSTS } },
            { challengeRewardBoosts: { $exists: false } },
          ],
        } as never,
        {
          $inc: { balance: -price, challengeRewardBoosts: 1 },
          $set: { updatedAt: now() },
          $push: { recentOperationIds: { $each: [operationId], $slice: -500 } },
        } as never,
      );
      const wallet = await collection.findOne({ _id: userId });
      if (!wallet) throw new CasinoStorageUnavailableError();
      const boostsAvailable = wallet.challengeRewardBoosts ?? 0;
      if (result.matchedCount > 0) {
        return { status: "purchased", balance: wallet.balance, boostsAvailable, applied: true };
      }
      if (wallet.recentOperationIds?.includes(operationId)) {
        return { status: "purchased", balance: wallet.balance, boostsAvailable, applied: false };
      }
      if (boostsAvailable >= MAX_CHALLENGE_REWARD_BOOSTS) {
        return { status: "full", balance: wallet.balance, boostsAvailable, applied: false };
      }
      if (wallet.balance < price) {
        return { status: "insufficient", balance: wallet.balance, boostsAvailable, applied: false };
      }
      throw new CasinoStorageUnavailableError();
    },
  };
}
