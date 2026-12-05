import assert from "node:assert/strict";
import test from "node:test";
import {
  DAILY_GAME_COINS,
  DAILY_PLAY_REWARD_COINS,
  createShuffledDeck,
  dealerShouldHit,
  handValue,
  rouletteColor,
  roulettePayout,
  settleBlackjack,
  spinRoulette,
} from "../src/discord/game-economy-logic.js";
import { createCasinoWalletService, InsufficientCoinsError } from "../src/discord/casino-store.js";

interface FakeWallet {
  _id: string;
  balance: number;
  recentOperationIds: string[];
  activeGameId?: string | null;
  dailyClaimAt?: Date;
  dailyPlayRewardDate?: string;
  dailyPlayRewardGameId?: string;
  totalTipCoins?: number;
  tipCount?: number;
  lastTipAt?: Date;
  updatedAt: Date;
}

function matches(wallet: FakeWallet, filter: Record<string, unknown>): boolean {
  if (filter._id !== undefined && wallet._id !== filter._id) return false;
  const opFilter = filter.recentOperationIds as { $ne?: string } | undefined;
  if (opFilter?.$ne && wallet.recentOperationIds.includes(opFilter.$ne)) return false;
  const balanceFilter = filter.balance as { $gte?: number } | undefined;
  if (balanceFilter?.$gte !== undefined && wallet.balance < balanceFilter.$gte) return false;
  const orFilter = filter.$or as Record<string, Record<string, unknown>>[] | undefined;
  if (!orFilter) return true;
  return orFilter.some(condition => Object.entries(condition).every(([field, testValue]) => {
    const value = wallet[field as keyof FakeWallet];
    if (testValue === null || typeof testValue !== "object") return value === testValue;
    const operators = testValue as { $exists?: boolean; $lte?: Date | string; $lt?: string; $eq?: unknown };
    if (operators.$exists !== undefined) return (value !== undefined) === operators.$exists;
    if (operators.$lte !== undefined) return value instanceof Date && value <= new Date(operators.$lte);
    if (operators.$lt !== undefined) return typeof value === "string" && value < operators.$lt;
    if (operators.$eq !== undefined) return value === operators.$eq;
    return value === testValue;
  }));
}

function fakeCollection() {
  const wallets = new Map<string, FakeWallet>();
  return {
    wallets,
    async findOne(filter: { _id: string }) {
      const wallet = wallets.get(filter._id);
      return wallet ? structuredClone(wallet) : null;
    },
    async updateOne(
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
      options?: { upsert?: boolean },
    ) {
      const id = filter._id as string;
      let wallet = wallets.get(id);
      if (!wallet && options?.upsert) {
        const insert = update.$setOnInsert as Omit<FakeWallet, "_id"> | undefined;
        wallet = { _id: id, ...structuredClone(insert ?? {}) } as FakeWallet;
        wallets.set(id, wallet);
      }
      if (!wallet || !matches(wallet, filter)) return { matchedCount: 0 };

      const increments = update.$inc as Record<string, number> | undefined;
      if (increments) {
        for (const [field, amount] of Object.entries(increments)) {
          (wallet as unknown as Record<string, number>)[field] =
            ((wallet as unknown as Record<string, number>)[field] ?? 0) + amount;
        }
      }
      Object.assign(wallet, structuredClone(update.$set ?? {}));
      const push = update.$push as Record<string, { $each: string[]; $slice?: number }> | undefined;
      if (push?.recentOperationIds) {
        const ids = [...wallet.recentOperationIds, ...push.recentOperationIds.$each];
        wallet.recentOperationIds = push.recentOperationIds.$slice
          ? ids.slice(push.recentOperationIds.$slice)
          : ids;
      }
      return { matchedCount: 1 };
    },
  };
}

test("roulette uses European zero and returns the correct gross and net payouts", () => {
  assert.equal(rouletteColor(0), "green");
  assert.equal(rouletteColor(1), "red");
  assert.equal(rouletteColor(2), "black");
  assert.deepEqual(roulettePayout(100, "red", 1), { payout: 200, won: true, netCoins: 100 });
  assert.deepEqual(roulettePayout(100, "even", 0), { payout: 0, won: false, netCoins: -100 });
  assert.deepEqual(roulettePayout(100, "number", 13, 13), { payout: 3600, won: true, netCoins: 3500 });
  assert.deepEqual(roulettePayout(100, "number", 13, 12), { payout: 0, won: false, netCoins: -100 });
  assert.equal(spinRoulette(() => 36), 36);
  assert.throws(() => rouletteColor(37), RangeError);
  assert.throws(() => roulettePayout(0, "red", 1), RangeError);
  assert.throws(() => roulettePayout(5001, "red", 1), RangeError);
});

test("blackjack handles soft aces, busts, pushes, dealer draws, and natural payouts", () => {
  const ace = { rank: "A" as const, suit: "♠" as const };
  const six = { rank: "6" as const, suit: "♥" as const };
  const ten = { rank: "10" as const, suit: "♣" as const };
  const king = { rank: "K" as const, suit: "♦" as const };
  const nine = { rank: "9" as const, suit: "♦" as const };
  const seven = { rank: "7" as const, suit: "♠" as const };

  assert.deepEqual(handValue([ace, six]), { total: 17, soft: true });
  assert.equal(dealerShouldHit([six, nine]), true);
  assert.equal(dealerShouldHit([ace, six]), false);
  assert.deepEqual(settleBlackjack([ten, king], [nine, king], 40), {
    outcome: "win", payout: 80, netCoins: 40,
  });
  assert.deepEqual(settleBlackjack([ten, king], [ten, king], 40), {
    outcome: "push", payout: 40, netCoins: 0,
  });
  assert.deepEqual(settleBlackjack([ace, king], [ten, king], 3), {
    outcome: "blackjack", payout: 7, netCoins: 4,
  });
  assert.deepEqual(settleBlackjack([ace, king], [ace, king], 3), {
    outcome: "push", payout: 3, netCoins: 0,
  });
  assert.deepEqual(settleBlackjack([seven, seven, seven], [ace, king], 40), {
    outcome: "lose", payout: 0, netCoins: -40,
  });
  assert.deepEqual(settleBlackjack([ten, king, six], [ten, king], 40), {
    outcome: "lose", payout: 0, netCoins: -40,
  });

  const deck = createShuffledDeck(() => 0);
  assert.equal(deck.length, 52);
  assert.equal(new Set(deck.map(card => `${card.rank}${card.suit}`)).size, 52);
});

test("wallet debits are atomic and idempotent; daily coins and game locks are enforced", async () => {
  const collection = fakeCollection();
  let currentTime = new Date("2026-12-05T12:00:00.000Z");
  const wallet = createCasinoWalletService(
    () => collection as never,
    () => true,
    () => new Date(currentTime),
  );

  assert.equal(await wallet.balance("member"), 0);
  assert.deepEqual(await wallet.change("member", 100, "bonus-1"), { balance: 100, applied: true });
  assert.deepEqual(await wallet.change("member", -70, "wager-1"), { balance: 30, applied: true });
  assert.deepEqual(await wallet.change("member", -70, "wager-1"), { balance: 30, applied: false });
  await assert.rejects(wallet.change("member", -31, "wager-too-large"), InsufficientCoinsError);

  const daily = await wallet.claimDaily("member", "daily-1");
  assert.deepEqual(daily, { status: "claimed", balance: 230 });
  assert.equal(DAILY_GAME_COINS, 200);
  assert.equal((await wallet.claimDaily("member", "daily-2")).status, "cooldown");
  currentTime = new Date(currentTime.getTime() + 24 * 60 * 60 * 1000 + 1);
  assert.equal((await wallet.claimDaily("member", "daily-3")).status, "claimed");

  assert.equal(await wallet.lockGame("member", "game-a"), true);
  assert.equal(await wallet.lockGame("member", "game-b"), false);
  await wallet.unlockGame("member", "game-a");
  assert.equal(await wallet.lockGame("member", "game-b"), true);
});

test("virtual tips are private ledger entries, idempotent, and reject insufficient balances", async () => {
  const collection = fakeCollection();
  const tipTime = new Date("2026-12-05T12:00:00.000Z");
  const wallet = createCasinoWalletService(() => collection as never, () => true, () => new Date(tipTime));
  await wallet.change("member", 120, "earned-coins");

  assert.deepEqual(await wallet.tip("member", 45, "tip-1"), {
    balance: 75, totalTipCoins: 45, tipCount: 1, applied: true,
  });
  assert.deepEqual(await wallet.tip("member", 45, "tip-1"), {
    balance: 75, totalTipCoins: 45, tipCount: 1, applied: false,
  });
  assert.deepEqual(await wallet.tipSummary("member"), {
    totalTipCoins: 45,
    tipCount: 1,
    lastTipAt: tipTime,
  });
  await assert.rejects(wallet.tip("member", 76, "tip-too-large"), InsufficientCoinsError);
  assert.equal(await wallet.balance("member"), 75);
});

test("first completed game rewards 50 coins once per UTC day and settles idempotently", async () => {
  const collection = fakeCollection();
  let currentTime = new Date("2026-12-05T23:59:00.000Z");
  const wallet = createCasinoWalletService(
    () => collection as never,
    () => true,
    () => new Date(currentTime),
  );

  assert.deepEqual(await wallet.claimDailyPlayReward("member", "game-a"), {
    awarded: true, coins: DAILY_PLAY_REWARD_COINS,
  });
  assert.deepEqual(await wallet.claimDailyPlayReward("member", "game-a"), {
    awarded: true, coins: DAILY_PLAY_REWARD_COINS,
  });
  assert.deepEqual(await wallet.claimDailyPlayReward("member", "game-b"), {
    awarded: false, coins: 0,
  });
  assert.equal(await wallet.balance("member"), 50);

  currentTime = new Date("2026-12-06T00:01:00.000Z");
  assert.deepEqual(await wallet.claimDailyPlayReward("member", "game-c"), {
    awarded: true, coins: DAILY_PLAY_REWARD_COINS,
  });
  assert.equal(await wallet.balance("member"), 100);
});
