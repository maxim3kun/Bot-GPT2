import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type Message,
} from "discord.js";
import type { PrivateAgendaData, PrivateAgendaEvent } from "../lib/db.js";
import { formatAgendaTime } from "./private-agenda-time.js";

export function reminderLeadLabel(leadMs: number, french: boolean): string {
  if (leadMs === 0) return french ? "au moment prévu" : "at event time";
  if (leadMs >= 23 * 60 * 60_000 && leadMs <= 25 * 60 * 60_000) {
    return french ? "la veille" : "the day before";
  }
  const minutes = Math.round(leadMs / 60_000);
  if (minutes % (24 * 60) === 0) {
    const days = minutes / (24 * 60);
    return french ? `${days} jour${days > 1 ? "s" : ""} avant` : `${days} day${days > 1 ? "s" : ""} before`;
  }
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return french ? `${hours} h avant` : `${hours} hour${hours > 1 ? "s" : ""} before`;
  }
  return french ? `${minutes} min avant` : `${minutes} minute${minutes === 1 ? "" : "s"} before`;
}

export async function sendPrivateReply(
  message: Message,
  text: string,
  french: boolean,
  components: ActionRowBuilder<ButtonBuilder>[] = [],
): Promise<void> {
  if (!message.guildId) {
    await message.reply({ content: text, components, allowedMentions: { parse: [] } });
    return;
  }
  try {
    await message.author.send({ content: text, components, allowedMentions: { parse: [] } });
    await message.reply(french
      ? "📩 Je t’ai envoyé les détails en message privé."
      : "📩 I sent the details in a private message.");
  } catch {
    await message.reply(french
      ? "🔒 Je ne peux pas t’envoyer de message privé. Aucun détail de ton agenda n’a été publié ici."
      : "🔒 I can’t send you a private message. No agenda details were posted here.");
  }
}

export function usage(french: boolean, prefix: string): string {
  return french
    ? `📅 **Agenda privé**\n\`${prefix}agenda timezone Europe/Paris\`\n\`${prefix}agenda add AAAA-MM-JJ HH:MM [--rappel 10m] [--repeat daily|weekly] [--days lun,mer] [--until AAAA-MM-JJ] <titre>\`\n\`${prefix}agenda list\`\n\`${prefix}agenda edit <ID> AAAA-MM-JJ HH:MM <titre>\`\n\`${prefix}agenda cancel <ID>\` · \`${prefix}agenda remind <ID>\` · \`${prefix}agenda delete <ID>\`\n⏱️ \`${prefix}timer 20m <libellé>\` · \`${prefix}timer cancel <ID>\`\nEn mention ou en MP : « annule le rappel de demain », « décale-le à 16h » ou « reporte ce rappel de 10 minutes ». Les détails restent privés.`
    : `📅 **Private agenda**\n\`${prefix}agenda timezone Europe/Paris\`\n\`${prefix}agenda add YYYY-MM-DD HH:MM [--remind 10m] [--repeat daily|weekly] [--days mon,wed] [--until YYYY-MM-DD] <title>\`\n\`${prefix}agenda list\`\n\`${prefix}agenda edit <ID> YYYY-MM-DD HH:MM <title>\`\n\`${prefix}agenda cancel <ID>\` · \`${prefix}agenda remind <ID>\` · \`${prefix}agenda delete <ID>\`\n⏱️ \`${prefix}timer 20m <label>\` · \`${prefix}timer cancel <ID>\`\nIn a bot mention or DM: “cancel tomorrow’s reminder”, “move it to 4pm”, or “snooze this reminder for 10 minutes”. Details stay private.`;
}

export function buildList(agenda: PrivateAgendaData, french: boolean, nowMs: number): string {
  if (!agenda.events.length) {
    return french
      ? `📭 Ton agenda est vide. Fuseau : **${agenda.timezone}**.`
      : `📭 Your agenda is empty. Time zone: **${agenda.timezone}**.`;
  }
  const events = [...agenda.events].sort((a, b) => {
    const aStart = Date.parse(a.startsAt);
    const bStart = Date.parse(b.startsAt);
    const aFuture = aStart >= nowMs;
    const bFuture = bStart >= nowMs;
    return aFuture !== bFuture ? (aFuture ? -1 : 1) : aFuture ? aStart - bStart : bStart - aStart;
  }).slice(0, 10);
  const lines = events.map(event => {
    const time = formatAgendaTime(Date.parse(event.startsAt), agenda.timezone, french);
    const label = event.kind === "timer" ? (french ? "Minuteur" : "Timer") : (french ? "Événement" : "Event");
    const reminderTimes = event.reminderStatus === "pending" && event.reminderAt
      ? [event.reminderAt, ...(event.reminderPlan ?? []).slice(1).map(item => item.at)]
      : [];
    const reminder = reminderTimes.length
      ? `${french ? (reminderTimes.length > 1 ? "rappels" : "rappel") : (reminderTimes.length > 1 ? "reminders" : "reminder")} ${reminderTimes.map(at => formatAgendaTime(Date.parse(at), agenda.timezone, french)).join(" · ")}`
      : event.reminderStatus === "sent"
        ? (french ? "rappel envoyé" : "reminder sent")
        : event.reminderStatus === "failed"
          ? (french ? "rappel non envoyé" : "reminder not sent")
          : event.reminderStatus === "sending"
            ? (french ? "rappel en cours" : "reminder in progress")
            : (french ? "rappel désactivé" : "reminder disabled");
    const overdue = Date.parse(event.startsAt) <= nowMs ? ` · ${french ? "passé" : "past"}` : "";
    const recurrence = event.recurrence
      ? french
        ? ` · répété ${event.recurrence.frequency === "daily" ? "chaque jour" : `chaque ${event.recurrence.weekdays?.map(day => ["dim.", "lun.", "mar.", "mer.", "jeu.", "ven.", "sam."][day]).join(", ") ?? "semaine"}`}${event.recurrence.endsOn ? ` jusqu’au ${event.recurrence.endsOn}` : ""}`
        : ` · repeats ${event.recurrence.frequency === "daily" ? "daily" : `weekly on ${event.recurrence.weekdays?.map(day => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][day]).join(", ") ?? "selected days"}`}${event.recurrence.endsOn ? ` until ${event.recurrence.endsOn}` : ""}`
      : "";
    return `• \`${event.id}\` · **${label}** · ${event.title}${recurrence}\n  ${time}${overdue}\n  ${reminder}`;
  });
  return `${french ? `📅 **Ton agenda · ${agenda.timezone}**` : `📅 **Your agenda · ${agenda.timezone}**`}\n${lines.join("\n")}${agenda.events.length > events.length ? `\n${french ? `… et ${agenda.events.length - events.length} autre(s)` : `… and ${agenda.events.length - events.length} more`}` : ""}`;
}

export function buildReminderSnoozeRow(eventId: string, french = false): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`private_agenda_snooze:${eventId}:10m`).setLabel(french ? "Reporter 10 min" : "Snooze 10m").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`private_agenda_snooze:${eventId}:1h`).setLabel(french ? "Reporter 1 h" : "Snooze 1h").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`private_agenda_snooze:${eventId}:1d`).setLabel(french ? "Reporter 1 jour" : "Snooze 1d").setStyle(ButtonStyle.Secondary),
  );
}

export function reminderMessage(event: PrivateAgendaEvent, timezone: string, french: boolean): string {
  const at = formatAgendaTime(Date.parse(event.startsAt), timezone, french);
  const lead = event.kind === "event"
    ? ` · ${french ? "rappel " : "reminder "}${reminderLeadLabel(event.reminderLeadMs, french)}`
    : "";
  return event.kind === "timer"
    ? french
      ? `⏱️ **Minuteur terminé : ${event.title}**\nÉchéance prévue : ${at}`
      : `⏱️ **Timer finished: ${event.title}**\nDue: ${at}`
    : french
      ? `🔔 **Rappel : ${event.title}${lead}**\nÉvénement prévu : ${at}`
      : `🔔 **Reminder: ${event.title}${lead}**\nEvent time: ${at}`;
}
