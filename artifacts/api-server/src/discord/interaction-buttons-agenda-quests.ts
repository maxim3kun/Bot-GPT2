import { logger } from "../lib/logger";
import { handleQuestReminderButton, handleQuestProposalButton } from "./quests";
import { getEffectiveLanguage } from "./effective-language.js";
import { cancelPrivateAgendaReminder, snoozePrivateAgendaReminder, undoRecentPrivateAgendaEvent } from "./private-agenda.js";
import type { ButtonInteraction } from "./interaction-context.js";

// Private agenda reminder buttons (undo, snooze, cancel) and quest
// reminder/proposal buttons.
// Extracted from the button pipeline without behaviour changes; returns
// true when the button was handled, false to let the next stage run.

export async function handleAgendaAndQuestButtons(interaction: ButtonInteraction): Promise<boolean> {
if (interaction.customId.startsWith("private_agenda_undo:")) {
  const eventId = interaction.customId.slice("private_agenda_undo:".length);
  if (!/^[A-F0-9]{6}$/.test(eventId) || interaction.guildId) {
    await interaction.reply({
      content: "Ce bouton d’annulation fonctionne seulement dans le MP de son propriétaire. / This undo button only works in its owner’s direct message.",
      ephemeral: true,
    }).catch(() => null);
    return true;
  }
  try {
    const language = getEffectiveLanguage(null, interaction.user.id);
    const result = await undoRecentPrivateAgendaEvent(interaction.user.id, eventId, language === "fr");
    if (result.kind === "undone") {
      await interaction.update({
        content: result.message,
        components: [],
        allowedMentions: { parse: [] },
      });
    } else {
      await interaction.reply({
        content: result.message,
        ephemeral: true,
        allowedMentions: { parse: [] },
      });
    }
  } catch (error) {
    logger.error({ error }, "Private agenda undo button failed");
    await interaction.reply({
      content: "Je n’ai pas pu annuler cet ajout. / I couldn't undo this addition.",
      ephemeral: true,
    }).catch(() => null);
  }
  return true;
}

if (interaction.customId.startsWith("private_agenda_snooze:")) {
  const match = /^private_agenda_snooze:([A-F0-9]{6}):(10m|1h|1d)$/.exec(interaction.customId);
  if (!match || interaction.guildId) {
    await interaction.reply({
      content: "Private reminder controls only work in the owner’s direct messages.",
      ephemeral: true,
    }).catch(() => null);
    return true;
  }
  const durationMs = match[2] === "10m" ? 10 * 60_000 : match[2] === "1h" ? 60 * 60_000 : 24 * 60 * 60_000;
  try {
    const language = getEffectiveLanguage(null, interaction.user.id);
    const result = await snoozePrivateAgendaReminder(interaction.user.id, match[1]!, durationMs, language === "fr");
    await interaction.update({
      content: result,
      components: [],
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    logger.error({ error }, "Private agenda snooze button failed");
    await interaction.reply({
      content: "Je n’ai pas pu reporter ce rappel. / I couldn't snooze this reminder.",
      ephemeral: true,
    }).catch(() => null);
  }
  return true;
}

if (interaction.customId.startsWith("private_agenda_cancel:")) {
  const eventId = interaction.customId.slice("private_agenda_cancel:".length);
  if (!/^[A-F0-9]{6}$/.test(eventId) || interaction.guildId) {
    await interaction.reply({
      content: "Ce bouton de rappel fonctionne seulement dans le MP de son propriétaire. / This reminder button only works in its owner’s direct message.",
      ephemeral: true,
    }).catch(() => null);
    return true;
  }
  try {
    const language = getEffectiveLanguage(null, interaction.user.id);
    const result = await cancelPrivateAgendaReminder(interaction.user.id, eventId, language === "fr");
    await interaction.update({
      content: result,
      components: [],
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    logger.error({ error }, "Private agenda reminder button failed");
    await interaction.reply({
      content: "Je n’ai pas pu annuler ce rappel. / I couldn't cancel this reminder.",
      ephemeral: true,
    }).catch(() => null);
  }
  return true;
}

if (interaction.customId.startsWith("quest_reminder_disable:")) {
  try {
    await handleQuestReminderButton(interaction);
  } catch (err) {
    logger.error({ err }, "quest reminder button error");
    await interaction.reply({ content: "❌ Impossible de désactiver les rappels pour le moment.", ephemeral: true }).catch(() => null);
  }
  return true;
}

if (interaction.customId.startsWith("quest_proposal:")) {
  try {
    await handleQuestProposalButton(interaction);
  } catch (err) {
    logger.error({ err }, "quest proposal button error");
    await interaction.reply({ content: "❌ Impossible de traiter cette proposition pour le moment.", ephemeral: true }).catch(() => null);
  }
  return true;
}
  return false;
}
