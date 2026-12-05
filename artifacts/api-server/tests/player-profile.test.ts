import assert from "node:assert/strict";
import test from "node:test";
import { buildPlayerProfileEmbed } from "../src/discord/player-profile.js";
import { resolveProfileStyle } from "../src/discord/player-profile-cosmetics.js";
import { summarizeCasinoUserGames } from "../src/discord/casino-store.js";

test("player card combines quests, server game stats, identity and language", () => {
  const embed = buildPlayerProfileEmbed({
    displayName: "@everyone *Max*",
    avatarUrl: "https://cdn.discordapp.com/avatars/1/avatar.png",
    language: "fr",
    languageLabel: "🇫🇷 Français",
    isSelf: true,
    accountCreatedAt: new Date("2024-01-10T12:00:00.000Z"),
    guildJoinedAt: new Date("2025-04-03T12:00:00.000Z"),
    guildName: "Serveur test",
    roleColor: 0,
    quests: {
      totalPoints: 175,
      completedCount: 4,
      activeCount: 2,
      levelTitle: "⚡ Apprenti",
      levelNum: 2,
      nextThreshold: 250,
      progressBar: "█████░░░░░",
    },
    casino: { gamesPlayed: 8, wins: 5, netCoins: 420 },
    casinoStatsState: "available",
  }).toJSON();

  assert.equal(embed.title, "✦ FICHE DE JOUEUR");
  assert.equal(embed.thumbnail?.url, "https://cdn.discordapp.com/avatars/1/avatar.png");
  assert.match(embed.author?.name ?? "", /Max/);
  assert.doesNotMatch(embed.author?.name ?? "", /@everyone/);
  assert.ok(embed.description?.includes("175 / 250 XP"));
  assert.ok(embed.description?.includes("🇫🇷 Français"));
  const fields = embed.fields ?? [];
  assert.ok(fields.find(field => field.name.includes("QUÊTES"))?.value.includes("4"));
  assert.ok(fields.find(field => field.name.includes("Serveur test"))?.value.includes("8 parties"));
  assert.ok(fields.find(field => field.name.includes("DISCORD"))?.value.includes("Compte créé"));
  assert.match(embed.footer?.text ?? "", /reste privé/);
});

test("player card explains missing quests and avoids inventing unavailable game stats", () => {
  const embed = buildPlayerProfileEmbed({
    displayName: "New player",
    avatarUrl: "https://cdn.discordapp.com/avatars/2/avatar.png",
    language: "en",
    languageLabel: "🇬🇧 English",
    isSelf: false,
    accountCreatedAt: new Date("2025-02-01T12:00:00.000Z"),
    guildJoinedAt: null,
    guildName: "Server",
    quests: null,
    casino: null,
    casinoStatsState: "unavailable",
  }).toJSON();

  assert.ok(embed.description?.includes("!quest start"));
  assert.ok(embed.fields?.find(field => field.name.includes("Server"))?.value.includes("temporarily unavailable"));
  assert.ok(embed.fields?.find(field => field.name.includes("DISCORD"))?.value.includes("No server join date"));
});

test("equipped profile cosmetics decorate the embed and attach an animated banner", () => {
  const style = resolveProfileStyle({
    ownedItemIds: ["banner-nebula", "theme-cyber", "title-legend", "badge-crown"],
    equipped: {
      banner: "banner-nebula",
      theme: "theme-cyber",
      title: "title-legend",
      badge: "badge-crown",
    },
    challengeRewardBoosts: 0,
  });
  const embed = buildPlayerProfileEmbed({
    displayName: "Max",
    avatarUrl: "https://cdn.discordapp.com/avatars/1/avatar.png",
    language: "fr",
    languageLabel: "🇫🇷 Français",
    isSelf: true,
    accountCreatedAt: new Date("2024-01-10T12:00:00.000Z"),
    guildJoinedAt: null,
    guildName: null,
    quests: null,
    casino: null,
    casinoStatsState: "no-server",
    style,
  }).toJSON();
  assert.equal(embed.image?.url, "attachment://profile-banner.gif");
  assert.equal(embed.color, 0x60a5fa);
  assert.match(embed.author?.name ?? "", /👑/);
  assert.ok(embed.description?.includes("Légende du serveur"));
});

test("casino profile totals include only settled games", () => {
  assert.deepEqual(summarizeCasinoUserGames([
    { status: "settled", won: true, netCoins: 100 },
    { status: "settled", won: false, netCoins: -50 },
    { status: "active", won: undefined, netCoins: undefined },
    { status: "cancelled", won: false, netCoins: 0 },
  ]), { gamesPlayed: 2, wins: 1, netCoins: 50 });
});
