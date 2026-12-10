import { randomBytes } from "node:crypto";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type ButtonInteraction,
} from "discord.js";
import { hashUserId } from "../lib/db.js";
import { logger } from "../lib/logger.js";
import {
  defaultDependencies,
  readAgenda,
  withAgendaLock,
  type PrivateAgendaDependencies,
} from "./private-agenda-core.js";
import { cancelPrivateAgendaReminder, mutateEvent } from "./private-agenda-events.js";
import { formatAgendaTime } from "./private-agenda-time.js";

const AGENDA_DELETE_CONFIRMATION_TTL_MS = 2 * 60_000;

export type AgendaDeletionAction = "delete" | "disable_reminder" | "cancel_timer";

type PendingAgendaDeletion = {
  userId: string;
  eventId: string;
  action: AgendaDeletionAction;
  language: "fr" | "en";
  expiresAt: number;
};

const pendingAgendaDeletions = new Map<string, PendingAgendaDeletion>();

export async function requestPrivateAgendaDeletionConfirmation(
  userId: string,
  eventId: string,
  action: AgendaDeletionAction,
  french: boolean,
  dependencies: PrivateAgendaDependencies = defaultDependencies,
): Promise<{ content: string; components: ActionRowBuilder<ButtonBuilder>[] }> {
  const agenda = await readAgenda(userId, dependencies);
  const event = agenda.events.find(item => item.id === eventId.toUpperCase());
  const missing = french ? "❌ Élément introuvable dans ton agenda privé. Rien n’a été supprimé." : "❌ Item not found in your private agenda. Nothing was deleted.";
  if (!event) return { content: missing, components: [] };
  if (event.seriesId || (action === "cancel_timer" && event.kind !== "timer") || (action === "disable_reminder" && event.kind !== "event")) {
    return {
      content: french
        ? "ℹ️ Cet élément ne peut pas être supprimé avec cette action. Rien n’a été modifié."
        : "ℹ️ This item can't be deleted with that action. Nothing was changed.",
      components: [],
    };
  }

  const now = dependencies.now();
  for (const [token, pending] of pendingAgendaDeletions) {
    if (pending.expiresAt <= now) pendingAgendaDeletions.delete(token);
  }
  while (pendingAgendaDeletions.size >= 200) {
    const oldest = pendingAgendaDeletions.keys().next().value;
    if (!oldest) break;
    pendingAgendaDeletions.delete(oldest);
  }

  const token = randomBytes(12).toString("hex").toUpperCase();
  pendingAgendaDeletions.set(token, {
    userId,
    eventId: event.id,
    action,
    language: french ? "fr" : "en",
    expiresAt: now + AGENDA_DELETE_CONFIRMATION_TTL_MS,
  });
  const label = action === "delete"
    ? french ? "supprimer définitivement" : "permanently delete"
    : action === "disable_reminder"
      ? french ? "désactiver le rappel de" : "disable the reminder for"
      : french ? "annuler le minuteur" : "cancel the timer";
  const scheduled = formatAgendaTime(Date.parse(event.startsAt), agenda.timezone, french);
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`private_agenda_delete_confirm:${token}`)
      .setLabel(french ? "Confirmer" : "Confirm")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`private_agenda_delete_cancel:${token}`)
      .setLabel(french ? "Garder" : "Keep it")
      .setStyle(ButtonStyle.Secondary),
  );
  return {
    content: french
      ? `⚠️ Confirmer : ${label} **${event.title}** ?\n${scheduled} · \`${event.id}\`\nAucun changement avant ton clic.`
      : `⚠️ Confirm: ${label} **${event.title}**?\n${scheduled} · \`${event.id}\`\nNothing changes until you click.`,
    components: [row],
  };
}

async function cancelPrivateTimer(
  userId: string,
  id: string,
  french: boolean,
  dependencies: PrivateAgendaDependencies,
): Promise<string> {
  return withAgendaLock(userId, dependencies, agenda => {
    const index = agenda.events.findIndex(event => event.id === id.toUpperCase() && event.kind === "timer");
    if (index < 0) {
      return { changed: false, value: french ? "❌ Minuteur introuvable dans ton agenda." : "❌ Timer not found in your agenda." };
    }
    agenda.events.splice(index, 1);
    return { changed: true, value: french ? `⏹️ Minuteur \`${id.toUpperCase()}\` annulé.` : `⏹️ Timer \`${id.toUpperCase()}\` cancelled.` };
  });
}

export async function handlePrivateAgendaDeletionButton(
  interaction: ButtonInteraction,
  dependencies: PrivateAgendaDependencies = defaultDependencies,
): Promise<boolean> {
  const match = /^private_agenda_delete_(confirm|cancel):([A-F0-9]{24})$/.exec(interaction.customId);
  if (!match) return false;
  const [, choice, token] = match;
  const pending = pendingAgendaDeletions.get(token!);
  if (!pending) {
    await interaction.reply({
      content: "Cette confirmation a expiré ou a déjà été utilisée.",
      ephemeral: true,
      allowedMentions: { parse: [] },
    }).catch(() => null);
    return true;
  }
  if (interaction.guildId || interaction.user.id !== pending.userId) {
    await interaction.reply({
      content: "Cette action est réservée au propriétaire de l’agenda, dans son MP.",
      ephemeral: true,
      allowedMentions: { parse: [] },
    }).catch(() => null);
    return true;
  }
  const french = pending.language === "fr";
  if (pending.expiresAt <= dependencies.now()) {
    pendingAgendaDeletions.delete(token!);
    await interaction.update({
      content: french ? "Cette confirmation a expiré. Rien n’a été supprimé." : "This confirmation expired. Nothing was deleted.",
      components: [],
      allowedMentions: { parse: [] },
    }).catch(() => null);
    return true;
  }
  if (choice === "cancel") {
    pendingAgendaDeletions.delete(token!);
    await interaction.update({
      content: french ? "D’accord, rien n’a été modifié." : "Okay, nothing was changed.",
      components: [],
      allowedMentions: { parse: [] },
    }).catch(() => null);
    return true;
  }

  pendingAgendaDeletions.delete(token!);
  try {
    const result = pending.action === "delete"
      ? await mutateEvent(pending.userId, pending.eventId, "delete", french, dependencies)
      : pending.action === "disable_reminder"
        ? await cancelPrivateAgendaReminder(pending.userId, pending.eventId, french, dependencies)
        : await cancelPrivateTimer(pending.userId, pending.eventId, french, dependencies);
    await interaction.update({
      content: result,
      components: [],
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    logger.error({ error, ownerKey: hashUserId(pending.userId) }, "Private agenda deletion confirmation failed");
    await interaction.update({
      content: french ? "🔒 Je n’ai pas pu appliquer la suppression. Rien d’autre n’a été modifié." : "🔒 I couldn't apply that deletion. Nothing else was changed.",
      components: [],
      allowedMentions: { parse: [] },
    }).catch(() => null);
  }
  return true;
}
