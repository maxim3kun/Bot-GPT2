import { EmbedBuilder, type Message, type TextChannel } from "discord.js";
import { getEffectiveLanguage } from "./effective-language.js";
import { getLevelInfo, qt, questLanguage, type UserProfile } from "./quest-core.js";
import { persistUser } from "./quest-store.js";
import { buildQuestEmbed, QUEST_NUMS } from "./quest-embeds.js";

// ── Internal helpers ──────────────────────────────────────────────────────────

export function awardQuest(profile: UserProfile, idx: number, language = questLanguage(profile)): { leveledUp: boolean; newLevel: ReturnType<typeof getLevelInfo> } {
  const quest = profile.quests[idx]!;
  const prevLevel = getLevelInfo(profile.totalPoints, language).level;
  quest.completed = true;
  quest.completedAt = new Date().toISOString();
  profile.totalPoints += quest.points;
  profile.completedCount += 1;
  const newLevel = getLevelInfo(profile.totalPoints, language);
  return { leveledUp: newLevel.level > prevLevel, newLevel };
}

export function attachReactionCollector(questMsg: Message, profile: UserProfile, channel: TextChannel) {
  const collector = questMsg.createReactionCollector({
    filter: (r, u) => !u.bot && u.id === profile.userId && QUEST_NUMS.includes(r.emoji.name ?? ""),
    idle: 30 * 60 * 1000,
  });

  collector.on("collect", async (reaction, user) => {
    const idx = QUEST_NUMS.indexOf(reaction.emoji.name ?? "");
    if (idx < 0 || idx >= profile.quests.length) return;
    if (profile.quests[idx]!.completed) {
      await reaction.users.remove(user.id).catch(() => null);
      return;
    }

    const { leveledUp, newLevel } = awardQuest(profile, idx, getEffectiveLanguage(channel.guildId, profile.userId));
    persistUser(profile.userId);

    const quest = profile.quests[idx]!;
    await reaction.users.remove(user.id).catch(() => null);
    await questMsg.edit({ embeds: [buildQuestEmbed(profile, getEffectiveLanguage(channel.guildId, profile.userId))] }).catch(() => null);

    const notify = new EmbedBuilder()
      .setDescription(qt(profile, `✅ <@${user.id}> completed **${quest.title}** — +${quest.points} XP!`, `✅ <@${user.id}> a terminé **${quest.title}** — +${quest.points} XP !`))
      .setColor(0x2ecc71);

    if (leveledUp) {
      notify.setTitle(qt(profile, `🎊 Level Up! → ${newLevel.title} (Lv. ${newLevel.level})`, `🎊 Nouveau niveau ! → ${newLevel.title} (Niv. ${newLevel.level})`));
    }

    await channel.send({ embeds: [notify] }).catch(() => null);
  });
}
