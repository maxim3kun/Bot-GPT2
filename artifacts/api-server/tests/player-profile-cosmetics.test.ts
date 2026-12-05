import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import { AttachmentBuilder } from "discord.js";
import {
  buildProfileCosmeticShopComponents,
  buildProfileCosmeticInventoryEmbed,
  buildProfileCosmeticShopEmbed,
  loadProfileBannerAttachment,
  resolveProfileStyle,
} from "../src/discord/player-profile-cosmetics.js";
import {
  findProfileCosmeticItem,
  PROFILE_COSMETIC_CATALOG,
} from "../src/discord/profile-cosmetics-catalog.js";

test("profile shop explains each product and its benefit without exposing confusing IDs", () => {
  assert.equal(findProfileCosmeticItem("Rising Star")?.id, "title-starlight");
  const snapshot = { ownedItemIds: [], equipped: {}, challengeRewardBoosts: 0 };
  for (const item of PROFILE_COSMETIC_CATALOG) {
    const embed = buildProfileCosmeticShopEmbed(true, snapshot, item.id).toJSON();
    const text = `${embed.title}\n${embed.description}\n${embed.fields?.map(field => `${field.name}\n${field.value}`).join("\n")}`;
    assert.ok(text.includes(item.name), `Missing product name ${item.id}`);
    assert.ok(text.includes(item.price.toLocaleString("fr-FR")), `Missing price for ${item.id}`);
    assert.match(text, /Ce que tu obtiens/);
    assert.match(text, /Où ça s’affiche/);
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
  assert.match(JSON.stringify(boost), /Ne change jamais les chances des jeux/);
  const oneBoost = buildProfileCosmeticShopEmbed(true, {
    ...snapshot,
    challengeRewardBoosts: 1,
  }, "boost-challenge-x2").toJSON();
  assert.match(JSON.stringify(oneBoost), /1\/3 jeton\(s\) en inventaire/);
  const english = buildProfileCosmeticShopEmbed(false, snapshot, "banner-nebula").toJSON();
  assert.match(`${english.title}\n${english.description}`, /Nebula/);
});

test("shop category and product menus drive clear purchase and equip buttons", () => {
  const fresh = { ownedItemIds: [], equipped: {}, challengeRewardBoosts: 0 };
  const componentRows = buildProfileCosmeticShopComponents(true, fresh, "banner", "banner-nebula");
  const serializedRows = componentRows.map(row => row.toJSON());
  const serialized = JSON.stringify(serializedRows);
  assert.equal(serializedRows.length, 3);
  assert.ok(serializedRows.every(row => row.components.length <= 5));
  assert.match(serialized, /profile-shop-category/);
  assert.match(serialized, /profile-shop-item/);
  assert.match(serialized, /Bannières/);
  assert.match(serialized, /Acheter/);
  assert.match(serialized, /Équiper/);
  assert.match(serialized, /Mon inventaire/);

  const owned = buildProfileCosmeticShopComponents(true, {
    ownedItemIds: ["theme-rose"],
    equipped: { theme: "theme-rose" },
    challengeRewardBoosts: 0,
  }, "theme", "theme-rose");
  const ownedSerialized = JSON.stringify(owned.map(row => row.toJSON()));
  assert.match(ownedSerialized, /Déjà acquis/);
  assert.match(ownedSerialized, /Déjà équipé/);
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
