import type { Collection } from "mongodb";
import type { CasinoGameDoc, CasinoWalletDoc } from "../lib/db.js";
import type { CasinoGameType, GameChallengeCadence } from "./game-economy-logic.js";
import type { ProfileCosmeticSlot } from "./profile-cosmetics-catalog.js";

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

export type WalletCollection = Pick<Collection<CasinoWalletDoc>, "findOne" | "updateOne">;
export type GameCollection = Pick<Collection<CasinoGameDoc>, "find">;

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

export function duplicateKey(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === 11000;
}

export interface CasinoWalletContext {
  requireCollection(): WalletCollection;
  requireGamesCollection(): GameCollection;
  ensureWallet(collection: WalletCollection, userId: string): Promise<CasinoWalletDoc>;
  now: () => Date;
}

export function createCasinoWalletContext(
  getCollection: () => WalletCollection | null,
  isReady: () => boolean,
  now: () => Date,
  getGamesCollection: () => GameCollection | null,
): CasinoWalletContext {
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

  return { requireCollection, requireGamesCollection, ensureWallet, now };
}
