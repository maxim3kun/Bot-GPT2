import { EmbedBuilder, type Message, type TextChannel } from "discord.js";
import { addBotSectionBrand, BOT_EMBED_COLORS, safeEmbedName } from "./bot-visual-style.js";
import { countCompletedQuests, getLevelInfo, qt, questLanguage } from "./quest-core.js";
import { getQuestStore, getProfile, persistUser, recordChannel } from "./quest-store.js";
import { buildQuestEmbed, QUEST_NUMS } from "./quest-embeds.js";
import { attachReactionCollector, awardQuest } from "./quest-progress.js";
import { MAX_WEEKLY_QUEST_REMINDERS } from "./quest-reminders.js";

export async function setReminderChannel(message: Message): Promise<void> {
  if (!message.guildId) {
    await message.reply(qt(message, "❌ This command must be used in a server channel, not in DMs.", "❌ Cette commande doit être utilisée dans un salon de serveur, pas en privé."));
    return;
  }

  const profile = getProfile(message.author.id, message.author.displayName ?? message.author.username);
  profile.notifyChannelId = message.channelId;
  profile.notifyGuildId = message.guildId;
  delete profile.remindersDisabled;
  persistUser(profile.userId);

  const pending = profile.quests.filter(q => !q.completed).length;
  const tip = profile.quests.length === 0
    ? qt(message, "\n💡 No quests yet — use `!quest start` to set your goals.", "\n💡 Aucune quête : utilise `!quest start` pour définir tes objectifs.")
    : "";

  await message.reply(
    qt(message, `✅ Reminders will be sent here → <#${message.channelId}>\n` +
    `⏰ **Schedule:** up to ${MAX_WEEKLY_QUEST_REMINDERS} reminders per week at varied days and times.\n` +
    `📋 **Pending:** ${pending} quest${pending !== 1 ? "s" : ""}${tip}`, `✅ Les rappels seront envoyés ici → <#${message.channelId}>\n⏰ **Fréquence :** jusqu’à ${MAX_WEEKLY_QUEST_REMINDERS} rappels par semaine à des jours et heures variables.\n📋 **À terminer :** ${pending} quête(s)${tip}`),
  );
}

export async function markAllQuestsDone(message: Message): Promise<void> {
  const profile = getProfile(message.author.id, message.author.displayName ?? message.author.username);
  const pending = profile.quests.filter(q => !q.completed);

  if (pending.length === 0) {
    await message.reply(qt(message, "✅ All quests are already completed!", "✅ Toutes les quêtes sont déjà terminées !"));
    return;
  }

  const confirmMsg = await message.reply(
    qt(message, `⚡ Mark all **${pending.length} remaining quest${pending.length > 1 ? "s" : ""}** as done? React ✅ to confirm (10s).`, `⚡ Terminer les **${pending.length} quête(s) restante(s)** ? Réagis ✅ pour confirmer (10 s).`),
  );
  await confirmMsg.react("✅").catch(() => null);

  const collected = await confirmMsg.awaitReactions({
    filter: (r, u) => r.emoji.name === "✅" && u.id === message.author.id,
    max: 1,
    time: 10_000,
  }).catch(() => null);

  if (!collected || collected.size === 0) {
    await confirmMsg.edit(qt(message, "❌ Cancelled.", "❌ Annulé."));
    return;
  }

  let totalGained = 0;
  let leveledUp = false;
  let finalLevel: ReturnType<typeof getLevelInfo> | null = null;

  for (let i = 0; i < profile.quests.length; i++) {
    if (!profile.quests[i]!.completed) {
      totalGained += profile.quests[i]!.points;
      const result = awardQuest(profile, i, questLanguage(message));
      if (result.leveledUp) { leveledUp = true; finalLevel = result.newLevel; }
    }
  }

  persistUser(profile.userId);

  const lvl = getLevelInfo(profile.totalPoints, questLanguage(message));
  const embed = addBotSectionBrand(new EmbedBuilder()
    .setColor(BOT_EMBED_COLORS.reward)
    .setTitle(leveledUp && finalLevel ? qt(message, `🎊 Level Up! → ${finalLevel.title} (Lv. ${finalLevel.level})`, `🎊 Nouveau niveau ! → ${finalLevel.title} (Niv. ${finalLevel.level})`) : qt(message, "✅ All Quests Completed!", "✅ Toutes les quêtes sont terminées !"))
    .setDescription(qt(message, `**${pending.length} quest${pending.length > 1 ? "s" : ""}** marked done — **+${totalGained} XP**`, `**${pending.length} quête(s)** terminée(s) — **+${totalGained} XP**`))
    .addFields(
      { name: "Total XP", value: `${profile.totalPoints} pts`, inline: true },
      { name: qt(message, "Level", "Niveau"), value: lvl.title, inline: true },
    ), questLanguage(message) === "fr" ? "RÉCOMPENSE" : "REWARD", questLanguage(message) === "fr");

  await confirmMsg.edit({ content: "", embeds: [embed] });
  await message.react("✅").catch(() => null);
}

export async function showQuestStats(message: Message): Promise<void> {
  const profile = getProfile(message.author.id, message.author.displayName ?? message.author.username);

  const today = new Date();
  const todayStr = today.toISOString().split("T")[0]!;

  const days: { label: string; dateStr: string }[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(today);
    d.setUTCDate(today.getUTCDate() - i);
    const dateStr = d.toISOString().split("T")[0]!;
    const label = d.toLocaleDateString(questLanguage(message), { weekday: "short", timeZone: "UTC" });
    days.push({ label, dateStr });
  }

  const byDay = new Map<string, { count: number; xp: number }>();
  for (const d of days) byDay.set(d.dateStr, { count: 0, xp: 0 });

  for (const quest of profile.quests) {
    if (!quest.completed || !quest.completedAt) continue;
    const dateStr = quest.completedAt.split("T")[0]!;
    const entry = byDay.get(dateStr);
    if (entry) { entry.count++; entry.xp += quest.points; }
  }

  const maxCount = Math.max(...[...byDay.values()].map(v => v.count), 1);
  const BAR_LEN = 8;

  let chart = "";
  let weekCount = 0;
  let weekXp = 0;

  for (const { label, dateStr } of days) {
    const { count, xp } = byDay.get(dateStr)!;
    const filled = count > 0 ? Math.max(1, Math.round((count / maxCount) * BAR_LEN)) : 0;
    const bar = "█".repeat(filled) + "░".repeat(BAR_LEN - filled);
    const isToday = dateStr === todayStr ? " ◀" : "";
    const detail = count > 0 ? `**${count}** ·${xp} XP` : "—";
    chart += `\`${label}\` \`${bar}\` ${detail}${isToday}\n`;
    weekCount += count; weekXp += xp;
  }

  let streak = 0;
  for (let i = days.length - 1; i >= 0; i--) {
    if (byDay.get(days[i]!.dateStr)!.count > 0) streak++;
    else break;
  }

  const lvl = getLevelInfo(profile.totalPoints, questLanguage(message));
  const nextXp = lvl.next ? `${lvl.next.threshold - profile.totalPoints} XP → ${lvl.next.title}` : qt(message, "Max level!", "Niveau maximum !");

  const embed = addBotSectionBrand(new EmbedBuilder()
    .setColor(BOT_EMBED_COLORS.quests)
    .setTitle(qt(message, `📊 Weekly Stats — ${safeEmbedName(profile.username, 70)}`, `📊 Statistiques de la semaine — ${safeEmbedName(profile.username, 70)}`))
    .setDescription(chart)
    .addFields(
      { name: qt(message, "This week", "Cette semaine"), value: qt(message, `${weekCount} quest${weekCount !== 1 ? "s" : ""} · ${weekXp} XP`, `${weekCount} quête(s) · ${weekXp} XP`), inline: true },
      { name: qt(message, "Streak", "Série"), value: streak > 0 ? qt(message, `🔥 ${streak} day${streak > 1 ? "s" : ""}`, `🔥 ${streak} jour(s)`) : "—", inline: true },
      { name: qt(message, "All time", "Au total"), value: qt(message, `${profile.completedCount} quests · ${profile.totalPoints} XP`, `${profile.completedCount} quêtes · ${profile.totalPoints} XP`), inline: true },
    )
    .setFooter({ text: `${qt(message, "Lv.", "Niv.")}${lvl.level} ${lvl.title} · ${nextXp}` }),
  questLanguage(message) === "fr" ? "STATISTIQUES" : "STATS", questLanguage(message) === "fr");

  await message.reply({ embeds: [embed] });
}

export async function setSchedule(message: Message, input: string): Promise<void> {
  const explanation = qt(
    message,
    `⏰ Quest reminders now run automatically on up to ${MAX_WEEKLY_QUEST_REMINDERS} varied days and times per week. Fixed hours are no longer used. Use ❌ on a reminder to stop them, or \`!quest remind\` in a server channel to enable them again.`,
    `⏰ Les rappels de quêtes sont désormais programmés automatiquement, jusqu’à ${MAX_WEEKLY_QUEST_REMINDERS} jours et heures variables par semaine. Les horaires fixes ne sont plus utilisés. Utilise ❌ sur un rappel pour les arrêter, ou \`!quest remind\` dans un salon serveur pour les réactiver.`,
  );
  await message.reply(explanation);
}

export function buildQuestCommandHelp(language: string, prefix = "!"): string {
  if (language === "fr") {
    return `📋 **Commandes de quêtes**\n\`${prefix}quest start\` · \`${prefix}quest add <objectif(s)>\` · \`${prefix}quest list\`\n\`${prefix}quest improve\` · \`${prefix}quest edit <demande>\` · \`${prefix}quest negotiate\`\n\`${prefix}quest done <N|all>\` · \`${prefix}quest profile\` · \`${prefix}quest stats\` · \`${prefix}quest remind\`\nTu peux demander plusieurs objectifs en une fois : l’IA les sépare et te montre toutes les quêtes avant de les enregistrer. Rien ne change avant ton clic sur **Confirmer**. Les quêtes terminées et l’XP acquis sont protégés. Les rappels sont irréguliers, jusqu’à trois par semaine.`;
  }
  return `📋 **Quest commands**\n\`${prefix}quest start\` · \`${prefix}quest add <goal(s)>\` · \`${prefix}quest list\`\n\`${prefix}quest improve\` · \`${prefix}quest edit <request>\` · \`${prefix}quest negotiate\`\n\`${prefix}quest done <N|all>\` · \`${prefix}quest profile\` · \`${prefix}quest stats\` · \`${prefix}quest remind\`\nYou can request several goals at once: AI separates them and previews every quest before saving. Nothing changes until you click **Confirm**. Completed quests and earned XP stay protected. Reminders are irregular, up to three per week.`;
}

export async function showQuestList(message: Message): Promise<void> {
  const profile = getProfile(message.author.id, message.author.displayName ?? message.author.username);
  recordChannel(profile, message);
  persistUser(profile.userId);

  const embed = buildQuestEmbed(profile, questLanguage(message));
  const questMsg = await message.reply({ embeds: [embed] });

  const activeIndices = profile.quests
    .map((q, i) => ({ q, i }))
    .filter(({ q }) => !q.completed)
    .map(({ i }) => i);

  for (const i of activeIndices) {
    await questMsg.react(QUEST_NUMS[i]!).catch(() => null);
  }

  if (activeIndices.length > 0) {
    attachReactionCollector(questMsg, profile, message.channel as TextChannel);
  }
}

export async function markQuestDone(message: Message, indexStr: string): Promise<void> {
  const profile = getProfile(message.author.id, message.author.displayName ?? message.author.username);
  recordChannel(profile, message);
  const idx = parseInt(indexStr, 10) - 1;

  if (isNaN(idx) || idx < 0 || idx >= profile.quests.length) {
    await message.reply(qt(message, `❌ Invalid number. Use \`!quest done <1-${profile.quests.length}>\`.`, `❌ Numéro invalide. Utilise \`!quest done <1-${profile.quests.length}>\`.`));
    return;
  }

  const quest = profile.quests[idx]!;
  if (quest.completed) {
    await message.reply(qt(message, `✅ **${quest.title}** is already completed!`, `✅ **${quest.title}** est déjà terminée !`));
    return;
  }

  const { leveledUp, newLevel } = awardQuest(profile, idx, questLanguage(message));
  persistUser(profile.userId);

  const embed = addBotSectionBrand(new EmbedBuilder()
    .setColor(BOT_EMBED_COLORS.reward)
    .setDescription(qt(message, `✅ **${quest.title}** completed! +${quest.points} XP`, `✅ **${quest.title}** terminée ! +${quest.points} XP`))
    .addFields(
      { name: qt(message, "Level", "Niveau"), value: newLevel.title, inline: true },
      { name: "Total XP", value: `${profile.totalPoints} pts`, inline: true },
    ), questLanguage(message) === "fr" ? "RÉCOMPENSE" : "REWARD", questLanguage(message) === "fr");

  if (leveledUp) embed.setTitle(qt(message, `🎊 Level Up! → ${newLevel.title} (Lv. ${newLevel.level})`, `🎊 Nouveau niveau ! → ${newLevel.title} (Niv. ${newLevel.level})`));

  await message.reply({ embeds: [embed] });
}

export async function showQuestProfile(message: Message): Promise<void> {
  const profile = getProfile(message.author.id, message.author.displayName ?? message.author.username);
  recordChannel(profile, message);
  persistUser(profile.userId);

  const lvl = getLevelInfo(profile.totalPoints, questLanguage(message));
  const active = profile.quests.filter(q => !q.completed).length;

  const embed = addBotSectionBrand(new EmbedBuilder()
    .setTitle(qt(message, `👤 ${safeEmbedName(profile.username, 70)}'s Profile`, `👤 Profil de ${safeEmbedName(profile.username, 70)}`))
    .setColor(BOT_EMBED_COLORS.profile)
    .addFields(
      { name: qt(message, "🏅 Level", "🏅 Niveau"), value: `${lvl.title} (${qt(message, "Lv.", "Niv.")} ${lvl.level})`, inline: true },
      { name: "⚡ Total XP", value: `${profile.totalPoints} pts`, inline: true },
      { name: qt(message, "✅ Completed", "✅ Terminées"), value: qt(message, `${profile.completedCount} quests`, `${profile.completedCount} quêtes`), inline: true },
      { name: qt(message, "📋 Active", "📋 Actives"), value: qt(message, `${active} quests`, `${active} quêtes`), inline: true },
      { name: qt(message, "📅 Since", "📅 Depuis"), value: new Date(profile.createdAt).toLocaleDateString(questLanguage(message)), inline: true },
      { name: qt(message, "🔔 Reminders", "🔔 Rappels"), value: profile.remindersDisabled
        ? qt(message, "Disabled — use `!quest remind` to re-enable", "Désactivés — utilise `!quest remind` pour les réactiver")
        : profile.notifyChannelId
          ? qt(message, `Active (up to ${MAX_WEEKLY_QUEST_REMINDERS} per week, varied times)`, `Actifs (jusqu’à ${MAX_WEEKLY_QUEST_REMINDERS} par semaine, horaires variables)`)
          : qt(message, "Not set — use any `!quest` command in a server channel", "Non configurés — utilise une commande `!quest` dans un salon du serveur"), inline: false },
      { name: "Mode", value: profile.bullying ? qt(message, "🔥 Bully mode — ON", "🔥 Mode exigeant activé") : qt(message, "💬 Normal mode", "💬 Mode bienveillant"), inline: true },
    ), questLanguage(message) === "fr" ? "PROFIL" : "PROFILE", questLanguage(message) === "fr");

  if (lvl.next) {
    const range = lvl.next.threshold - lvl.threshold;
    const progress = Math.min(10, Math.round(((profile.totalPoints - lvl.threshold) / range) * 10));
    const bar = "█".repeat(progress) + "░".repeat(10 - progress);
    embed.setDescription(`\`[${bar}]\` ${profile.totalPoints} / ${lvl.next.threshold} XP → ${lvl.next.title}`);
  } else {
    embed.setDescription(qt(message, "🌌 **Max level reached! You are Transcendent!**", "🌌 **Niveau maximum atteint ! Tu es Transcendant !**"));
  }

  await message.reply({ embeds: [embed] });
}

/** Return a read-only snapshot of a user's quest profile (for external commands). */
export function getUserQuestData(userId: string): {
  totalPoints: number;
  completedCount: number;
  activeCount: number;
  levelTitle: string;
  levelNum: number;
  nextThreshold: number | null;
  progressBar: string;
  bullying: boolean;
  createdAt: string;
  reminderActive: boolean;
  remindersPerWeek: number;
} | null {
  const profile = getQuestStore()[userId];
  if (!profile) return null;
  const lvl = getLevelInfo(profile.totalPoints, questLanguage(profile));
  const active = profile.quests.filter(q => !q.completed).length;
  let bar = "";
  if (lvl.next) {
    const range = lvl.next.threshold - lvl.threshold;
    const progress = Math.min(10, Math.round(((profile.totalPoints - lvl.threshold) / range) * 10));
    bar = "█".repeat(progress) + "░".repeat(10 - progress);
  }
  return {
    totalPoints: profile.totalPoints,
    completedCount: countCompletedQuests(profile.quests),
    activeCount: active,
    levelTitle: lvl.title,
    levelNum: lvl.level,
    nextThreshold: lvl.next?.threshold ?? null,
    progressBar: bar,
    bullying: profile.bullying ?? false,
    createdAt: profile.createdAt,
    reminderActive: !!profile.notifyChannelId && !profile.remindersDisabled,
    remindersPerWeek: MAX_WEEKLY_QUEST_REMINDERS,
  };
}

export async function setBullyMode(message: Message, enable: boolean): Promise<void> {
  const profile = getProfile(message.author.id, message.author.displayName ?? message.author.username);
  recordChannel(profile, message);
  profile.bullying = enable;
  persistUser(profile.userId);

  if (enable) {
    await message.reply(
      qt(message, "🔥 **Bully mode activated.** No more gentle nudges — expect straight talk when you're slacking.\n" +
      "*You asked for this. Own it.*", "🔥 **Mode exigeant activé.** Les rappels seront directs.\n*Tu peux revenir au mode bienveillant quand tu veux.*"),
    );
  } else {
    await message.reply(qt(message, "💬 **Normal mode restored.** Reminders will be friendly from now on.", "💬 **Mode bienveillant rétabli.** Les rappels seront encourageants."));
  }
}

export async function resetQuests(message: Message): Promise<void> {
  const confirmMsg = await message.reply(qt(message, "⚠️ Reset ALL your quests and XP? React ✅ to confirm (10s).", "⚠️ Réinitialiser TOUTES tes quêtes et ton XP ? Réagis ✅ pour confirmer (10 s)."));
  await confirmMsg.react("✅").catch(() => null);

  let collected;
  try {
    collected = await confirmMsg.awaitReactions({
      filter: (r, u) => r.emoji.name === "✅" && u.id === message.author.id,
      max: 1,
      time: 10_000,
    });
  } catch {
    await confirmMsg.edit(qt(message, "❌ Reset cancelled.", "❌ Réinitialisation annulée.")).catch(() => null);
    return;
  }

  if (collected.size === 0) {
    await confirmMsg.edit(qt(message, "❌ Reset cancelled.", "❌ Réinitialisation annulée."));
    return;
  }

  const profile = getProfile(message.author.id, message.author.displayName ?? message.author.username);
  profile.quests = [];
  profile.totalPoints = 0;
  profile.completedCount = 0;
  persistUser(profile.userId);

  await confirmMsg.edit(qt(message, "✅ All quests and XP reset. Use `!quest start` to begin fresh!", "✅ Quêtes et XP réinitialisés. Utilise `!quest start` pour repartir de zéro !"));
}
