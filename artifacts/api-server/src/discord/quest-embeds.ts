import { EmbedBuilder, escapeMarkdown } from "discord.js";
import { addBotSectionBrand, BOT_EMBED_COLORS, safeEmbedName } from "./bot-visual-style.js";
import { getLevelInfo, questLanguage, type UserProfile } from "./quest-core.js";

// ── Embed builder ─────────────────────────────────────────────────────────────

export const DIFF_EMOJI: Record<string, string> = { easy: "🟢", medium: "🟡", hard: "🔴" };
export const QUEST_NUMS = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣", "8️⃣", "9️⃣"];

export function buildQuestEmbed(profile: UserProfile, language = questLanguage(profile)): EmbedBuilder {
  const fr = language === "fr";
  const lvl = getLevelInfo(profile.totalPoints, language);
  const done = profile.quests.filter(q => q.completed).length;

  const embed = addBotSectionBrand(
    new EmbedBuilder()
      .setTitle(fr ? `🗺️ Quêtes de ${safeEmbedName(profile.username, 70)}` : `🗺️ ${safeEmbedName(profile.username, 70)}'s Quests`)
      .setColor(BOT_EMBED_COLORS.quests),
    fr ? "Quêtes" : "Quests",
    fr,
  );

  if (profile.quests.length === 0) {
    embed.setDescription(fr ? "Aucune quête pour le moment ! Utilise `!quest start` pour définir tes objectifs. 🚀" : "No quests yet! Use `!quest start` to set your goals. 🚀");
  } else {
    const lines = profile.quests.map((q, i) => {
      const num = q.completed ? "✅" : (QUEST_NUMS[i] ?? `${i + 1}.`);
      const safeTitle = escapeMarkdown(safeEmbedName(q.title, 60));
      const title = q.completed ? `~~${safeTitle}~~` : `**${safeTitle}**`;
      const description = typeof q.description === "string" ? q.description.trim().replace(/\s+/g, " ") : "";
      const detail = description
        ? `\n> ${escapeMarkdown(safeEmbedName(description, 110))}${description.length > 110 ? "…" : ""}`
        : "";
      return `${num} ${DIFF_EMOJI[q.difficulty] ?? "⬜"} ${title} · *${q.points} XP*${detail}`;
    });
    embed.setDescription(lines.join("\n"));
    if (profile.quests.some(q => !q.completed)) {
      embed.addFields({ name: "\u200b", value: fr ? "💡 Réagis avec le numéro pour terminer une quête !" : "💡 React with the number to mark a quest as done!", inline: false });
    }
  }

  embed.addFields(
    { name: fr ? "Niveau" : "Level", value: `${lvl.title} (${fr ? "Niv." : "Lv."} ${lvl.level})`, inline: true },
    { name: "Total XP", value: `${profile.totalPoints} pts`, inline: true },
    { name: fr ? "Terminées" : "Done", value: `${done}/${profile.quests.length}`, inline: true },
  );

  const bullyStatus = profile.bullying ? (fr ? "🔥 Mode exigeant activé" : "🔥 Bully mode ON") : (fr ? "💬 Rappels bienveillants" : "💬 Normal reminders");
  if (lvl.next) {
    const range = lvl.next.threshold - lvl.threshold;
    const progress = Math.min(10, Math.round(((profile.totalPoints - lvl.threshold) / range) * 10));
    const bar = "█".repeat(progress) + "░".repeat(10 - progress);
    embed.setFooter({ text: `[${bar}] ${lvl.next.threshold - profile.totalPoints} XP → ${lvl.next.title} · ${bullyStatus}` });
  } else {
    embed.setFooter({ text: `${fr ? "🌌 Niveau maximum atteint !" : "🌌 Max level reached!"} · ${bullyStatus}` });
  }

  return embed;
}
