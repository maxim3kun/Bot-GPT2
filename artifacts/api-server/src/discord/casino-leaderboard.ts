import {
  EmbedBuilder,
  escapeMarkdown,
  type ChatInputCommandInteraction,
} from "discord.js";
import { addBotSectionBrand, BOT_EMBED_COLORS, safeEmbedName } from "./bot-visual-style.js";
import { formatCasinoCoins as formatCoins } from "./casino-visuals.js";
import { getEffectiveLanguage } from "./effective-language.js";
import { getCasinoLeaderboard } from "./casino-store.js";

export async function showLeaderboard(interaction: ChatInputCommandInteraction): Promise<void> {
  const french = getEffectiveLanguage(interaction.guildId, interaction.user.id) === "fr";
  if (!interaction.guildId) {
    await interaction.editReply(french ? "Le classement est disponible uniquement dans un serveur." : "The leaderboard is only available in a server.");
    return;
  }
  const entries = await getCasinoLeaderboard(interaction.guildId);
  if (entries.length === 0) {
    await interaction.editReply(french ? "📊 Aucune partie terminée dans ce serveur pour le moment." : "📊 No completed games on this server yet.");
    return;
  }
  const rows = entries.map((entry, index) => {
    const result = entry.netCoins > 0
      ? `+${formatCoins(entry.netCoins)}`
      : formatCoins(entry.netCoins);
    const name = escapeMarkdown(safeEmbedName(entry.username || (french ? "Joueur" : "Player"), 60));
    return `**${index + 1}. ${name}** · ${result} ${french ? "nets" : "net"} · ${entry.wins} ${french ? (entry.wins === 1 ? "victoire" : "victoires") : (entry.wins === 1 ? "win" : "wins")} · ${entry.gamesPlayed} ${french ? "parties" : "games"}`;
  });
  const embed = addBotSectionBrand(new EmbedBuilder()
    .setColor(BOT_EMBED_COLORS.warning)
    .setTitle(french
      ? `🏆 Classement · ${safeEmbedName(interaction.guild?.name ?? "Serveur", 70)}`
      : `🏆 Leaderboard · ${safeEmbedName(interaction.guild?.name ?? "Server", 70)}`)
    .setDescription(rows.join("\n"))
    .setFooter({ text: french
      ? "Résultats de ce serveur uniquement · les soldes globaux restent privés."
      : "Results from this server only · global wallet balances stay private." }),
  french ? "JEUX" : "GAMES", french);
  await interaction.editReply({ embeds: [embed] });
}
