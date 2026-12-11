import assert from "node:assert/strict";
import test from "node:test";
import { PermissionFlagsBits, type GuildMember } from "discord.js";
import {
  buildCasinoRoleShopEmbed,
  validateCasinoShopRole,
  validateCasinoTipAmount,
  validateShopPrice,
} from "../src/discord/casino-shop.js";
import {
  CASINO_NICKNAME_COOLDOWN_MS,
  CASINO_NICKNAME_PRICE,
  botCanChangeOwnNickname,
  canManageCasinoNicknameShop,
  createCasinoNicknameStateService,
  nicknameCooldownEndsAt,
  validateCasinoNickname,
  buildCasinoNicknamePreviewEmbed,
} from "../src/discord/casino-nickname-shop.js";
import {
  settleCasinoShopPurchase,
  type CasinoShopPurchaseState,
} from "../src/discord/casino-shop-logic.js";
import { InsufficientCoinsError } from "../src/discord/casino-store.js";
import {
  casinoBalanceReply,
  casinoDailyAlreadyReply,
  casinoDailyClaimedReply,
  casinoTipReply,
} from "../src/discord/casino-command.js";
import { formatCasinoCoins } from "../src/discord/casino-visuals.js";
import {
  buildGameChallengesReply,
  casinoChallengeIncompleteReply,
  casinoChallengeRewardReply,
} from "../src/discord/casino-challenges.js";
import { casinoRouletteReply } from "../src/discord/casino-roulette.js";
import { validateWager } from "../src/discord/casino-shared.js";
import { blackjackButtons, casinoBlackjackReply } from "../src/discord/casino-blackjack.js";

function shopRole(options: {
  id?: string;
  managed?: boolean;
  permissionBits?: bigint;
  position?: number;
} = {}) {
  return {
    id: options.id ?? "cosmetic-role",
    managed: options.managed ?? false,
    permissions: { bitfield: options.permissionBits ?? 0n },
    position: options.position ?? 2,
  } as Parameters<typeof validateCasinoShopRole>[0];
}

test("shop accepts only permission-free roles beneath the bot", () => {
  assert.equal(validateCasinoShopRole(shopRole(), "guild", 5), null);
  assert.match(validateCasinoShopRole(shopRole({ id: "guild" }), "guild", 5) ?? "", /@everyone/);
  assert.match(validateCasinoShopRole(shopRole({ managed: true }), "guild", 5) ?? "", /géré/);
  assert.match(validateCasinoShopRole(shopRole({ permissionBits: 1n }), "guild", 5) ?? "", /sans permission/);
  assert.match(validateCasinoShopRole(shopRole({ position: 5 }), "guild", 5) ?? "", /sous le rôle/);
});

test("coin shop prices and tips enforce their configured bounds", () => {
  assert.equal(validateShopPrice(1), null);
  assert.equal(validateShopPrice(100_000), null);
  assert.ok(validateShopPrice(0));
  assert.ok(validateShopPrice(100_001));
  assert.equal(validateCasinoTipAmount(1), null);
  assert.equal(validateCasinoTipAmount(5_000), null);
  assert.ok(validateCasinoTipAmount(0));
  assert.ok(validateCasinoTipAmount(5_001));
});

test("a failed role grant refunds exactly once and resumes only the refund", async () => {
  let balance = 100;
  let state: CasinoShopPurchaseState = "pending";
  let grantCalls = 0;
  let refundCalls = 0;
  let debitApplied = false;
  let refundApplied = false;

  const base = {
    debit: async () => {
      if (!debitApplied) {
        if (balance < 40) throw new InsufficientCoinsError(balance);
        balance -= 40;
        debitApplied = true;
      }
    },
    grantRole: async () => {
      grantCalls += 1;
      throw new Error("Discord role hierarchy rejected the grant");
    },
    markInsufficient: async () => {
      state = "rejected";
      return true;
    },
    markRefundPending: async () => {
      if (state !== "pending") return false;
      state = "refund_pending";
      return true;
    },
    refund: async () => {
      refundCalls += 1;
      if (!refundApplied && refundCalls === 1) throw new Error("temporary database error");
      if (!refundApplied) {
        balance += 40;
        refundApplied = true;
      }
    },
    markRejected: async () => {
      if (state !== "refund_pending") return false;
      state = "rejected";
      return true;
    },
    markOwned: async () => {
      state = "owned";
      return true;
    },
    getState: async () => state,
  };

  assert.deepEqual(await settleCasinoShopPurchase({
    ...base,
    startingState: "pending",
  }), { status: "refund_pending" });
  assert.equal(balance, 60);
  assert.equal(state, "refund_pending");

  assert.deepEqual(await settleCasinoShopPurchase({
    ...base,
    startingState: "refund_pending",
    debit: async () => { throw new Error("refund recovery must not debit"); },
    grantRole: async () => { throw new Error("refund recovery must not grant"); },
  }), { status: "role_failed_refunded" });
  assert.equal(balance, 100);
  assert.equal(state, "rejected");
  assert.equal(grantCalls, 1);
  assert.equal(refundCalls, 2);
});

test("insufficient balance never calls Discord role assignment", async () => {
  let grantCalls = 0;
  const result = await settleCasinoShopPurchase({
    startingState: "pending",
    debit: async () => { throw new InsufficientCoinsError(12); },
    grantRole: async () => { grantCalls += 1; },
    markInsufficient: async () => true,
    markRefundPending: async () => true,
    refund: async () => undefined,
    markRejected: async () => true,
    markOwned: async () => true,
    getState: async () => null,
  });
  assert.deepEqual(result, { status: "insufficient", balance: 12 });
  assert.equal(grantCalls, 0);
});

test("bot nickname input is trimmed, bounded, and cannot contain mentions", () => {
  assert.deepEqual(validateCasinoNickname("  MaximeGPT  "), { valid: true, nickname: "MaximeGPT" });
  assert.deepEqual(validateCasinoNickname(""), { valid: false, reason: "empty" });
  assert.deepEqual(validateCasinoNickname("@" + "everyone"), { valid: false, reason: "mention" });
  assert.deepEqual(validateCasinoNickname("Maxime\nGPT"), { valid: false, reason: "control" });
  assert.deepEqual(validateCasinoNickname("x".repeat(33)), { valid: false, reason: "too_long" });
  assert.equal(validateCasinoNickname("x".repeat(32)).valid, true);
});

test("role shop cards are bilingual, compact, and state that roles grant no permissions", () => {
  const french = buildCasinoRoleShopEmbed(true, [
    { name: "💎 VIP", price: 1200 },
    { name: null, price: 500 },
  ]).toJSON();
  assert.match(french.author?.name ?? "", /MAXIMEGPT.*BOUTIQUE/);
  assert.match(french.description ?? "", /1\u202f200 pièces/);
  assert.match(french.description ?? "", /à retirer par un admin/);
  assert.match(french.footer?.text ?? "", /n’accordent aucune permission/);
  assert.doesNotMatch(JSON.stringify(french), /solde global|balance/);

  const english = buildCasinoRoleShopEmbed(false, [{ name: "@everyone", price: 500 }]).toJSON();
  assert.match(english.author?.name ?? "", /MAXIMEGPT.*SHOP/);
  assert.match(english.description ?? "", /coins/);
  assert.doesNotMatch(english.description ?? "", /@everyone/);
  const empty = buildCasinoRoleShopEmbed(false, []).toJSON();
  assert.match(empty.description ?? "", /shop is empty/);
});

test("nickname purchase preview uses the shared visual style in French and English", () => {
  const french = buildCasinoNicknamePreviewEmbed({
    guildName: "Serveur",
    currentNickname: "MaximeGPT",
    proposedNickname: "Max ⭐",
    french: true,
  }).toJSON();
  assert.match(french.author?.name ?? "", /MAXIMEGPT.*BOUTIQUE/);
  assert.match(french.title ?? "", /Changement de surnom/);
  assert.match(french.description ?? "", /20 000 pièces/);
  assert.match(french.footer?.text ?? "", /Débit après confirmation/);

  const english = buildCasinoNicknamePreviewEmbed({
    guildName: "Server @everyone",
    currentNickname: "MaximeGPT",
    proposedNickname: "Max",
    french: false,
  }).toJSON();
  assert.match(english.title ?? "", /Change nickname/);
  assert.match(english.description ?? "", /20,000 coins/);
  assert.doesNotMatch(english.description ?? "", /@everyone/);
});

test("nickname changes require the bot's own ChangeNickname permission", () => {
  const allowed = {
    permissions: { has: (permission: bigint) => permission === PermissionFlagsBits.ChangeNickname },
  } as unknown as GuildMember;
  const denied = { permissions: { has: () => false } } as unknown as GuildMember;
  assert.equal(botCanChangeOwnNickname(allowed), true);
  assert.equal(botCanChangeOwnNickname(denied), false);
  const admin = { has: (permission: bigint) => permission === PermissionFlagsBits.ManageGuild };
  assert.equal(canManageCasinoNicknameShop(admin), true);
  assert.equal(canManageCasinoNicknameShop(denied.permissions), false);
  assert.equal(canManageCasinoNicknameShop(null), false);
});

function fakeGuildCollection() {
  const documents = new Map<string, Record<string, any>>();
  const getPath = (object: Record<string, any>, path: string): any =>
    path.split(".").reduce((value, part) => value?.[part], object as any);
  const setPath = (object: Record<string, any>, path: string, value: any) => {
    const parts = path.split(".");
    const last = parts.pop()!;
    let target: Record<string, any> = object;
    for (const part of parts) target = (target[part] ??= {});
    target[last] = value;
  };
  const matches = (document: Record<string, any>, filter: Record<string, any>): boolean => {
    for (const [key, expected] of Object.entries(filter)) {
      if (key === "$or") {
        if (!(expected as Record<string, any>[]).some(branch => matches(document, branch))) return false;
        continue;
      }
      const actual = getPath(document, key);
      if (expected && typeof expected === "object" && "$exists" in expected) {
        if ((actual !== undefined) !== Boolean((expected as any).$exists)) return false;
      } else if (expected && typeof expected === "object" && "$lte" in expected) {
        if (!(actual instanceof Date) || actual > (expected as any).$lte) return false;
      } else if (actual !== expected) {
        return false;
      }
    }
    return true;
  };
  const collection = {
    findOne: async (filter: Record<string, any>) => documents.get(filter._id) ?? null,
    updateOne: async (
      filter: Record<string, any>,
      update: Record<string, any>,
      options?: { upsert?: boolean },
    ) => {
      let document = documents.get(filter._id);
      if (!document && options?.upsert) {
        document = { _id: filter._id };
        documents.set(filter._id, document);
      }
      if (!document || !matches(document, filter)) return { matchedCount: 0 };
      for (const [key, value] of Object.entries(update.$set ?? {})) setPath(document, key, value);
      for (const key of Object.keys(update.$unset ?? {})) {
        const parts = key.split(".");
        const last = parts.pop()!;
        const parent = parts.reduce((value, part) => value?.[part], document as any);
        if (parent) delete parent[last];
      }
      return { matchedCount: 1 };
    },
  };
  return { collection, documents };
}

test("nickname purchases reserve atomically and enforce a per-server seven-day cooldown", async () => {
  const { collection, documents } = fakeGuildCollection();
  const now = new Date("2026-12-05T12:00:00Z");
  const state = createCasinoNicknameStateService(() => collection as never, () => true, () => now);
  assert.equal(CASINO_NICKNAME_PRICE, 20_000);
  assert.equal(CASINO_NICKNAME_COOLDOWN_MS, 7 * 24 * 60 * 60 * 1000);

  await state.setEnabled("guild-a", true);
  await state.setEnabled("guild-b", true);
  const pending = (attemptId: string) => ({
    attemptId,
    userId: "member",
    nickname: `Name ${attemptId}`,
    previousNickname: null,
    price: CASINO_NICKNAME_PRICE,
    status: "processing" as const,
    createdAt: now,
  });
  const concurrent = await Promise.all([
    state.reserve("guild-a", pending("first")),
    state.reserve("guild-a", pending("second")),
  ]);
  assert.deepEqual(concurrent.map(result => result.status).sort(), ["busy", "reserved"]);
  const reservedId = concurrent[0]?.status === "reserved" ? "first" : "second";
  assert.equal(await state.finish("guild-a", reservedId), true);
  assert.deepEqual(await state.reserve("guild-a", pending("too-soon")), {
    status: "cooldown",
    retryAt: new Date(now.getTime() + CASINO_NICKNAME_COOLDOWN_MS),
  });
  assert.deepEqual(await state.reserve("guild-b", pending("other-server")), { status: "reserved" });
  assert.equal(
    nicknameCooldownEndsAt(documents.get("guild-a")?.casinoNicknameLastChangedAt)?.getTime(),
    now.getTime() + CASINO_NICKNAME_COOLDOWN_MS,
  );
});

test("a rejected nickname change refunds coins and does not start the cooldown", async () => {
  let balance = CASINO_NICKNAME_PRICE;
  let purchaseState: CasinoShopPurchaseState = "pending";
  let lastChangedAt: Date | null = null;
  const result = await settleCasinoShopPurchase({
    startingState: "pending",
    debit: async () => {
      balance -= CASINO_NICKNAME_PRICE;
    },
    grantRole: async () => {
      throw new Error("Discord refused ChangeNickname");
    },
    markInsufficient: async () => true,
    markRefundPending: async () => {
      purchaseState = "refund_pending";
      return true;
    },
    refund: async () => {
      balance += CASINO_NICKNAME_PRICE;
    },
    markRejected: async () => {
      purchaseState = "rejected";
      return true;
    },
    markOwned: async () => {
      lastChangedAt = new Date();
      purchaseState = "owned";
      return true;
    },
    getState: async () => purchaseState,
  });
  assert.deepEqual(result, { status: "role_failed_refunded" });
  assert.equal(balance, CASINO_NICKNAME_PRICE);
  assert.equal(lastChangedAt, null);
});

import { CasinoShopRoleError, casinoShopRoleErrorMessage } from "../src/discord/casino-shop.js";

test("shop role errors: user-facing French kept, raw provider errors genericised", () => {
  assert.equal(
    casinoShopRoleErrorMessage(new CasinoShopRoleError("Ce rôle n’existe plus sur le serveur.")),
    "Ce rôle n’existe plus sur le serveur.",
  );
  const raw = new Error("Missing Permissions (50013) GET /guilds/123/roles/456");
  const shown = casinoShopRoleErrorMessage(raw);
  assert.match(shown, /^Impossible de vérifier ce rôle/);
  assert.doesNotMatch(shown, /Missing Permissions|50013|\/guilds\//);
  assert.match(casinoShopRoleErrorMessage("weird"), /^Impossible de vérifier ce rôle/);
});

test("shop validation and errors are available in English for anglophone users", () => {
  assert.match(validateCasinoShopRole(shopRole({ id: "guild" }), "guild", 5, false) ?? "", /@everyone role cannot be sold/);
  assert.match(validateCasinoShopRole(shopRole({ managed: true }), "guild", 5, false) ?? "", /managed by Discord/);
  assert.match(validateCasinoShopRole(shopRole({ permissionBits: 1n }), "guild", 5, false) ?? "", /without Discord permissions/);
  assert.match(validateCasinoShopRole(shopRole({ position: 5 }), "guild", 5, false) ?? "", /below the bot's highest role/);
  assert.match(validateShopPrice(0, false) ?? "", /price must be between 1 and/);
  assert.match(validateCasinoTipAmount(0, false) ?? "", /tip must be between 1 and/);
  const raw = new Error("Missing Permissions (50013) GET /guilds/123/roles/456");
  const shown = casinoShopRoleErrorMessage(raw, false);
  assert.match(shown, /^I couldn't verify this role/);
  assert.doesNotMatch(shown, /Missing Permissions|50013|\/guilds\//);
  // French remains the default for existing callers.
  assert.match(validateShopPrice(0) ?? "", /Le prix doit être compris/);
});

test("casino balance, daily and tip replies are available in English", () => {
  assert.match(casinoBalanceReply(1_234, false), /Global balance: \*\*1,234 coins\*\*/);
  assert.match(casinoBalanceReply(1_234, false), /first finished game of the day/);
  assert.match(casinoDailyClaimedReply(500, false), /free coins! Your balance is now \*\*500 coins\*\*/);
  assert.match(casinoDailyAlreadyReply(new Date(0), false), /already claimed your daily coins/);
  const tip = casinoTipReply(1_000, 2_500, 300, false, false);
  assert.match(tip, /virtual tip of \*\*1,000 coins\*\* \(this tip was already recorded\)/);
  assert.match(tip, /given \*\*2,500 coins\*\* in total/);
  assert.match(tip, /doesn't actually change my AI capabilities/);
  assert.equal(formatCasinoCoins(1, false), "1 coin");
  // French remains the default for existing callers.
  assert.match(casinoBalanceReply(1_234), /Solde global/);
  assert.match(casinoTipReply(10, 10, 5, true), /Merci pour ton tip virtuel/);
  assert.equal(formatCasinoCoins(1), "1 pièce");
});

test("casino challenges list and claim replies are available in English", () => {
  const status = (over: Record<string, unknown>) => ({
    games: [], progress: 0, complete: false, claimed: false,
    periodKey: "2026-12-11", endsAt: new Date(0), boostsAvailable: 1, ...over,
  }) as Parameters<typeof buildGameChallengesReply>[0][number];
  const reply = buildGameChallengesReply([
    status({ games: ["roulette", "blackjack"], progress: 2, complete: true }),
    status({}),
  ], false);
  assert.match(reply, /Game challenges/);
  assert.match(reply, /Daily · 100 coins.*Finish a game in two different games/);
  assert.match(reply, /Ready to claim with `\/casino reclamer periode:daily`/);
  assert.match(reply, /Weekly · 250 coins.*Finish a game in each of the three games/);
  assert.match(reply, /Finished games: none/);
  assert.match(reply, /×2 challenge tokens available: \*\*1\*\*/);
  assert.match(casinoChallengeIncompleteReply("weekly", 1, 3, false), /Weekly challenge: progress \*\*1\/3\*\*/);
  assert.match(casinoChallengeRewardReply(200, 700, true, false), /Challenge complete with the ×2 token: \*\*\+200 coins\*\*/);
  // French remains the default for existing callers.
  assert.match(buildGameChallengesReply([status({}), status({})]), /Défis de jeu/);
  assert.match(casinoChallengeRewardReply(100, 700, false), /Défi terminé/);
});

test("roulette validation and state replies are available in English", () => {
  assert.match(validateWager(0, false) ?? "", /wager must be a whole number between 1 and 5,000 coins/);
  assert.equal(validateWager(100, false), null);
  assert.match(casinoRouletteReply("unknownBet", false), /bet type isn't recognized/);
  assert.match(casinoRouletteReply("numberRequired", false), /also provide `numero` between 0 and 36/);
  assert.match(casinoRouletteReply("gameInProgress", false), /already have a game in progress/);
  assert.match(casinoRouletteReply("alreadySettled", false), /already settled/);
  assert.match(casinoRouletteReply("cancelled", false), /cancelled and its wager was refunded/);
  // French remains the default for existing callers.
  assert.match(validateWager(0) ?? "", /La mise doit être un nombre entier/);
  assert.match(casinoRouletteReply("rejected"), /Mise refusée/);
});

test("blackjack buttons and state replies are available in English", () => {
  const labels = blackjackButtons("game-1", false, false)[0]!.components
    .map(button => (button.data as { label?: string }).label);
  assert.deepEqual(labels, ["Hit", "Stand"]);
  assert.match(casinoBlackjackReply("gameInProgress", false), /already have a game in progress/);
  assert.match(casinoBlackjackReply("invalidAction", false), /Invalid blackjack action/);
  assert.match(casinoBlackjackReply("notYours", false), /doesn't belong to you/);
  assert.match(casinoBlackjackReply("expiredRefunded", false), /game expired\. Your wager was refunded/);
  assert.match(casinoBlackjackReply("alreadyHandled", false), /already handled/);
  // French remains the default for existing callers.
  const frenchLabels = blackjackButtons("game-1")[0]!.components
    .map(button => (button.data as { label?: string }).label);
  assert.deepEqual(frenchLabels, ["Tirer", "Rester"]);
  assert.match(casinoBlackjackReply("notActive"), /n’est plus active/);
});
