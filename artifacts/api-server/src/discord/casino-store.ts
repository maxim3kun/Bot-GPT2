import type { Collection } from "mongodb";
import {
  casinoGamesCol,
  casinoWalletsCol,
  isMongoConnected,
  type CasinoGameDoc,
  type CasinoWalletDoc,
} from "../lib/db.js";
import {
  DAILY_GAME_COINS,
  DAILY_GAME_COOLDOWN_MS,
  DAILY_PLAY_REWARD_COINS,
  GAME_CHALLENGES,
  challengeGameProgress,
  gameChallengePeriod,
  type CasinoGameType,
  type GameChallengeCadence,
  MAX_GAME_WAGER,
} from "./game-economy-logic.js";
import { logger } from "../lib/logger.js";
import {
  getProfileCosmeticItem,
  MAX_CHALLENGE_REWARD_BOOSTS,
  type ProfileCosmeticSlot,
} from "./profile-cosmetics-catalog.js";

export const ACTIVE_GAME_EXPIRY_MS = 10 * 60 * 1000;

export class CasinoStorageUnavailableError extends Error {
  constructor() {
    super("Game coin storage is unavailable. Try again when the database is back online.");
    this.name = "CasinoStorageUnavailableError";
  }
}

export class InsufficientCoinsError extends Error {
  constructor(readonly balance: number) {
    super("Not enough coins for that wager.");
    this.name = "InsufficientCoinsError";
  }
}

type WalletCollection = Pick<Collection<CasinoWalletDoc>, "findOne" | "updateOne">;
type GameCollection = Pick<Collection<CasinoGameDoc>, "find">;

export interface ProfileCosmeticCheckoutItem {
  itemId: string;
  price: number;
}

export type ProfileCosmeticCheckoutResult =
  | { status: "purchased"; balance: number; totalCost: number; boostsAvailable: number; applied: boolean }
  | { status: "already_owned"; balance: number; totalCost: number; itemIds: string[] }
  | { status: "insufficient"; balance: number; totalCost: number }
  | { status: "boost_full"; balance: number; totalCost: number; boostsAvailable: number };

export interface CasinoWalletService {
  balance(userId: string): Promise<number>;
  profileCosmetics(userId: string): Promise<{
    ownedItemIds: string[];
    equipped: Partial<Record<ProfileCosmeticSlot, string>>;
    challengeRewardBoosts: number;
  }>;
  buyProfileCosmetic(
    userId: string,
    itemId: string,
    price: number,
    operationId: string,
  ): Promise<{ status: "purchased" | "already_owned" | "insufficient"; balance: number; applied: boolean }>;
  checkoutProfileCosmetics(
    userId: string,
    items: ProfileCosmeticCheckoutItem[],
    operationId: string,
  ): Promise<ProfileCosmeticCheckoutResult>;
  equipProfileCosmetic(userId: string, slot: ProfileCosmeticSlot, itemId: string | null): Promise<boolean>;
  buyChallengeRewardBoost(
    userId: string,
    operationId: string,
    price: number,
  ): Promise<{ status: "purchased" | "full" | "insufficient"; balance: number; boostsAvailable: number; applied: boolean }>;
  change(userId: string, amount: number, operationId: string): Promise<{ balance: number; applied: boolean }>;
  tip(userId: string, amount: number, operationId: string): Promise<{
    balance: number; totalTipCoins: number; tipCount: number; applied: boolean;
  }>;
  tipSummary(userId: string): Promise<{ totalTipCoins: number; tipCount: number; lastTipAt: Date | null }>;
  claimDailyPlayReward(userId: string, gameId: string): Promise<{ awarded: boolean; coins: number }>;
  gameChallengeProgress(
    userId: string,
    cadence: GameChallengeCadence,
  ): Promise<{
    games: CasinoGameType[];
    progress: number;
    complete: boolean;
    claimed: boolean;
    periodKey: string;
    endsAt: Date;
    boostsAvailable: number;
  }>;
  claimGameChallenge(
    userId: string,
    cadence: GameChallengeCadence,
    periodKey: string,
    useBoost?: boolean,
  ): Promise<{ claimed: boolean; balance: number; coins: number; boosted?: boolean }>;
  claimDaily(userId: string, operationId: string): Promise<{ status: "claimed"; balance: number } | { status: "cooldown"; nextAt: Date }>;
  lockGame(userId: string, gameId: string): Promise<boolean>;
  unlockGame(userId: string, gameId: string): Promise<void>;
  activeGame(userId: string): Promise<string | null>;
}

function duplicateKey(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === 11000;
}

export function createCasinoWalletService(
  getCollection: () => WalletCollection | null,
  isReady: () => boolean,
  now: () => Date = () => new Date(),
  getGamesCollection: () => GameCollection | null = () => casinoGamesCol,
): CasinoWalletService {
  function requireCollection(): WalletCollection {
    const collection = getCollection();
    if (!isReady() || !collection) throw new CasinoStorageUnavailableError();
    return collection;
  }

  function requireGamesCollection(): GameCollection {
    const collection = getGamesCollection();
    if (!isReady() || !collection) throw new CasinoStorageUnavailableError();
    return collection;
  }

  async function ensureWallet(collection: WalletCollection, userId: string): Promise<CasinoWalletDoc> {
    const timestamp = now();
    try {
      await collection.updateOne(
        { _id: userId },
        { $setOnInsert: { balance: 0, recentOperationIds: [], updatedAt: timestamp } },
        { upsert: true },
      );
    } catch (error) {
      if (!duplicateKey(error)) throw error;
    }
    const wallet = await collection.findOne({ _id: userId });
    if (!wallet) throw new CasinoStorageUnavailableError();
    return wallet;
  }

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
    async balance(userId) {
      const collection = requireCollection();
      const wallet = await ensureWallet(collection, userId);
      return wallet.balance;
    },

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

export const casinoWallet = createCasinoWalletService(
  () => casinoWalletsCol,
  () => isMongoConnected(),
);

export async function createCasinoGame(game: CasinoGameDoc): Promise<boolean> {
  if (!isMongoConnected() || !casinoGamesCol) throw new CasinoStorageUnavailableError();
  try {
    await casinoGamesCol.insertOne(game);
    return true;
  } catch (error) {
    if (!duplicateKey(error)) throw error;
    return false;
  }
}

export async function findCasinoGame(gameId: string, userId?: string): Promise<CasinoGameDoc | null> {
  if (!isMongoConnected() || !casinoGamesCol) throw new CasinoStorageUnavailableError();
  return casinoGamesCol.findOne(userId ? { _id: gameId, userId } : { _id: gameId });
}

export async function updateCasinoGame(
  gameId: string,
  update: Partial<CasinoGameDoc>,
  expectedStatus?: CasinoGameDoc["status"],
  expectedRevision?: number,
): Promise<boolean> {
  if (!isMongoConnected() || !casinoGamesCol) throw new CasinoStorageUnavailableError();
  const filter: Record<string, unknown> = { _id: gameId };
  if (expectedStatus) filter.status = expectedStatus;
  if (expectedRevision !== undefined) filter.revision = expectedRevision;
  const { _id: _ignored, ...fields } = update;
  const result = await casinoGamesCol.updateOne(
    filter as never,
    { $set: { ...fields, updatedAt: new Date() } } as never,
  );
  return result.matchedCount > 0;
}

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

export async function getCasinoLeaderboard(guildId: string): Promise<Array<{
  userId: string; username: string; netCoins: number; gamesPlayed: number; wins: number;
}>> {
  if (!isMongoConnected() || !casinoGamesCol) throw new CasinoStorageUnavailableError();
  return casinoGamesCol.aggregate<{
    _id: string; username: string; netCoins: number; gamesPlayed: number; wins: number;
  }>([
    { $match: { guildId, status: "settled" } },
    { $sort: { updatedAt: 1 } },
    {
      $group: {
        _id: "$userId",
        username: { $last: "$username" },
        netCoins: { $sum: { $ifNull: ["$netCoins", 0] } },
        gamesPlayed: { $sum: 1 },
        wins: { $sum: { $cond: [{ $eq: ["$won", true] }, 1, 0] } },
      },
    },
    { $sort: { netCoins: -1, gamesPlayed: -1, username: 1 } },
    { $limit: 10 },
  ]).toArray().then(rows => rows.map(row => ({
    userId: row._id,
    username: row.username,
    netCoins: row.netCoins,
    gamesPlayed: row.gamesPlayed,
    wins: row.wins,
  })));
}

export interface CasinoUserStats {
  gamesPlayed: number;
  wins: number;
  netCoins: number;
}

export function summarizeCasinoUserGames(
  games: readonly Pick<CasinoGameDoc, "status" | "netCoins" | "won">[],
): CasinoUserStats {
  const settled = games.filter(game => game.status === "settled");
  return {
    gamesPlayed: settled.length,
    wins: settled.filter(game => game.won === true).length,
    netCoins: settled.reduce((total, game) => total + (game.netCoins ?? 0), 0),
  };
}

export async function getCasinoUserStats(guildId: string, userId: string): Promise<CasinoUserStats> {
  if (!isMongoConnected() || !casinoGamesCol) throw new CasinoStorageUnavailableError();
  const [summary] = await casinoGamesCol.aggregate<CasinoUserStats & { _id: null }>([
    { $match: { guildId, userId, status: "settled" } },
    {
      $group: {
        _id: null,
        gamesPlayed: { $sum: 1 },
        wins: { $sum: { $cond: [{ $eq: ["$won", true] }, 1, 0] } },
        netCoins: { $sum: { $ifNull: ["$netCoins", 0] } },
      },
    },
  ]).toArray();
  return summary
    ? { gamesPlayed: summary.gamesPlayed, wins: summary.wins, netCoins: summary.netCoins }
    : { gamesPlayed: 0, wins: 0, netCoins: 0 };
}

export async function findExpiredActiveGames(userId: string, cutoff: Date): Promise<CasinoGameDoc[]> {
  if (!isMongoConnected() || !casinoGamesCol) throw new CasinoStorageUnavailableError();
  return casinoGamesCol.find({
    userId,
    status: "active",
    updatedAt: { $lte: cutoff },
  }).toArray();
}
