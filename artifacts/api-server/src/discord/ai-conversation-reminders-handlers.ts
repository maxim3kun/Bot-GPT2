import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type Message,
} from "discord.js";
import { randomUUID } from "node:crypto";
import { logger } from "../lib/logger.js";
import {
  createConversationReminder,
  getPrivateAgendaTimezone,
  type PrivateAgendaDependencies,
} from "./private-agenda.js";
import { formatAgendaTime } from "./private-agenda-time.js";
import {
  AGENDA_CLARIFICATION_TTL_MS,
  PROPOSAL_TTL_MS,
  french,
  pendingReminderClarifications,
  recentReminderReference,
  rememberRecentReminder,
  type PendingAgendaClarification,
} from "./ai-conversation-reminders-context.js";
import {
  parseConversationAgendaEvent,
  parseConversationAgendaManagement,
  parseConversationReminder,
  parseConversationReminderManagement,
} from "./ai-conversation-reminders-parse.js";
import {
  buildAgendaCreationControlsRow,
  reminderClarification,
} from "./ai-conversation-reminders-ui.js";
import {
  askAgendaClarification,
  handleConversationAgendaManagement,
  saveConversationAgendaEvent,
} from "./ai-conversation-reminders-agenda.js";
import { handleConversationReminderManagement } from "./ai-conversation-reminders-management.js";
import type { UserLang } from "./user-lang-store.js";

async function askReminderClarification(
  message: Message,
  requestText: string,
  reason: "date-time" | "date" | "time" | "title" | "invalid-time",
  language: UserLang,
): Promise<void> {
  const now = Date.now();
  for (const [id, pending] of pendingReminderClarifications) {
    if (pending.expiresAt <= now) pendingReminderClarifications.delete(id);
  }
  while (pendingReminderClarifications.size >= 100) {
    const oldest = pendingReminderClarifications.keys().next().value;
    if (!oldest) break;
    pendingReminderClarifications.delete(oldest);
  }
  try {
    const prompt = await message.reply({
      content: reminderClarification(language, reason),
      allowedMentions: { parse: [] },
    });
    pendingReminderClarifications.set(prompt.id, {
      requesterId: message.author.id,
      channelId: prompt.channelId,
      requestText,
      expiresAt: now + AGENDA_CLARIFICATION_TTL_MS,
    });
  } catch (error) {
    logger.debug({ userId: message.author.id, error }, "Could not send a private reminder clarification");
  }
}

export async function handlePendingConversationReminderClarification(
  message: Message,
  language: UserLang,
  dependencies?: PrivateAgendaDependencies,
): Promise<boolean> {
  const referenceId = message.reference?.messageId;
  if (!referenceId) return false;
  const pending = pendingReminderClarifications.get(referenceId);
  if (!pending) return false;
  if (pending.expiresAt <= Date.now()) {
    pendingReminderClarifications.delete(referenceId);
    await message.reply({
      content: french(language) ? "Cette précision a expiré. Renvoie ta demande complète pour créer le rappel." : "That clarification expired. Send the full request again to create the reminder.",
      allowedMentions: { parse: [] },
    }).catch(() => null);
    return true;
  }
  if (message.author.id !== pending.requesterId || message.channelId !== pending.channelId) {
    await message.reply({
      content: french(language) ? "Cette précision appartient à la personne qui a demandé le rappel." : "Only the person who requested the reminder can answer this clarification.",
      allowedMentions: { parse: [] },
    }).catch(() => null);
    return true;
  }
  pendingReminderClarifications.delete(referenceId);
  const answer = message.content.replace(/<@!?\d+>/g, " ").trim();
  await handleExplicitConversationReminder(message, `${pending.requestText} ${answer}`, language, dependencies);
  return true;
}

export async function handleExplicitConversationReminder(
  message: Message,
  text: string,
  language: UserLang,
  dependencies?: PrivateAgendaDependencies,
): Promise<boolean> {
  const timezone = await getPrivateAgendaTimezone(message.author.id, dependencies).catch(() => "Europe/Paris");
  const agendaManagement = parseConversationAgendaManagement(
    text,
    Date.now(),
    timezone,
    recentReminderReference(message),
  );
  if (agendaManagement.kind !== "none") {
    await handleConversationAgendaManagement(message, agendaManagement, language, dependencies);
    return true;
  }
  const management = parseConversationReminderManagement(
    text,
    Date.now(),
    timezone,
    recentReminderReference(message),
  );
  if (management.kind !== "none") {
    await handleConversationReminderManagement(message, management, language, dependencies);
    return true;
  }
  const agendaEvent = parseConversationAgendaEvent(text, Date.now(), timezone);
  if (agendaEvent.kind === "ready") {
    await saveConversationAgendaEvent(message, agendaEvent.dueAtMs, agendaEvent.title, language, dependencies, agendaEvent.reminderOffsetsMs);
    return true;
  }
  if (agendaEvent.kind === "clarify") {
    const pending: PendingAgendaClarification = {
      requesterId: message.author.id,
      channelId: message.channelId,
      title: agendaEvent.title,
      date: agendaEvent.date,
      ...(agendaEvent.time ? { time: agendaEvent.time } : {}),
      ...(agendaEvent.reminderOffsetsMs ? { reminderOffsetsMs: agendaEvent.reminderOffsetsMs } : {}),
      ...(agendaEvent.suggestedDate ? { suggestedDate: agendaEvent.suggestedDate } : {}),
      dateNeedsConfirmation: agendaEvent.reason === "past-date",
      expiresAt: Date.now() + AGENDA_CLARIFICATION_TTL_MS,
    };
    await askAgendaClarification(message, pending, agendaEvent.reason, agendaEvent.suggestedDate, language);
    return true;
  }

  const parsed = parseConversationReminder(text, Date.now(), timezone, "explicit");
  if (parsed.kind === "none") return false;
  if (parsed.kind === "clarify") {
    await askReminderClarification(message, text, parsed.reason, language);
    return true;
  }

  const isFrench = french(language);
  let privateStatus: Message;
  if (message.guildId) {
    try {
      privateStatus = await message.author.send({
        content: isFrench ? "⏳ J’enregistre ton rappel privé…" : "⏳ Saving your private reminder…",
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      logger.debug({ userId: message.author.id, error }, "Could not open a private channel for an explicit reminder");
      await message.reply({
        content: isFrench ? "Je ne peux pas t’envoyer de MP. Aucun rappel n’a été enregistré." : "I can't DM you. No reminder was saved.",
        allowedMentions: { parse: [] },
      });
      return true;
    }
  } else {
    privateStatus = message;
  }

  const result = await createConversationReminder(message.author.id, parsed.dueAtMs, parsed.title, isFrench, dependencies);
  if (result.ok) rememberRecentReminder(message, result.eventId);
  if (message.guildId) {
    await privateStatus.edit({
      content: result.ok ? result.confirmation : result.message,
      components: result.ok ? [buildAgendaCreationControlsRow(result.eventId, language)] : [],
      allowedMentions: { parse: [] },
    }).catch(() => null);
    await message.reply({
      content: isFrench ? "📩 La confirmation de ton rappel t’a été envoyée en privé." : "📩 I sent your reminder confirmation privately.",
      allowedMentions: { parse: [] },
    }).catch(() => null);
  } else if (result.ok) {
    await privateStatus.reply({
      content: result.confirmation,
      components: [buildAgendaCreationControlsRow(result.eventId, language)],
      allowedMentions: { parse: [] },
    });
  } else {
    await privateStatus.reply({ content: result.message, allowedMentions: { parse: [] } });
  }
  return true;
}

export async function offerConversationReminder(
  message: Message,
  text: string,
  language: UserLang,
): Promise<void> {
  const timezone = await getPrivateAgendaTimezone(message.author.id).catch(() => "Europe/Paris");
  const parsed = parseConversationReminder(text, Date.now(), timezone, "suggestion");
  if (parsed.kind !== "ready" || parsed.source !== "suggestion") return;

  const isFrench = french(language);
  const id = randomUUID();
  const acceptId = `reminder:accept:${id}`;
  const declineId = `reminder:decline:${id}`;
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(acceptId).setLabel(isFrench ? "Ajouter le rappel" : "Add reminder").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(declineId).setLabel(isFrench ? "Non merci" : "No thanks").setStyle(ButtonStyle.Secondary),
  );

  let proposal: Message;
  try {
    proposal = await message.author.send({
      content: isFrench
        ? `J’ai repéré un engagement dans notre conversation. Veux-tu que je te le rappelle ?\n**${parsed.title}**\n${formatAgendaTime(parsed.dueAtMs, timezone, true)}`
        : `I noticed a commitment in our conversation. Would you like a reminder?\n**${parsed.title}**\n${formatAgendaTime(parsed.dueAtMs, timezone, false)}`,
      components: [row],
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    logger.debug({ userId: message.author.id, error }, "Could not send a private reminder suggestion");
    if (message.guildId) {
      await message.reply({
        content: isFrench ? "Je n’ai pas pu t’envoyer une proposition de rappel en privé; rien n’a été enregistré." : "I couldn't send you a reminder suggestion privately; nothing was saved.",
        allowedMentions: { parse: [] },
      }).catch(() => null);
    }
    return;
  }

  const collector = proposal.createMessageComponentCollector({
    time: PROPOSAL_TTL_MS,
    max: 1,
    filter: (interaction) => interaction.user.id === message.author.id
      && (interaction.customId === acceptId || interaction.customId === declineId),
  });
  collector.on("collect", async (interaction) => {
    if (interaction.customId === declineId) {
      await interaction.update({
        content: isFrench ? "D’accord, aucun rappel n’a été créé." : "No problem. I didn't create a reminder.",
        components: [],
        allowedMentions: { parse: [] },
      }).catch(() => null);
      return;
    }
    const result = await createConversationReminder(message.author.id, parsed.dueAtMs, parsed.title, isFrench);
    if (result.ok) rememberRecentReminder(message, result.eventId);
    await interaction.update({
      content: result.ok ? result.confirmation : result.message,
      components: result.ok ? [buildAgendaCreationControlsRow(result.eventId, language)] : [],
      allowedMentions: { parse: [] },
    }).catch(() => null);
  });
  collector.on("end", async (collected) => {
    if (collected.size === 0) {
      await proposal.edit({
        content: isFrench ? "Cette proposition a expiré. Aucun rappel n’a été créé." : "This suggestion expired. No reminder was created.",
        components: [],
        allowedMentions: { parse: [] },
      }).catch(() => null);
    }
  });
}
