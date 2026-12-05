import { EmbedBuilder, escapeMarkdown } from "discord.js";
import type { ResolvedProfileStyle } from "./player-profile-cosmetics.js";
import { profileCosmeticTitle } from "./profile-cosmetics-catalog.js";
import { BOT_EMBED_COLORS } from "./bot-visual-style.js";

export interface PlayerProfileVisibility {
  quests?: boolean;
  games?: boolean;
}

export interface PlayerQuestSummary {
  totalPoints: number;
  completedCount: number;
  activeCount: number;
  levelTitle: string;
  levelNum: number;
  nextThreshold: number | null;
  progressBar: string;
}

export interface PlayerCasinoSummary {
  gamesPlayed: number;
  wins: number;
  netCoins: number;
}

export interface PlayerProfileCardData {
  displayName: string;
  avatarUrl: string;
  language: string;
  languageLabel: string;
  isSelf: boolean;
  accountCreatedAt: Date;
  guildJoinedAt: Date | null;
  guildName: string | null;
  roleColor?: number;
  quests: PlayerQuestSummary | null;
  casino: PlayerCasinoSummary | null;
  casinoStatsState: "available" | "unavailable" | "no-server";
  profileVisibility?: PlayerProfileVisibility;
  style?: ResolvedProfileStyle;
}

export interface EarnedPlayerBadge {
  id: "first-quest" | "five-quests" | "first-game" | "five-wins";
  emoji: string;
  label: string;
}

export function getEarnedPlayerBadges(data: PlayerProfileCardData): EarnedPlayerBadge[] {
  const badges: EarnedPlayerBadge[] = [];
  const fr = data.language === "fr";
  const showQuests = data.profileVisibility?.quests !== false;
  const showGames = data.profileVisibility?.games !== false;

  if (showQuests && data.quests && data.quests.completedCount >= 1) {
    badges.push({
      id: "first-quest",
      emoji: "🌱",
      label: fr ? "Première quête" : "First quest",
    });
  }
  if (showQuests && data.quests && data.quests.completedCount >= 5) {
    badges.push({
      id: "five-quests",
      emoji: "📚",
      label: fr ? "5 quêtes terminées" : "5 quests completed",
    });
  }
  if (showGames && data.casinoStatsState === "available" && data.casino && data.casino.gamesPlayed >= 1) {
    badges.push({
      id: "first-game",
      emoji: "🎲",
      label: fr ? "Première partie" : "First game",
    });
  }
  if (showGames && data.casinoStatsState === "available" && data.casino && data.casino.wins >= 5) {
    badges.push({
      id: "five-wins",
      emoji: "🏆",
      label: fr ? "5 victoires" : "5 wins",
    });
  }

  return badges;
}

const LEVEL_PALETTE = [
  BOT_EMBED_COLORS.neutral,
  BOT_EMBED_COLORS.quests,
  0x06b6d4,
  BOT_EMBED_COLORS.reward,
  0x84cc16,
  0xeab308,
  0xf97316,
  0xec4899,
  0xa855f7,
];

function localizedDate(date: Date, language: string): string {
  return date.toLocaleDateString(language, { day: "numeric", month: "short", year: "numeric" });
}

function number(value: number, language: string): string {
  return value.toLocaleString(language);
}

function questProgress(data: PlayerQuestSummary | null, language: string): string {
  const fr = language === "fr";
  if (!data) {
    return fr
      ? "Ta progression commencera quand tu créeras tes premières quêtes avec `!quest start`."
      : "Your progress starts when you create your first quests with `!quest start`.";
  }
  if (data.nextThreshold === null) {
    return fr
      ? `**${number(data.totalPoints, language)} XP** · niveau maximum atteint`
      : `**${number(data.totalPoints, language)} XP** · maximum level reached`;
  }
  return [
    `\`${data.progressBar}\``,
    `**${number(data.totalPoints, language)} / ${number(data.nextThreshold, language)} XP**`,
    `${fr ? "Niveau" : "Level"} ${data.levelNum} · ${data.levelTitle}`,
  ].join("\n");
}

function questField(data: PlayerQuestSummary | null, language: string): string {
  const fr = language === "fr";
  if (!data) return fr ? "Aucune quête créée" : "No quests created yet";
  return [
    `${fr ? "Terminées" : "Completed"}  **${number(data.completedCount, language)}**`,
    `${fr ? "En cours" : "Active"}  **${number(data.activeCount, language)}**`,
  ].join("\n");
}

function casinoField(
  data: PlayerCasinoSummary | null,
  state: PlayerProfileCardData["casinoStatsState"],
  language: string,
): string {
  const fr = language === "fr";
  if (state === "no-server") {
    return fr ? "Les statistiques de jeux s’affichent dans un serveur." : "Game stats are shown inside a server.";
  }
  if (state === "unavailable") {
    return fr ? "Statistiques temporairement indisponibles." : "Stats are temporarily unavailable.";
  }
  if (!data || data.gamesPlayed === 0) {
    return fr ? "Aucune partie terminée sur ce serveur." : "No completed games on this server.";
  }
  const winRate = Math.round((data.wins / data.gamesPlayed) * 100);
  const net = `${data.netCoins > 0 ? "+" : ""}${number(data.netCoins, language)}`;
  return [
    `${number(data.gamesPlayed, language)} ${fr ? "parties" : "games"} · ${number(data.wins, language)} ${fr ? "victoires" : "wins"}`,
    `${winRate}% ${fr ? "de victoires" : "win rate"}`,
    `${net} ${fr ? "pièces nettes" : "net coins"}`,
  ].join("\n");
}

function badgesField(data: PlayerProfileCardData): string {
  const fr = data.language === "fr";
  const badges = getEarnedPlayerBadges(data);
  return badges.length > 0
    ? badges.map(badge => `${badge.emoji} ${badge.label}`).join("\n")
    : fr
      ? "Aucun badge gagné pour le moment."
      : "No badges earned yet.";
}

export function buildPlayerProfileEmbed(data: PlayerProfileCardData): EmbedBuilder {
  const fr = data.language === "fr";
  const showQuests = data.profileVisibility?.quests !== false;
  const showGames = data.profileVisibility?.games !== false;
  const name = escapeMarkdown(data.displayName).replace(/@/g, "@\u200b");
  const questLevel = showQuests ? (data.quests?.levelNum ?? 1) : 1;
  const roleColor = data.roleColor && data.roleColor !== 0 ? data.roleColor : undefined;
  const color = data.style?.theme?.color
    ?? roleColor
    ?? LEVEL_PALETTE[Math.min(LEVEL_PALETTE.length - 1, questLevel - 1)]!;
  const authorName = [data.style?.badge?.emoji, name].filter(Boolean).join(" ");
  const titleLine = data.style?.title
    ? `${data.style.title.emoji} **${escapeMarkdown(profileCosmeticTitle(data.style.title, fr))}**`
    : null;
  const memberLine = data.guildJoinedAt
    ? `${fr ? "Sur ce serveur" : "On this server"} · ${localizedDate(data.guildJoinedAt, data.language)}`
    : fr
      ? "Pas de date d’arrivée sur ce serveur"
      : "No server join date";

  return new EmbedBuilder()
    .setColor(color)
    .setAuthor({ name: authorName, iconURL: data.avatarUrl })
    .setTitle(fr ? "✦ FICHE DE JOUEUR" : "✦ PLAYER CARD")
    .setThumbnail(data.avatarUrl)
    .setDescription([
      ...(showQuests ? [questProgress(data.quests, data.language)] : []),
      ...(titleLine ? [titleLine] : []),
      ...(showQuests || titleLine ? [""] : []),
      `**${fr ? "Langue" : "Language"}** · ${data.languageLabel}`,
    ].join("\n"))
    .addFields(
      ...(showQuests ? [{
        name: fr ? "🗺️ QUÊTES" : "🗺️ QUESTS",
        value: questField(data.quests, data.language),
        inline: true,
      }] : []),
      ...(showGames ? [{
        name: data.guildName
          ? `🎲 ${escapeMarkdown(data.guildName).slice(0, 80)}`
          : (fr ? "🎲 JEUX" : "🎲 GAMES"),
        value: casinoField(data.casino, data.casinoStatsState, data.language),
        inline: true,
      }] : []),
      ...(showQuests || showGames ? [{
        name: fr ? "🏅 BADGES GAGNÉS" : "🏅 EARNED BADGES",
        value: badgesField(data),
        inline: false,
      }] : []),
      {
        name: fr ? "🪪 SUR DISCORD" : "🪪 ON DISCORD",
        value: [
          `${fr ? "Compte créé" : "Account created"} · ${localizedDate(data.accountCreatedAt, data.language)}`,
          memberLine,
        ].join("\n"),
        inline: false,
      },
    )
    .setFooter({
      text: data.isSelf
        ? (fr
          ? "Le solde global reste privé · Change ta langue avec !language"
          : "Global wallet balance stays private · Change language with !language")
        : (fr
          ? "Solde global privé · Stats de jeux limitées à ce serveur"
          : "Global wallet balance is private · Game stats are server-only"),
    })
    .setImage(data.style?.banner ? "attachment://profile-banner.gif" : null);
}

export function buildPlayerProfilePreviewEmbed(
  data: PlayerProfileCardData,
  style: ResolvedProfileStyle,
): EmbedBuilder {
  return buildPlayerProfileEmbed({ ...data, style });
}
