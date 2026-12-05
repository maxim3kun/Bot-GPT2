import assert from "node:assert/strict";
import test from "node:test";
import { buildPlayerProfileEmbed, getEarnedPlayerBadges } from "../src/discord/player-profile.js";
import { resolveProfileStyle } from "../src/discord/player-profile-cosmetics.js";
import { summarizeCasinoUserGames } from "../src/discord/casino-store.js";
import { countCompletedQuests } from "../src/discord/quests.js";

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
  const badges = fields.find(field => field.name.includes("BADGES GAGNÉS"))?.value ?? "";
  assert.match(badges, /🌱 Première quête/);
  assert.doesNotMatch(badges, /5 quêtes terminées/);
  assert.match(badges, /🎲 Première partie/);
  assert.match(badges, /🏆 5 victoires/);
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
  assert.ok(embed.fields?.find(field => field.name.includes("EARNED BADGES"))?.value.includes("No badges earned yet"));
  assert.ok(embed.fields?.find(field => field.name.includes("DISCORD"))?.value.includes("No server join date"));
});

test("hidden quest stats are omitted without leaking quest badges or XP", () => {
  const embed = buildPlayerProfileEmbed({
    displayName: "Player",
    avatarUrl: "https://cdn.discordapp.com/avatars/3/avatar.png",
    language: "en",
    languageLabel: "🇬🇧 English",
    isSelf: false,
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
    profileVisibility: { quests: false, games: true },
  }).toJSON();

  assert.doesNotMatch(embed.description ?? "", /900|1000|████/);
  const fields = embed.fields ?? [];
  assert.ok(!fields.some(field => field.name.includes("QUESTS")));
  assert.ok(fields.some(field => field.name.includes("Server") && field.value.includes("2 games")));
  const badges = fields.find(field => field.name.includes("EARNED BADGES"))?.value ?? "";
  assert.match(badges, /First game/);
  assert.doesNotMatch(badges, /quest/i);
});

test("hiding both stat sections omits them and their combined badges", () => {
  const embed = buildPlayerProfileEmbed({
    displayName: "Player",
    avatarUrl: "https://cdn.discordapp.com/avatars/3/avatar.png",
    language: "en",
    languageLabel: "🇬🇧 English",
    isSelf: false,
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
  }).toJSON();

  assert.doesNotMatch(embed.description ?? "", /900|1000|████/);
  assert.deepEqual((embed.fields ?? []).map(field => field.name), ["🪪 ON DISCORD"]);
  assert.doesNotMatch(JSON.stringify(embed), /Expert|First quest|First game|900 XP/);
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

test("earned badges unlock only at saved quest and settled-game milestones", () => {
  const base = {
    displayName: "Player",
    avatarUrl: "https://cdn.discordapp.com/avatars/3/avatar.png",
    language: "en",
    languageLabel: "🇬🇧 English",
    isSelf: false,
    accountCreatedAt: new Date("2025-01-01T00:00:00.000Z"),
    guildJoinedAt: null,
    guildName: "Server",
    quests: {
      totalPoints: 0,
      completedCount: 0,
      activeCount: 0,
      levelTitle: "Novice",
      levelNum: 1,
      nextThreshold: 100,
      progressBar: "",
    },
    casino: { gamesPlayed: 0, wins: 0, netCoins: 0 },
    casinoStatsState: "available" as const,
  };

  assert.deepEqual(getEarnedPlayerBadges(base), []);
  assert.deepEqual(
    getEarnedPlayerBadges({
      ...base,
      quests: { ...base.quests!, completedCount: 1 },
      casino: { gamesPlayed: 1, wins: 0, netCoins: 0 },
    }).map(badge => badge.id),
    ["first-quest", "first-game"],
  );
  assert.deepEqual(
    getEarnedPlayerBadges({
      ...base,
      quests: { ...base.quests!, completedCount: 5 },
      casino: { gamesPlayed: 8, wins: 5, netCoins: 0 },
    }).map(badge => badge.id),
    ["first-quest", "five-quests", "first-game", "five-wins"],
  );
  assert.deepEqual(
    getEarnedPlayerBadges({
      ...base,
      casino: { gamesPlayed: 100, wins: 100, netCoins: 0 },
      casinoStatsState: "unavailable",
    }),
    [],
  );
});

test("quest badge counts come from completed quest records, not a cached total", () => {
  assert.equal(countCompletedQuests([
    { completed: true },
    { completed: false },
    { completed: true },
  ]), 2);
});

test("casino profile totals include only settled games", () => {
  assert.deepEqual(summarizeCasinoUserGames([
    { status: "settled", won: true, netCoins: 100 },
    { status: "settled", won: false, netCoins: -50 },
    { status: "active", won: undefined, netCoins: undefined },
    { status: "cancelled", won: false, netCoins: 0 },
  ]), { gamesPlayed: 2, wins: 1, netCoins: 50 });
});
