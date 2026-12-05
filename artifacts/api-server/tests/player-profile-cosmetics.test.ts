import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import { AttachmentBuilder } from "discord.js";
import {
  buildProfileCosmeticShopComponents,
  buildProfileCosmeticInventoryEmbed,
  buildProfileCosmeticCartPayload,
  buildProfileCosmeticShopEmbed,
  loadProfileBannerAttachment,
  resolveProfilePreviewStyle,
  resolveProfileStyle,
} from "../src/discord/player-profile-cosmetics.js";
import { buildPlayerProfilePreviewEmbed } from "../src/discord/player-profile.js";
import {
  findProfileCosmeticItem,
  PROFILE_COSMETIC_CATALOG,
} from "../src/discord/profile-cosmetics-catalog.js";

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
