/** Statistiques Shell Game : persistance (Mongo + repli mémoire) et affichage /shellgame stats. */

import { EmbedBuilder, type ChatInputCommandInteraction } from "discord.js";
import { logger } from "../lib/logger.js";
import { sgStatsCol } from "../lib/db.js";
import { COLORS, type SGStatsDoc } from "./shellgame-shared.js";

// ── In-memory stats fallback ──────────────────────────────────────────────────

const memStats = new Map<string, SGStatsDoc>();

function defaultStats(userId: string): SGStatsDoc {
  return {
    userId, gamesPlayed: 0, wins: 0, losses: 0,
    currentStreak: 0, bestStreak: 0,
    coinsEarned: 0, xpEarned: 0, diamondsFound: 0, jackpotsFound: 0,
    dailyRewardsClaimed: 0,
    lastPlayed: new Date(),
    dailyCoinDate: null, dailyCoinCount: 0,
  };
}

export async function getStats(userId: string): Promise<SGStatsDoc> {
  if (sgStatsCol) {
    try {
      return (await sgStatsCol.findOne({ userId })) ?? defaultStats(userId);
    } catch (err) { logger.error({ err }, "sg getStats failed"); }
  }
  return memStats.get(userId) ?? defaultStats(userId);
}

export async function saveStats(stats: SGStatsDoc): Promise<void> {
  if (sgStatsCol) {
    try {
      await sgStatsCol.updateOne(
        { userId: stats.userId },
        { $set: { ...stats, lastPlayed: new Date() } },
        { upsert: true },
      );
      return;
    } catch (err) { logger.error({ err }, "sg saveStats failed"); }
  }
  memStats.set(stats.userId, { ...stats, lastPlayed: new Date() });
}

// ── Stats display ─────────────────────────────────────────────────────────────

export async function showShellGameStats(interaction: ChatInputCommandInteraction): Promise<void> {
  const stats = await getStats(interaction.user.id);
  const winRate = stats.gamesPlayed > 0
    ? `${((stats.wins / stats.gamesPlayed) * 100).toFixed(1)}%`
    : "N/A";

  const embed = new EmbedBuilder()
    .setColor(COLORS.gold)
    .setTitle(`🎩 Shell Game Stats — ${interaction.user.displayName}`)
    .setThumbnail(interaction.user.displayAvatarURL())
    .addFields(
      { name: "🎮 Games Played",     value: `${stats.gamesPlayed}`,       inline: true },
      { name: "✅ Wins",             value: `${stats.wins}`,              inline: true },
      { name: "❌ Losses",           value: `${stats.losses}`,            inline: true },
      { name: "📊 Win Rate",         value: winRate,                      inline: true },
      { name: "🔥 Current Streak",   value: `${stats.currentStreak}`,     inline: true },
      { name: "🏆 Best Streak",      value: `${stats.bestStreak}`,        inline: true },
      { name: "🪙 Coins Earned",     value: `${stats.coinsEarned}`,       inline: true },
      { name: "⭐ XP Earned",        value: `${stats.xpEarned}`,          inline: true },
      { name: "💎 Diamonds Found",   value: `${stats.diamondsFound}`,     inline: true },
      { name: "🎰 Jackpots Found",   value: `${stats.jackpotsFound}`,     inline: true },
      { name: "🎁 Daily Rewards",    value: `${stats.dailyRewardsClaimed}`, inline: true },
    )
    .setFooter({ text: "Shell Game • Daily coin limit: 3 wins/day" })
    .setTimestamp();

  await interaction.editReply({ embeds: [embed] });
}
