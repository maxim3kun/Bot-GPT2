import assert from "node:assert/strict";
import test from "node:test";
import {
  DAILY_GAME_COINS,
  DAILY_PLAY_REWARD_COINS,
  challengeGameProgress,
  createShuffledDeck,
  dealerShouldHit,
  gameChallengePeriod,
  handValue,
  rouletteColor,
  roulettePayout,
  settleBlackjack,
  spinRoulette,
} from "../src/discord/game-economy-logic.js";
import { createCasinoWalletService, InsufficientCoinsError } from "../src/discord/casino-store.js";
import { buildBlackjackEmbed, buildRouletteResultEmbed } from "../src/discord/casino-visuals.js";

interface FakeWallet {
  _id: string;
  balance: number;
  recentOperationIds: string[];
  activeGameId?: string | null;
  dailyClaimAt?: Date;
  dailyPlayRewardDate?: string;
  dailyPlayRewardGameId?: string;
  dailyGameChallengeClaimPeriod?: string;
  weeklyGameChallengeClaimPeriod?: string;
  challengeRewardBoosts?: number;
  ownedProfileCosmetics?: string[];
  equippedProfileCosmetics?: Record<string, string>;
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
  const ownedFilter = filter.ownedProfileCosmetics;
  if (typeof ownedFilter === "string" && !wallet.ownedProfileCosmetics?.includes(ownedFilter)) return false;
  if (ownedFilter && typeof ownedFilter === "object" && "$ne" in ownedFilter) {
    const itemId = (ownedFilter as { $ne: string }).$ne;
    if (wallet.ownedProfileCosmetics?.includes(itemId)) return false;
  }
  if (ownedFilter && typeof ownedFilter === "object" && "$nin" in ownedFilter) {
    const itemIds = (ownedFilter as { $nin: string[] }).$nin;
    if (itemIds.some(itemId => wallet.ownedProfileCosmetics?.includes(itemId))) return false;
  }
  const boostFilter = filter.challengeRewardBoosts as { $gt?: number; $lt?: number } | undefined;
  if (boostFilter?.$gt !== undefined && (wallet.challengeRewardBoosts ?? 0) <= boostFilter.$gt) return false;
  if (boostFilter?.$lt !== undefined && (wallet.challengeRewardBoosts ?? 0) >= boostFilter.$lt) return false;
  for (const field of ["dailyGameChallengeClaimPeriod", "weeklyGameChallengeClaimPeriod"] as const) {
    const claimFilter = filter[field] as { $ne?: string } | undefined;
    if (claimFilter?.$ne && wallet[field] === claimFilter.$ne) return false;
  }
  const orFilter = filter.$or as Record<string, Record<string, unknown>>[] | undefined;
  if (!orFilter) return true;
  return orFilter.some(condition => Object.entries(condition).every(([field, testValue]) => {
    const value = wallet[field as keyof FakeWallet];
    if (testValue === null || typeof testValue !== "object") return value === testValue;
    const operators = testValue as { $exists?: boolean; $lte?: Date | string | number; $lt?: string; $eq?: unknown };
    if (operators.$exists !== undefined) return (value !== undefined) === operators.$exists;
    if (operators.$lte !== undefined) {
      if (typeof value === "number" && typeof operators.$lte === "number") return value <= operators.$lte;
      return value instanceof Date && typeof operators.$lte !== "number" && value <= new Date(operators.$lte);
    }
    if (operators.$lt !== undefined) {
      if (typeof value === "number" && typeof operators.$lt === "number") return value < operators.$lt;
      return typeof value === "string" && typeof operators.$lt === "string" && value < operators.$lt;
    }
      if (operators.$gt !== undefined) return typeof value === "number" && value > operators.$gt;
    if (operators.$eq !== undefined) return value === operators.$eq;
    return value === testValue;
  }));
}

function fakeCollection() {
  const wallets = new Map<string, FakeWallet>();
  const games: Array<{
    userId: string;
    game: string;
    status: string;
    updatedAt: Date;
  }> = [];
  return {
    wallets,
    games,
    gameCollection: {
      find(filter: Record<string, unknown>) {
        const updatedAt = filter.updatedAt as { $gte: Date; $lt: Date };
        return {
          async toArray() {
            return games.filter(game =>
              game.userId === filter.userId
              && game.status === filter.status
              && game.updatedAt >= updatedAt.$gte
              && game.updatedAt < updatedAt.$lt);
          },
        };
      },
    },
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
      const set = update.$set as Record<string, unknown> | undefined;
      if (set) {
        for (const [field, value] of Object.entries(set)) {
          if (field.includes(".")) {
            const [parent, child] = field.split(".");
            const object = (wallet as unknown as Record<string, unknown>)[parent!] as Record<string, unknown> | undefined;
            const next = object ?? {};
            next[child!] = structuredClone(value);
            (wallet as unknown as Record<string, unknown>)[parent!] = next;
          } else {
            (wallet as unknown as Record<string, unknown>)[field] = structuredClone(value);
          }
        }
      }
      const addToSet = update.$addToSet as Record<string, string | { $each: string[] }> | undefined;
      const ownedItems = addToSet?.ownedProfileCosmetics;
      if (ownedItems) {
        wallet.ownedProfileCosmetics ??= [];
        const values = typeof ownedItems === "string" ? [ownedItems] : ownedItems.$each;
        for (const itemId of values) {
          if (!wallet.ownedProfileCosmetics.includes(itemId)) wallet.ownedProfileCosmetics.push(itemId);
        }
      }
      const unset = update.$unset as Record<string, string> | undefined;
      if (unset) {
        for (const field of Object.keys(unset)) {
          if (field.startsWith("equippedProfileCosmetics.")) {
            delete wallet.equippedProfileCosmetics?.[field.split(".")[1]!];
          }
        }
      }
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

test("casino results use clear, consistent Discord embeds without changing game amounts", () => {
  const blackjack = buildBlackjackEmbed(
    { wager: 100, netCoins: -100, dailyPlayRewardCoins: 50 },
    {
      playerCards: [{ rank: "10", suit: "♦" }, { rank: "2", suit: "♣" }, { rank: "10", suit: "♥" }],
      dealerCards: [{ rank: "J", suit: "♦" }, { rank: "4", suit: "♠" }, { rank: "J", suit: "♣" }],
    },
    true,
    "lose",
  ).toJSON();
  assert.match(blackjack.author?.name ?? "", /MAXIMEGPT.*CASINO/);
  assert.equal(blackjack.title, "🂡 Blackjack");
  assert.match(blackjack.description ?? "", /Défaite/);
  assert.match(blackjack.fields?.find(field => field.name.startsWith("🙋"))?.value ?? "", /10♦.*2♣.*10♥/);
  assert.equal(blackjack.fields?.find(field => field.name === "📊 Gain net")?.value, "**−100 pièces**");
  assert.equal(blackjack.fields?.find(field => field.name === "🎁 Bonus quotidien")?.value, "**+50 pièces**");

  const active = buildBlackjackEmbed(
    { wager: 100 },
    {
      playerCards: [{ rank: "A", suit: "♠" }, { rank: "8", suit: "♥" }],
      dealerCards: [{ rank: "9", suit: "♣" }, { rank: "K", suit: "♦" }],
    },
    false,
  ).toJSON();
  const dealerField = active.fields?.find(field => field.name.startsWith("🎩"))?.value ?? "";
  assert.match(dealerField, /🂠/);
  assert.match(dealerField, /Une carte est cachée/);
  assert.doesNotMatch(dealerField, /K♦/);

  const roulette = buildRouletteResultEmbed({
    number: 22,
    bet: "black",
    wager: 150,
    netCoins: 150,
    won: true,
    dailyPlayRewardCoins: 50,
  }).toJSON();
  assert.match(roulette.author?.name ?? "", /MAXIMEGPT.*CASINO/);
  assert.match(roulette.title ?? "", /22.*Noir/);
  assert.match(roulette.description ?? "", /pari est gagnant/);
  assert.equal(roulette.fields?.find(field => field.name === "🎯 Ton pari")?.value, "**Noir**");
  assert.equal(roulette.fields?.find(field => field.name === "📊 Gain net")?.value, "**+150 pièces**");

  const blackjackEn = buildBlackjackEmbed(
    { wager: 100, netCoins: -100, dailyPlayRewardCoins: 50 },
    {
      playerCards: [{ rank: "10", suit: "♦" }, { rank: "2", suit: "♣" }],
      dealerCards: [{ rank: "J", suit: "♦" }, { rank: "4", suit: "♠" }],
    },
    true,
    "lose",
    false,
  ).toJSON();
  assert.match(blackjackEn.description ?? "", /Defeat/);
  assert.equal(blackjackEn.fields?.find(field => field.name === "📊 Net gain")?.value, "**−100 coins**");
  assert.equal(blackjackEn.fields?.find(field => field.name === "🎁 Daily bonus")?.value, "**+50 coins**");
  assert.doesNotMatch(JSON.stringify(blackjackEn), /pièces|Gain net|Croupier/);

  const rouletteEn = buildRouletteResultEmbed({
    number: 22, bet: "odd", wager: 150, netCoins: 150, won: true, french: false,
  }).toJSON();
  assert.match(rouletteEn.title ?? "", /22.*Black/);
  assert.equal(rouletteEn.fields?.find(field => field.name === "🎯 Your bet")?.value, "**Odd**");
  assert.equal(rouletteEn.fields?.find(field => field.name === "📊 Net gain")?.value, "**+150 coins**");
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

test("game challenge periods use UTC days and Monday-based weeks", () => {
  assert.deepEqual(gameChallengePeriod("daily", new Date("2026-12-05T23:59:00.000Z")), {
    key: "2026-12-05",
    startsAt: new Date("2026-12-05T00:00:00.000Z"),
    endsAt: new Date("2026-12-06T00:00:00.000Z"),
  });
  assert.deepEqual(gameChallengePeriod("weekly", new Date("2026-12-06T23:59:00.000Z")), {
    key: "2026-11-30",
    startsAt: new Date("2026-11-30T00:00:00.000Z"),
    endsAt: new Date("2026-12-07T00:00:00.000Z"),
  });
  assert.deepEqual(challengeGameProgress(
    ["roulette", "roulette", "not-a-game", "blackjack"],
    2,
  ), {
    games: ["roulette", "blackjack"],
    progress: 2,
    complete: true,
  });
});

test("challenges count only this member's completed games and pay each period once", async () => {
  const collection = fakeCollection();
  let currentTime = new Date("2026-12-05T12:00:00.000Z");
  const wallet = createCasinoWalletService(
    () => collection as never,
    () => true,
    () => new Date(currentTime),
    () => collection.gameCollection as never,
  );
  await assert.rejects(
    wallet.claimGameChallenge("member", "daily", "2026-12-05"),
    /challenge is not complete/,
  );
  assert.equal(await wallet.balance("member"), 0);
  collection.games.push(
    { userId: "member", game: "roulette", status: "settled", updatedAt: new Date("2026-12-05T08:00:00.000Z") },
    { userId: "member", game: "shellgame", status: "settled", updatedAt: new Date("2026-12-05T09:00:00.000Z") },
    { userId: "member", game: "blackjack", status: "settled", updatedAt: new Date("2026-12-03T09:00:00.000Z") },
    { userId: "member", game: "blackjack", status: "settling", updatedAt: new Date("2026-12-05T10:00:00.000Z") },
    { userId: "member", game: "blackjack", status: "cancelled", updatedAt: new Date("2026-12-05T11:00:00.000Z") },
    { userId: "another-member", game: "blackjack", status: "settled", updatedAt: new Date("2026-12-05T11:30:00.000Z") },
  );

  const daily = await wallet.gameChallengeProgress("member", "daily");
  assert.deepEqual(daily, {
    games: ["roulette", "shellgame"],
    progress: 2,
    complete: true,
    claimed: false,
    periodKey: "2026-12-05",
    endsAt: new Date("2026-12-06T00:00:00.000Z"),
    boostsAvailable: 0,
  });
  const weekly = await wallet.gameChallengeProgress("member", "weekly");
  assert.deepEqual(weekly.games, ["roulette", "blackjack", "shellgame"]);
  assert.equal(weekly.complete, true);

  assert.deepEqual(await wallet.claimGameChallenge("member", "daily", daily.periodKey), {
    claimed: true, balance: 100, coins: 100,
  });
  assert.deepEqual(await wallet.claimGameChallenge("member", "daily", daily.periodKey), {
    claimed: false, balance: 100, coins: 0,
  });
  const weeklyClaims = await Promise.all([
    wallet.claimGameChallenge("member", "weekly", weekly.periodKey),
    wallet.claimGameChallenge("member", "weekly", weekly.periodKey),
  ]);
  assert.equal(weeklyClaims.filter(result => result.claimed).length, 1);
  assert.equal(weeklyClaims.reduce((total, result) => total + result.coins, 0), 250);
  assert.equal(await wallet.balance("member"), 350);
  assert.equal((await wallet.gameChallengeProgress("member", "daily")).claimed, true);

  currentTime = new Date("2026-12-06T00:01:00.000Z");
  await assert.rejects(
    wallet.claimGameChallenge("member", "daily", daily.periodKey),
    /period has expired/,
  );
  assert.equal(await wallet.balance("member"), 350);
});

test("profile cosmetics purchase atomically, equip only after owning, and cannot be charged twice", async () => {
  const collection = fakeCollection();
  const wallet = createCasinoWalletService(() => collection as never, () => true);
  assert.deepEqual(await wallet.profileCosmetics("new-member"), {
    ownedItemIds: [],
    equipped: {},
    challengeRewardBoosts: 0,
  });
  await wallet.change("member", 2_000, "seed-balance");

  assert.deepEqual(await wallet.buyProfileCosmetic("member", "banner-nebula", 1_200, "buy-banner"), {
    status: "purchased", balance: 800, applied: true,
  });
  assert.deepEqual(await wallet.buyProfileCosmetic("member", "banner-nebula", 1_200, "buy-banner"), {
    status: "purchased", balance: 800, applied: false,
  });
  assert.deepEqual(await wallet.buyProfileCosmetic("member", "banner-nebula", 1_200, "buy-again"), {
    status: "already_owned", balance: 800, applied: false,
  });
  assert.equal(await wallet.equipProfileCosmetic("member", "banner", "banner-nebula"), true);
  assert.equal(await wallet.equipProfileCosmetic("member", "theme", "theme-rose"), false);
  assert.deepEqual(await wallet.profileCosmetics("member"), {
    ownedItemIds: ["banner-nebula"],
    equipped: { banner: "banner-nebula" },
    challengeRewardBoosts: 0,
  });
  assert.equal(await wallet.equipProfileCosmetic("member", "banner", null), true);
  assert.deepEqual((await wallet.profileCosmetics("member")).equipped, {});
  assert.deepEqual(await wallet.buyProfileCosmetic("member", "theme-cyber", 900, "buy-theme"), {
    status: "insufficient", balance: 800, applied: false,
  });
  assert.equal(await wallet.balance("member"), 800);
});

test("profile basket checks out free and paid items atomically and charges only once", async () => {
  const collection = fakeCollection();
  const wallet = createCasinoWalletService(() => collection as never, () => true);
  await wallet.change("member", 1_000, "seed-basket");

  const basket = [
    { itemId: "theme-classic", price: 0 },
    { itemId: "badge-flame", price: 600 },
  ];
  assert.deepEqual(await wallet.checkoutProfileCosmetics("member", basket, "basket-1"), {
    status: "purchased",
    balance: 400,
    totalCost: 600,
    boostsAvailable: 0,
    applied: true,
  });
  assert.deepEqual(await wallet.checkoutProfileCosmetics("member", basket, "basket-1"), {
    status: "purchased",
    balance: 400,
    totalCost: 600,
    boostsAvailable: 0,
    applied: false,
  });
  assert.deepEqual((await wallet.profileCosmetics("member")).ownedItemIds, ["theme-classic", "badge-flame"]);

  assert.deepEqual(await wallet.checkoutProfileCosmetics("member", [
    { itemId: "title-newcomer", price: 0 },
    { itemId: "badge-rocket", price: 1_400 },
  ], "basket-too-expensive"), {
    status: "insufficient",
    balance: 400,
    totalCost: 1_400,
  });
  assert.deepEqual(await wallet.profileCosmetics("member"), {
    ownedItemIds: ["theme-classic", "badge-flame"],
    equipped: {},
    challengeRewardBoosts: 0,
  });

  assert.deepEqual(await wallet.checkoutProfileCosmetics("member", [
    { itemId: "theme-classic", price: 0 },
    { itemId: "badge-rocket", price: 1_400 },
  ], "basket-owned-item"), {
    status: "already_owned",
    balance: 400,
    totalCost: 1_400,
    itemIds: ["theme-classic"],
  });
  await assert.rejects(
    wallet.checkoutProfileCosmetics("member", [{ itemId: "badge-rocket", price: 1 }], "basket-invalid-price"),
    RangeError,
  );
  assert.equal(await wallet.balance("member"), 400);
});

test("a full challenge-token inventory blocks the whole basket without charging", async () => {
  const collection = fakeCollection();
  const wallet = createCasinoWalletService(() => collection as never, () => true);
  await wallet.change("member", 4_000, "seed-full-basket");
  await wallet.buyChallengeRewardBoost("member", "token-1", 100);
  await wallet.buyChallengeRewardBoost("member", "token-2", 100);
  await wallet.buyChallengeRewardBoost("member", "token-3", 100);

  assert.deepEqual(await wallet.checkoutProfileCosmetics("member", [
    { itemId: "badge-rocket", price: 1_400 },
    { itemId: "boost-challenge-x2", price: 100 },
  ], "basket-full-boost"), {
    status: "boost_full",
    balance: 3_700,
    totalCost: 1_500,
    boostsAvailable: 3,
  });
  assert.equal(await wallet.balance("member"), 3_700);
  assert.deepEqual((await wallet.profileCosmetics("member")).ownedItemIds, []);
});

test("challenge boosts are capped, optional, and double only the chosen fixed reward", async () => {
  const collection = fakeCollection();
  let currentTime = new Date("2026-12-05T12:00:00.000Z");
  const wallet = createCasinoWalletService(
    () => collection as never,
    () => true,
    () => new Date(currentTime),
    () => collection.gameCollection as never,
  );
  await wallet.change("member", 1_000, "seed-balance");

  assert.deepEqual(await wallet.buyChallengeRewardBoost("member", "boost-1", 100), {
    status: "purchased", balance: 900, boostsAvailable: 1, applied: true,
  });
  assert.deepEqual(await wallet.buyChallengeRewardBoost("member", "boost-1", 100), {
    status: "purchased", balance: 900, boostsAvailable: 1, applied: false,
  });
  assert.deepEqual(await wallet.buyChallengeRewardBoost("member", "boost-2", 100), {
    status: "purchased", balance: 800, boostsAvailable: 2, applied: true,
  });
  await wallet.buyChallengeRewardBoost("member", "boost-3", 100);
  assert.deepEqual(await wallet.buyChallengeRewardBoost("member", "boost-4", 100), {
    status: "full", balance: 700, boostsAvailable: 3, applied: false,
  });
  collection.games.push(
    { userId: "member", game: "roulette", status: "settled", updatedAt: currentTime },
    { userId: "member", game: "shellgame", status: "settled", updatedAt: currentTime },
    { userId: "member", game: "blackjack", status: "settled", updatedAt: currentTime },
  );
  const daily = await wallet.gameChallengeProgress("member", "daily");
  assert.equal(daily.boostsAvailable, 3);
  assert.deepEqual(await wallet.claimGameChallenge("member", "daily", daily.periodKey), {
    claimed: true, balance: 800, coins: 100,
  });
  assert.equal((await wallet.gameChallengeProgress("member", "weekly")).boostsAvailable, 3);

  const weekly = await wallet.gameChallengeProgress("member", "weekly");
  assert.deepEqual(await wallet.claimGameChallenge("member", "weekly", weekly.periodKey, true), {
    claimed: true, balance: 1_300, coins: 500, boosted: true,
  });
  assert.equal((await wallet.gameChallengeProgress("member", "weekly")).boostsAvailable, 2);
  assert.equal((await wallet.claimGameChallenge("member", "weekly", weekly.periodKey, true)).claimed, false);
  currentTime = new Date("2026-12-06T00:01:00.000Z");
  await assert.rejects(
    wallet.claimGameChallenge("other-member", "daily", "2026-12-05", true),
    /period has expired/,
  );
});
