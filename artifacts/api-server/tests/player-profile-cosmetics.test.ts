import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import { AttachmentBuilder, type Message } from "discord.js";
import {
  buildProfileCosmeticShopComponents,
  buildProfileCosmeticInventoryEmbed,
  buildProfileCosmeticCartPayload,
  buildProfileCosmeticShopEmbed,
  handleProfilePrefixSubcommand,
  loadProfileBannerAttachment,
  resolveProfilePreviewStyle,
  resolveProfileStyle,
} from "../src/discord/player-profile-cosmetics.js";
import { CasinoStorageUnavailableError, casinoWallet } from "../src/discord/casino-store.js";
import { buildPlayerProfilePreviewEmbed } from "../src/discord/player-profile.js";
import {
  findProfileCosmeticItem,
  PROFILE_COSMETIC_CATALOG,
  type ProfileCosmeticSlot,
} from "../src/discord/profile-cosmetics-catalog.js";

function createPrefixShopHarness() {
  const handlers = new Map<string, (...args: any[]) => Promise<void>>();
  const sent: unknown[] = [];
  const shopMessage = {
    id: "shop-message-test",
    createMessageComponentCollector: () => ({
      on: (event: string, handler: (...args: any[]) => Promise<void>) => {
        handlers.set(event, handler);
      },
    }),
  } as unknown as Message;
  const message = {
    guildId: null,
    author: { id: "profile-shop-test-user" },
    reply: async (payload: unknown) => {
      sent.push(payload);
      return shopMessage;
    },
  } as unknown as Message;
  return { handlers, message, sent };
}

function shopSelect(customId: string, value: string, updates: unknown[], replies: unknown[] = []) {
  return {
    customId,
    values: [value],
    user: { id: "profile-shop-test-user" },
    isStringSelectMenu: () => true,
    isButton: () => false,
    update: async (payload: unknown) => { updates.push(payload); },
    reply: async (payload: unknown) => { replies.push(payload); },
  };
}

function shopButton(
  customId: string,
  logs: { replies: unknown[]; updates: unknown[]; followUps: unknown[]; edits: unknown[] },
  id = `interaction-${customId}`,
) {
  return {
    customId,
    id,
    user: { id: "profile-shop-test-user" },
    deferred: false,
    replied: false,
    isStringSelectMenu: () => false,
    isButton: () => true,
    update: async (payload: unknown) => { logs.updates.push(payload); },
    reply: async (payload: unknown) => { logs.replies.push(payload); },
    deferUpdate: async () => undefined,
    followUp: async (payload: unknown) => { logs.followUps.push(payload); },
    editReply: async (payload: unknown) => { logs.edits.push(payload); },
  };
}

const EMPTY_PROFILE_COSMETICS = {
  ownedItemIds: [] as string[],
  equipped: {} as Partial<Record<ProfileCosmeticSlot, string>>,
  challengeRewardBoosts: 0,
};

test("profile shop shows concise product details without exposing internal IDs", () => {
  assert.equal(findProfileCosmeticItem("Rising Star")?.id, "title-starlight");
  assert.equal(PROFILE_COSMETIC_CATALOG.length, 25, "slash command choices must stay within Discord's 25-choice limit");
  const snapshot = { ownedItemIds: [], equipped: {}, challengeRewardBoosts: 0 };
  for (const item of PROFILE_COSMETIC_CATALOG) {
    const embed = buildProfileCosmeticShopEmbed(true, snapshot, item.id).toJSON();
    assert.match(embed.author?.name ?? "", /MAXIMEGPT.*BOUTIQUE DE PROFIL/);
    const text = `${embed.title}\n${embed.description}\n${embed.fields?.map(field => `${field.name}\n${field.value}`).join("\n")}`;
    assert.ok(text.includes(item.name), `Missing product name ${item.id}`);
    assert.ok(text.includes(item.price === 0 ? "Gratuit" : item.price.toLocaleString("fr-FR")), `Missing price for ${item.id}`);
    assert.match(text, /Prix/);
    assert.ok(!text.includes(item.id), `Shop should not show internal ID ${item.id}`);
    assert.ok((embed.fields?.length ?? 0) <= 25);
    assert.ok(
      (embed.title?.length ?? 0)
      + (embed.description?.length ?? 0)
      + (embed.fields?.reduce((total, field) => total + field.name.length + field.value.length, 0) ?? 0)
      <= 6000,
      `Product card ${item.id} exceeds Discord embed limits`,
    );
  }
  const boost = buildProfileCosmeticShopEmbed(true, snapshot, "boost-challenge-x2").toJSON();
  assert.match(JSON.stringify(boost), /Ne change pas le hasard des jeux/);
  const oneBoost = buildProfileCosmeticShopEmbed(true, {
    ...snapshot,
    challengeRewardBoosts: 1,
  }, "boost-challenge-x2").toJSON();
  assert.match(JSON.stringify(oneBoost), /1\/3 jeton\(s\) en inventaire/);
  const english = buildProfileCosmeticShopEmbed(false, snapshot, "banner-nebula").toJSON();
  assert.match(`${english.title}\n${english.description}`, /Nebula/);
});

test("shop category and product menus offer basket, equipment and inventory actions", () => {
  const fresh = { ownedItemIds: [], equipped: {}, challengeRewardBoosts: 0 };
  const componentRows = buildProfileCosmeticShopComponents(true, fresh, "banner", "banner-nebula");
  const serializedRows = componentRows.map(row => row.toJSON());
  const serialized = JSON.stringify(serializedRows);
  assert.equal(serializedRows.length, 3);
  assert.ok(serializedRows.every(row => row.components.length <= 5));
  assert.match(serialized, /profile-shop-category/);
  assert.match(serialized, /profile-shop-item/);
  assert.match(serialized, /Bannières/);
   assert.match(serialized, /Ajouter au panier/);
  assert.match(serialized, /Équiper/);
  assert.match(serialized, /Mon inventaire/);
   assert.match(serialized, /Panier/);
  assert.match(serialized, /profile-shop-preview/);
  assert.match(serialized, /Aperçu de la fiche/);

  const owned = buildProfileCosmeticShopComponents(true, {
    ownedItemIds: ["theme-rose"],
    equipped: { theme: "theme-rose" },
    challengeRewardBoosts: 0,
  }, "theme", "theme-rose");
  const ownedSerialized = JSON.stringify(owned.map(row => row.toJSON()));
  assert.match(ownedSerialized, /Déjà acquis/);
  assert.match(ownedSerialized, /Déjà équipé/);
});

test("full-card preview combines the selected cosmetic with the existing loadout without changing it", () => {
  const snapshot = {
    ownedItemIds: ["banner-nebula", "badge-crown"],
    equipped: { banner: "banner-nebula", badge: "badge-crown" },
    challengeRewardBoosts: 0,
  };
  const style = resolveProfilePreviewStyle(snapshot, "theme-cyber");

  assert.equal(style.banner?.id, "banner-nebula");
  assert.equal(style.theme?.id, "theme-cyber");
  assert.equal(style.badge?.id, "badge-crown");
  assert.deepEqual(snapshot.equipped, { banner: "banner-nebula", badge: "badge-crown" });
  assert.deepEqual(snapshot.ownedItemIds, ["banner-nebula", "badge-crown"]);

  const embed = buildPlayerProfilePreviewEmbed({
    displayName: "Player",
    avatarUrl: "https://cdn.discordapp.com/avatars/3/avatar.png",
    language: "en",
    languageLabel: "🇬🇧 English",
    isSelf: true,
    accountCreatedAt: new Date("2025-01-01T00:00:00.000Z"),
    guildJoinedAt: null,
    guildName: "Server",
    quests: {
      totalPoints: 900,
      completedCount: 5,
      activeCount: 2,
      levelTitle: "Expert",
      levelNum: 5,
      nextThreshold: 1000,
      progressBar: "████████░░",
    },
    casino: { gamesPlayed: 2, wins: 1, netCoins: 50 },
    casinoStatsState: "available",
    profileVisibility: { quests: false, games: false },
  }, style).toJSON();

  assert.equal(embed.color, 0x60a5fa);
  assert.equal(embed.image?.url, "attachment://profile-banner.gif");
  assert.match(embed.author?.name ?? "", /👑 Player/);
  assert.deepEqual((embed.fields ?? []).map(field => field.name), ["🪪 ON DISCORD"]);
  assert.doesNotMatch(JSON.stringify(embed), /900|1000|Expert|First quest|First game/);
});

test("free products are marked clearly and the basket totals products without showing IDs", () => {
  const snapshot = { ownedItemIds: [], equipped: {}, challengeRewardBoosts: 0 };
  const freeItem = buildProfileCosmeticShopEmbed(true, snapshot, "theme-classic").toJSON();
  assert.match(JSON.stringify(freeItem), /Gratuit/);

  const cart = buildProfileCosmeticCartPayload(true, ["theme-classic", "badge-flame"]).embeds[0]!.toJSON();
  assert.match(cart.author?.name ?? "", /MAXIMEGPT.*PANIER/);
  const cartText = `${cart.title}\n${cart.description}\n${cart.fields?.map(field => `${field.name}: ${field.value}`).join("\n")}`;
  assert.match(cartText, /Classique/);
  assert.match(cartText, /Flamme/);
  assert.match(cartText, /600 pièces/);
  assert.match(JSON.stringify(cart), /Total/);
  assert.doesNotMatch(cartText, /theme-classic|badge-flame/);
  assert.match(JSON.stringify(buildProfileCosmeticCartPayload(true, []).components), /Valider le panier/);
});

test("profile loadout only displays owned items equipped in the matching slot", () => {
  const style = resolveProfileStyle({
    ownedItemIds: ["banner-nebula", "theme-cyber", "title-legend", "badge-crown", "boost-challenge-x2"],
    equipped: {
      banner: "banner-nebula",
      theme: "banner-nebula",
      title: "title-legend",
      badge: "badge-crown",
    },
    challengeRewardBoosts: 1,
  });
  assert.equal(style.banner?.id, "banner-nebula");
  assert.equal(style.theme, null);
  assert.equal(style.title?.titleText, "Légende du serveur");
  assert.equal(style.badge?.emoji, "👑");
  assert.equal(style.banner?.bannerFile, "nebula.gif");

  const inventory = buildProfileCosmeticInventoryEmbed({
    ownedItemIds: ["banner-nebula", "boost-challenge-x2"],
    equipped: { banner: "banner-nebula" },
    challengeRewardBoosts: 1,
  }, true).toJSON();
  assert.match(inventory.author?.name ?? "", /MAXIMEGPT.*INVENTAIRE/);
  assert.ok(inventory.fields?.some(field => field.name === "Jetons défi ×2" && field.value === "1"));
  assert.ok(inventory.fields?.some(field => field.name === "Équipement actuel" && field.value.includes("Nébuleuse")));
});

test("purchased banner assets are valid lightweight animated GIFs attachable to Discord", async () => {
  for (const item of PROFILE_COSMETIC_CATALOG.filter(entry => entry.kind === "banner")) {
    assert.ok(item.bannerFile);
    const file = path.join(process.cwd(), "public", "profile-cosmetics", item.bannerFile);
    const buffer = await readFile(file);
    assert.ok(buffer.length < 700_000, `${item.bannerFile} is too large to attach repeatedly`);
    const metadata = await sharp(buffer, { animated: true }).metadata();
    assert.equal(metadata.format, "gif");
    assert.equal(metadata.width, 560);
    assert.ok((metadata.pages ?? 0) >= 12, `${item.bannerFile} must contain multiple animation frames`);
    const attachment = await loadProfileBannerAttachment(item);
    assert.ok(attachment instanceof AttachmentBuilder);
  }
});

test("!profile shop opens and keeps category, preview, basket, and checkout usable", async (t) => {
  const originalProfileCosmetics = casinoWallet.profileCosmetics;
  const originalCheckout = casinoWallet.checkoutProfileCosmetics;
  let ownedItemIds: string[] = [];
  let checkoutCalls = 0;
  const operationIds: string[] = [];
  casinoWallet.profileCosmetics = async () => ({
    ...EMPTY_PROFILE_COSMETICS,
    ownedItemIds: [...ownedItemIds],
  });
  casinoWallet.checkoutProfileCosmetics = async (_userId, items, operationId) => {
    checkoutCalls++;
    operationIds.push(operationId);
    assert.deepEqual(items, [{ itemId: "theme-cyber", price: 500 }]);
    ownedItemIds = items.map(item => item.itemId);
    return {
      status: "purchased",
      balance: 1_000,
      totalCost: 500,
      boostsAvailable: 0,
      applied: true,
    };
  };
  t.after(() => {
    casinoWallet.profileCosmetics = originalProfileCosmetics;
    casinoWallet.checkoutProfileCosmetics = originalCheckout;
  });

  const harness = createPrefixShopHarness();
  assert.equal(await handleProfilePrefixSubcommand(harness.message, ["shop"], async () => ({
    displayName: "Player",
    avatarUrl: "https://cdn.discordapp.com/avatars/3/avatar.png",
    language: "en",
    languageLabel: "🇬🇧 English",
    isSelf: true,
    accountCreatedAt: new Date("2025-01-01T00:00:00.000Z"),
    guildJoinedAt: null,
    guildName: null,
    quests: null,
    casino: null,
    casinoStatsState: "no-server",
  })), true);
  assert.equal(harness.sent.length, 1, "shop opening should send one interactive message");
  assert.ok((harness.sent[0] as { files?: unknown[] }).files?.length, "initial banner preview should be attached");
  const collect = harness.handlers.get("collect");
  assert.ok(collect, "shop should register its interaction collector");

  const logs = { replies: [] as unknown[], updates: [] as unknown[], followUps: [] as unknown[], edits: [] as unknown[] };
  await collect!(shopSelect("profile-shop-category", "theme", logs.updates));
  await collect!(shopSelect("profile-shop-item", "theme-cyber", logs.updates));

  await collect!(shopButton("profile-shop-preview", logs));
  assert.match(JSON.stringify(logs.replies), /Player/);
  assert.match(JSON.stringify(logs.replies), /ephemeral/);

  await collect!(shopButton("profile-shop-add", logs));
  await collect!(shopButton("profile-shop-cart", logs));
  assert.match(JSON.stringify(logs.updates), /Ton panier|Your basket/);
  assert.match(JSON.stringify(logs.updates), /500 pièces|500 coins/);
  assert.equal(checkoutCalls, 0, "adding or viewing a basket must not charge coins");

  await collect!(shopSelect("profile-cart-remove", "theme-cyber", logs.updates));
  assert.match(JSON.stringify(logs.updates.at(-1)), /Ton panier est vide|Your basket is empty/);
  await collect!(shopButton("profile-cart-continue", logs));
  await collect!(shopButton("profile-shop-add", logs));
  await collect!(shopButton("profile-shop-cart", logs));
  await collect!(shopButton("profile-cart-clear", logs));
  assert.equal(checkoutCalls, 0, "removing or clearing a basket must not charge coins");

  await collect!(shopButton("profile-cart-continue", logs));
  await collect!(shopButton("profile-shop-add", logs));
  await collect!(shopButton("profile-shop-cart", logs));
  await collect!(shopButton("profile-cart-checkout", logs));
  assert.equal(checkoutCalls, 1, "coins are charged only by the explicit checkout action");
  assert.equal(operationIds[0], "profile-cart:shop-message-test:5");
  assert.match(JSON.stringify(logs.followUps), /Panier validé|Basket checked out/);
  assert.match(JSON.stringify(logs.edits), /Déjà à toi|Owned/);
});

test("an uncertain basket checkout can be retried without charging twice", async (t) => {
  const originalProfileCosmetics = casinoWallet.profileCosmetics;
  const originalCheckout = casinoWallet.checkoutProfileCosmetics;
  const processedOperations = new Set<string>();
  const operationIds: string[] = [];
  let ownedItemIds: string[] = [];
  let debits = 0;
  casinoWallet.profileCosmetics = async () => ({
    ...EMPTY_PROFILE_COSMETICS,
    ownedItemIds: [...ownedItemIds],
  });
  casinoWallet.checkoutProfileCosmetics = async (_userId, items, operationId) => {
    operationIds.push(operationId);
    if (!processedOperations.has(operationId)) {
      processedOperations.add(operationId);
      debits++;
      ownedItemIds = items.map(item => item.itemId);
      throw new Error("Simulated lost response after the atomic write");
    }
    return {
      status: "purchased",
      balance: 500,
      totalCost: 500,
      boostsAvailable: 0,
      applied: false,
    };
  };
  t.after(() => {
    casinoWallet.profileCosmetics = originalProfileCosmetics;
    casinoWallet.checkoutProfileCosmetics = originalCheckout;
  });

  const harness = createPrefixShopHarness();
  await handleProfilePrefixSubcommand(harness.message, ["shop"]);
  const collect = harness.handlers.get("collect")!;
  const logs = { replies: [] as unknown[], updates: [] as unknown[], followUps: [] as unknown[], edits: [] as unknown[] };
  await collect(shopSelect("profile-shop-category", "theme", logs.updates));
  await collect(shopSelect("profile-shop-item", "theme-cyber", logs.updates));
  await collect(shopButton("profile-shop-add", logs));
  await collect(shopButton("profile-shop-cart", logs));

  await collect(shopButton("profile-cart-checkout", logs, "checkout-first-click"));
  assert.match(JSON.stringify(logs.followUps), /purchase could not be confirmed|paiement n’a pas pu être confirmé/i);
  await collect(shopButton("profile-cart-checkout", logs, "checkout-retry-click"));

  assert.equal(operationIds.length, 2);
  assert.equal(operationIds[0], operationIds[1], "the same basket must reuse its idempotency key");
  assert.equal(debits, 1, "a retry after an uncertain response must not debit twice");
  assert.match(JSON.stringify(logs.followUps), /Basket checked out|Panier validé/);
});

test("shop opening reports wallet and banner asset failures explicitly without starting a purchase", async (t) => {
  const originalProfileCosmetics = casinoWallet.profileCosmetics;
  t.after(() => { casinoWallet.profileCosmetics = originalProfileCosmetics; });

  casinoWallet.profileCosmetics = async () => { throw new CasinoStorageUnavailableError(); };
  const walletFailure = createPrefixShopHarness();
  await handleProfilePrefixSubcommand(walletFailure.message, ["shop"]);
  const walletMessage = String((walletFailure.sent[0] as { content: string }).content);
  assert.match(walletMessage, /wallet|portefeuille/i);
  assert.doesNotMatch(walletMessage, /La commande profile n’a pas pu être terminée/i);

  casinoWallet.profileCosmetics = async () => EMPTY_PROFILE_COSMETICS;
  const previousDirname = Object.getOwnPropertyDescriptor(globalThis, "__dirname");
  Object.defineProperty(globalThis, "__dirname", {
    configurable: true,
    value: path.join(path.sep, "tmp", "missing-profile-shop-runtime", "dist"),
  });
  try {
    const assetFailure = createPrefixShopHarness();
    await handleProfilePrefixSubcommand(assetFailure.message, ["shop"]);
    const assetMessage = String((assetFailure.sent[0] as { content: string }).content);
    assert.match(assetMessage, /GIF|banner preview|aperçu/i);
    assert.doesNotMatch(assetMessage, /La commande profile n’a pas pu être terminée/i);
  } finally {
    if (previousDirname) Object.defineProperty(globalThis, "__dirname", previousDirname);
    else delete (globalThis as typeof globalThis & { __dirname?: string }).__dirname;
  }
});
