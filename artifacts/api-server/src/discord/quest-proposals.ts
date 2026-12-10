import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, type ButtonInteraction, type Message, type MessageReaction, type TextChannel, type User } from "discord.js";
import { randomUUID } from "node:crypto";
import type { UserLang } from "./user-lang-store.js";
import { getEffectiveLanguage } from "./effective-language.js";
import { addBotSectionBrand, BOT_EMBED_COLORS } from "./bot-visual-style.js";
import { questLanguage, questText, type Quest, type UserProfile } from "./quest-core.js";
import { getQuestStore, persistUser } from "./quest-store.js";
import { buildQuestEmbed, DIFF_EMOJI, QUEST_NUMS } from "./quest-embeds.js";
import { attachReactionCollector } from "./quest-progress.js";
import { MAX_WEEKLY_QUEST_REMINDERS } from "./quest-reminders.js";

export interface QuestEditDraft {
  id: number;
  before: Pick<Quest, "title" | "description" | "difficulty" | "points">;
  after: Pick<Quest, "title" | "description" | "difficulty" | "points">;
}

interface PendingQuestProposal {
  userId: string;
  expiresAt: number;
  kind: "add" | "edit" | "setup";
  language?: UserLang;
  quest?: Omit<Quest, "id">;
  quests?: Omit<Quest, "id">[];
  edits?: QuestEditDraft[];
}

const QUEST_PROPOSAL_TTL_MS = 5 * 60_000;
const pendingQuestProposals = new Map<string, PendingQuestProposal>();

function proposalButtons(token: string, language: string) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`quest_proposal:confirm:${token}`)
      .setLabel(language === "fr" ? "Confirmer" : "Confirm")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`quest_proposal:cancel:${token}`)
      .setLabel(language === "fr" ? "Annuler" : "Cancel")
      .setStyle(ButtonStyle.Secondary),
  );
}

export async function presentQuestProposal(
  message: Message,
  proposal: Omit<PendingQuestProposal, "userId" | "expiresAt">,
): Promise<void> {
  const language = proposal.language ?? questLanguage(message);
  const token = randomUUID().replaceAll("-", "").slice(0, 20);
  for (const [key, value] of pendingQuestProposals) {
    if (value.expiresAt <= Date.now()) pendingQuestProposals.delete(key);
  }
  pendingQuestProposals.set(token, {
    ...proposal,
    userId: message.author.id,
    expiresAt: Date.now() + QUEST_PROPOSAL_TTL_MS,
  });

  const embed = addBotSectionBrand(new EmbedBuilder()
    .setColor(proposal.kind === "edit" ? BOT_EMBED_COLORS.warning : BOT_EMBED_COLORS.quests)
    .setTitle(proposal.kind === "edit"
      ? questText(language, "✏️ Proposed changes", "✏️ Modifications proposées")
      : proposal.kind === "setup"
        ? questText(language, "🎯 Quest plan", "🎯 Plan de quêtes")
        : questText(language, "🎯 New quest proposal", "🎯 Nouvelle quête proposée"))
    .setDescription(questText(
      language,
      "Check the success condition and XP. Nothing changes until you confirm.",
      "Vérifie le résultat attendu et les XP. Rien ne change avant ta confirmation.",
    )),
    language === "fr" ? "QUÊTES" : "QUESTS",
    language === "fr");

  if (proposal.kind === "add" && (proposal.quest || proposal.quests?.length)) {
    const quests = proposal.quests ?? (proposal.quest ? [proposal.quest] : []);
    for (const [index, quest] of quests.entries()) {
      embed.addFields({
        name: `${quests.length > 1 ? `${index + 1}. ` : ""}${quest.title}`,
        value: `${quest.description.slice(0, 760) || "—"}\n\n${DIFF_EMOJI[quest.difficulty]} ${questText(language, quest.difficulty, ({ easy: "facile", medium: "moyenne", hard: "difficile" })[quest.difficulty])} · **${quest.points} XP**`,
        inline: false,
      });
    }
  } else if (proposal.kind === "setup") {
    for (const [index, quest] of (proposal.quests ?? []).entries()) {
      embed.addFields({
        name: `${index + 1}. ${quest.title}`,
        value: `${quest.description.slice(0, 760) || "—"}\n\n${DIFF_EMOJI[quest.difficulty]} ${questText(language, quest.difficulty, ({ easy: "facile", medium: "moyenne", hard: "difficile" })[quest.difficulty])} · **${quest.points} XP**`,
        inline: false,
      });
    }
  } else {
    for (const edit of (proposal.edits ?? []).slice(0, 9)) {
      const changes = [
        edit.before.title !== edit.after.title ? `**${edit.before.title}** → **${edit.after.title}**` : `**${edit.after.title}**`,
        edit.before.description !== edit.after.description
          ? `${questText(language, "Before", "Avant")} : ${edit.before.description}\n${questText(language, "After", "Après")} : ${edit.after.description}`
          : edit.after.description,
        edit.before.difficulty !== edit.after.difficulty || edit.before.points !== edit.after.points
          ? `${DIFF_EMOJI[edit.before.difficulty]} ${edit.before.points} XP → ${DIFF_EMOJI[edit.after.difficulty]} ${edit.after.points} XP`
          : `${DIFF_EMOJI[edit.after.difficulty]} ${edit.after.points} XP`,
      ].filter(Boolean).join("\n");
      embed.addFields({ name: `#${edit.id}`, value: changes.slice(0, 1024), inline: false });
    }
  }

  await message.reply({
    embeds: [embed],
    components: [proposalButtons(token, language)],
    allowedMentions: { parse: [] },
  });
}

async function chooseQuestReminderStyle(
  channel: TextChannel,
  profile: UserProfile,
  userId: string,
  language: string,
): Promise<void> {
  const prompt = language === "fr"
    ? `⚡ Choisis le ton de tes rappels. Jusqu’à ${MAX_WEEKLY_QUEST_REMINDERS} rappels par semaine, à des horaires variables.\n🔥 **Exigeant** · direct et sans détour\n💬 **Bienveillant** · positif et encourageant`
    : `⚡ Choose your reminder tone. Up to ${MAX_WEEKLY_QUEST_REMINDERS} reminders per week at varied times.\n🔥 **Firm** · direct and no-nonsense\n💬 **Supportive** · positive and encouraging`;
  const modeMessage = await channel.send({ content: prompt, allowedMentions: { parse: [] } });
  await modeMessage.react("🔥").catch(() => null);
  await modeMessage.react("💬").catch(() => null);
  const collected = await modeMessage.awaitReactions({
    filter: (reaction: MessageReaction, user: User) =>
      ["🔥", "💬"].includes(reaction.emoji.name ?? "") && user.id === userId,
    max: 1,
    time: 30_000,
  }).catch(() => null);
  profile.bullying = collected?.first()?.emoji?.name === "🔥";
  persistUser(profile.userId);
  await modeMessage.edit(language === "fr"
    ? profile.bullying ? "🔥 **Mode exigeant activé.**" : "💬 **Mode bienveillant activé.**"
    : profile.bullying ? "🔥 **Firm reminders enabled.**" : "💬 **Supportive reminders enabled.**",
  ).catch(() => null);
}

export async function handleQuestProposalButton(interaction: ButtonInteraction): Promise<void> {
  const match = /^quest_proposal:(confirm|cancel):([a-f0-9]{20})$/i.exec(interaction.customId);
  if (!match) return;
  const [, action, token] = match;
  const proposal = pendingQuestProposals.get(token!);
  if (!proposal || proposal.expiresAt <= Date.now()) {
    pendingQuestProposals.delete(token!);
    await interaction.reply({
      content: getEffectiveLanguage(interaction.guildId, interaction.user.id) === "fr"
        ? "Cette proposition a expiré. Relance ta demande."
        : "This proposal expired. Send your request again.",
      ephemeral: true,
    });
    return;
  }
  if (proposal.userId !== interaction.user.id) {
    await interaction.reply({
      content: getEffectiveLanguage(interaction.guildId, interaction.user.id) === "fr"
        ? "🔒 Seule la personne qui a demandé cette quête peut répondre."
        : "🔒 Only the person who requested this quest can respond.",
      ephemeral: true,
    });
    return;
  }

  pendingQuestProposals.delete(token!);
  if (action === "cancel") {
    await interaction.update({
      content: getEffectiveLanguage(interaction.guildId, interaction.user.id) === "fr"
        ? "❌ Proposition annulée. Aucune quête n’a été modifiée."
        : "❌ Proposal cancelled. No quests were changed.",
      embeds: [],
      components: [],
      allowedMentions: { parse: [] },
    });
    return;
  }

  const profile = getQuestStore()[proposal.userId];
  if (!profile) {
    await interaction.update({
      content: "❌ Ce profil de quêtes n’est plus disponible.",
      embeds: [],
      components: [],
      allowedMentions: { parse: [] },
    });
    return;
  }

  if (proposal.kind === "add" && (proposal.quest || proposal.quests?.length)) {
    const quests = proposal.quests ?? (proposal.quest ? [proposal.quest] : []);
    if (profile.quests.length + quests.length > 9) {
      await interaction.update({
        content: getEffectiveLanguage(interaction.guildId, interaction.user.id) === "fr"
          ? "Tu n’as plus assez de places pour toutes ces quêtes. Aucune n’a été ajoutée."
          : "There isn't enough room for all these quests. None were added.",
        embeds: [],
        components: [],
        allowedMentions: { parse: [] },
      });
      return;
    }
    let id = Math.max(0, ...profile.quests.map(quest => quest.id));
    profile.quests.push(...quests.map(quest => ({ ...quest, id: ++id, completed: false })));
    persistUser(profile.userId);
  } else if (proposal.kind === "setup") {
    const quests = (proposal.quests ?? []).slice(0, Math.max(0, 9 - profile.quests.length));
    if (profile.quests.length > 0 || quests.length === 0) {
      await interaction.update({
        content: (proposal.language ?? getEffectiveLanguage(interaction.guildId, interaction.user.id)) === "fr"
          ? "Tes quêtes ont changé depuis cette proposition. Rien n’a été ajouté. Relance `!quest start` pour les revoir."
          : "Your quests changed after this proposal. Nothing was added. Run `!quest start` to review them again.",
        embeds: [],
        components: [],
        allowedMentions: { parse: [] },
      });
      return;
    }
    profile.quests = quests.map((quest, index) => ({ ...quest, id: index + 1, completed: false }));
    persistUser(profile.userId);
  } else {
    let changed = 0;
    for (const edit of proposal.edits ?? []) {
      const current = profile.quests.find(quest => quest.id === edit.id);
      if (!current || current.completed ||
        current.title !== edit.before.title ||
        current.description !== edit.before.description ||
        current.difficulty !== edit.before.difficulty ||
        current.points !== edit.before.points) continue;
      current.title = edit.after.title;
      current.description = edit.after.description;
      current.difficulty = edit.after.difficulty;
      current.points = edit.after.points;
      changed += 1;
    }
    if (changed === 0) {
      await interaction.update({
        content: getEffectiveLanguage(interaction.guildId, interaction.user.id) === "fr"
          ? "Aucune modification appliquée : les quêtes visées ont changé ou sont déjà terminées. Relance ta demande."
          : "No changes were applied: the selected quests changed or are already completed. Send your request again.",
        embeds: [],
        components: [],
        allowedMentions: { parse: [] },
      });
      return;
    }
    persistUser(profile.userId);
  }

  const language = proposal.language ?? getEffectiveLanguage(interaction.guildId, interaction.user.id);
  const french = language === "fr";
  await interaction.update({
    content: proposal.kind === "setup"
      ? (french ? "✅ Tes quêtes sont enregistrées." : "✅ Your quests are saved.")
      : proposal.kind === "add" && (proposal.quests?.length ?? 0) > 1
        ? (french ? "✅ Tes quêtes sont enregistrées." : "✅ Your quests are saved.")
      : (french ? "✅ C’est enregistré. Ton XP déjà acquis reste inchangé." : "✅ Saved. Your XP already earned is unchanged."),
    embeds: [buildQuestEmbed(profile, french ? "fr" : "en")],
    components: [],
    allowedMentions: { parse: [] },
  });
  if (proposal.kind === "setup") {
    const channel = interaction.channel;
    if (channel?.isTextBased() && "isSendable" in channel && channel.isSendable()) {
      const textChannel = channel as TextChannel;
      for (let index = 0; index < profile.quests.length; index += 1) {
        await interaction.message.react(QUEST_NUMS[index]!).catch(() => null);
      }
      attachReactionCollector(interaction.message, profile, textChannel);
      await chooseQuestReminderStyle(textChannel, profile, interaction.user.id, language);
    }
  }
}
