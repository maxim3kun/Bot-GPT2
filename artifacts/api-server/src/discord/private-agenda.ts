import { randomBytes } from "node:crypto";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type ButtonInteraction,
  type Client,
  type Message,
} from "discord.js";
import {
  getAiTimezone,
  getAllPrivateAgendas,
  getPrivateAgenda,
  hashUserId,
  savePrivateAgenda,
  type PrivateAgendaData,
  type PrivateAgendaEvent,
  type PrivateAgendaRecurrence,
  type PrivateAgendaReminderStatus,
} from "../lib/db.js";
import { logger } from "../lib/logger.js";
import { getEffectiveLanguage } from "./effective-language.js";
import {
  formatAgendaTime,
  addLocalCalendarDays,
  isValidTimeZone,
  localDateTimeAt,
  parseDurationMs,
  resolveLocalDateTime,
  weekdayForLocalDate,
} from "./private-agenda-time.js";

const DEFAULT_TIMEZONE = "Europe/Paris";
const DEFAULT_REMINDER_LEAD_MS = 10 * 60_000;
const SCHEDULER_INTERVAL_MS = 15_000;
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

function reminderLeadLabel(leadMs: number, french: boolean): string {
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

export interface PrivateAgendaDependencies {
  load: (userId: string) => Promise<PrivateAgendaData | null>;
  save: (userId: string, data: PrivateAgendaData) => Promise<void>;
  list: () => Promise<PrivateAgendaData[]>;
  suggestedTimezone: (userId: string) => Promise<string | null>;
  now: () => number;
  sendReminder: (client: Client, userId: string, content: string, buttonEventId?: string, french?: boolean) => Promise<void>;
}

const defaultDependencies: PrivateAgendaDependencies = {
  load: getPrivateAgenda,
  save: savePrivateAgenda,
  list: getAllPrivateAgendas,
  suggestedTimezone: async userId => (await getAiTimezone(userId))?.timezone ?? null,
  now: () => Date.now(),
  sendReminder: async (client, userId, content, buttonEventId, french = false) => {
    const user = await client.users.fetch(userId);
    if (user.id !== userId) throw new Error("Recipient identity did not match");
    const components = buttonEventId ? [buildReminderSnoozeRow(buttonEventId, french)] : [];
    await user.send({ content, components, allowedMentions: { parse: [] } });
  },
};

const userLocks = new Map<string, Promise<void>>();
let schedulerRunning = false;
const startedSchedulers = new WeakSet<Client>();
let lastSchedulerLoadWarningAt = 0;

function language(message: Message): "fr" | "en" {
  return getEffectiveLanguage(message.guildId, message.author.id) === "fr" ? "fr" : "en";
}

function freshId(events: PrivateAgendaEvent[], reservedIds: string[] = []): string {
  let id = "";
  do {
    id = randomBytes(4).toString("hex").slice(0, 6).toUpperCase();
  } while (reservedIds.includes(id) || events.some(event => event.id === id || event.currentOccurrenceId === id));
  return id;
}

async function createAgenda(userId: string, dependencies: PrivateAgendaDependencies): Promise<PrivateAgendaData> {
  const suggested = await dependencies.suggestedTimezone(userId).catch(() => null);
  return {
    userId,
    timezone: suggested && isValidTimeZone(suggested) ? suggested : DEFAULT_TIMEZONE,
    events: [],
    updatedAt: new Date(dependencies.now()).toISOString(),
  };
}

async function withAgendaLock<T>(
  userId: string,
  dependencies: PrivateAgendaDependencies,
  operation: (agenda: PrivateAgendaData) => Promise<{ changed: boolean; value: T }> | { changed: boolean; value: T },
): Promise<T> {
  const previous = userLocks.get(userId) ?? Promise.resolve();
  let value!: T;
  const run = previous.catch(() => undefined).then(async () => {
    const agenda = await dependencies.load(userId) ?? await createAgenda(userId, dependencies);
    const result = await operation(agenda);
    value = result.value;
    if (result.changed) {
      agenda.updatedAt = new Date(dependencies.now()).toISOString();
      await dependencies.save(userId, agenda);
    }
  });
  const tail = run.then(() => undefined, () => undefined);
  userLocks.set(userId, tail);
  try {
    await run;
    return value;
  } finally {
    if (userLocks.get(userId) === tail) userLocks.delete(userId);
  }
}

async function readAgenda(userId: string, dependencies: PrivateAgendaDependencies): Promise<PrivateAgendaData> {
  return await dependencies.load(userId) ?? createAgenda(userId, dependencies);
}

async function sendPrivateReply(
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

function usage(french: boolean, prefix: string): string {
  return french
    ? `📅 **Agenda privé**\n\`${prefix}agenda timezone Europe/Paris\`\n\`${prefix}agenda add AAAA-MM-JJ HH:MM [--rappel 10m] [--repeat daily|weekly] [--days lun,mer] [--until AAAA-MM-JJ] <titre>\`\n\`${prefix}agenda list\`\n\`${prefix}agenda edit <ID> AAAA-MM-JJ HH:MM <titre>\`\n\`${prefix}agenda cancel <ID>\` · \`${prefix}agenda remind <ID>\` · \`${prefix}agenda delete <ID>\`\n⏱️ \`${prefix}timer 20m <libellé>\` · \`${prefix}timer cancel <ID>\`\nEn mention ou en MP : « annule le rappel de demain », « décale-le à 16h » ou « reporte ce rappel de 10 minutes ». Les détails restent privés.`
    : `📅 **Private agenda**\n\`${prefix}agenda timezone Europe/Paris\`\n\`${prefix}agenda add YYYY-MM-DD HH:MM [--remind 10m] [--repeat daily|weekly] [--days mon,wed] [--until YYYY-MM-DD] <title>\`\n\`${prefix}agenda list\`\n\`${prefix}agenda edit <ID> YYYY-MM-DD HH:MM <title>\`\n\`${prefix}agenda cancel <ID>\` · \`${prefix}agenda remind <ID>\` · \`${prefix}agenda delete <ID>\`\n⏱️ \`${prefix}timer 20m <label>\` · \`${prefix}timer cancel <ID>\`\nIn a bot mention or DM: “cancel tomorrow’s reminder”, “move it to 4pm”, or “snooze this reminder for 10 minutes”. Details stay private.`;
}

function parseReminderAndTitle(
  parts: string[],
  defaultLeadMs: number,
  french: boolean,
): { title: string; leadMs: number; explicitlySet: boolean } | { error: string } {
  let leadMs = defaultLeadMs;
  let explicitlySet = false;
  let titleParts = parts;
  if (parts[0]?.toLowerCase() === "--rappel" || parts[0]?.toLowerCase() === "--remind") {
    const parsed = parseDurationMs(parts[1] ?? "", true);
    if (parsed === null) {
      return { error: french ? "Le rappel doit être une durée comme `10m`, `2h` ou `0m`." : "Reminder lead time must look like `10m`, `2h` or `0m`." };
    }
    leadMs = parsed;
    explicitlySet = true;
    titleParts = parts.slice(2);
  }
  const title = titleParts.join(" ").replace(/\s+/g, " ").trim();
  if (!title || title.length > 120 || /[\r\n]/.test(title)) {
    return { error: french ? "Ajoute un titre de 1 à 120 caractères." : "Add a title between 1 and 120 characters." };
  }
  return { title, leadMs, explicitlySet };
}

function resolveAppointment(
  date: string,
  time: string,
  timezone: string,
  nowMs: number,
  french: boolean,
): { epochMs: number } | { error: string } {
  const resolved = resolveLocalDateTime(date, time, timezone);
  if (!resolved.ok) {
    const errors = french
      ? {
          invalid: "Date ou heure invalide. Utilise `AAAA-MM-JJ HH:MM`.",
          timezone: "Le fuseau horaire enregistré n’est pas valide; règle-le avec `agenda timezone Europe/Paris`.",
          nonexistent: "Cette heure locale n’existe pas à cause du changement d’heure. Choisis une autre heure.",
          ambiguous: "Cette heure locale se produit deux fois à cause du changement d’heure. Choisis une autre heure.",
        }
      : {
          invalid: "Invalid date or time. Use `YYYY-MM-DD HH:MM`.",
          timezone: "The saved time zone is invalid; set it with `agenda timezone Europe/Paris`.",
          nonexistent: "That local time does not exist because of a clock change. Choose another time.",
          ambiguous: "That local time occurs twice because of a clock change. Choose another time.",
        };
    return { error: errors[resolved.reason] };
  }
  if (resolved.epochMs <= nowMs) {
    return { error: french ? "Choisis une date et une heure dans le futur." : "Choose a date and time in the future." };
  }
  return { epochMs: resolved.epochMs };
}

function buildList(agenda: PrivateAgendaData, french: boolean, nowMs: number): string {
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

const weekdayAliases: Record<string, number> = {
  sun: 0, sunday: 0, dim: 0, dimanche: 0,
  mon: 1, monday: 1, lun: 1, lundi: 1,
  tue: 2, tues: 2, tuesday: 2, mar: 2, mardi: 2,
  wed: 3, weds: 3, wednesday: 3, mer: 3, mercredi: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4, jeu: 4, jeudi: 4,
  fri: 5, friday: 5, ven: 5, vendredi: 5,
  sat: 6, saturday: 6, sam: 6, samedi: 6,
};

function parseWeekdays(value: string): number[] | null {
  const names = value.toLowerCase().split(/[,+]/).map(day => day.trim()).filter(Boolean);
  if (!names.length) return null;
  const days = names.map(day => weekdayAliases[day]);
  if (days.some(day => day === undefined) || new Set(days).size !== days.length) return null;
  return days.sort((a, b) => a! - b!) as number[];
}

function parseEventOptions(
  parts: string[],
  defaultLeadMs: number,
  timezone: string,
  startAtMs: number,
  french: boolean,
): { title: string; leadMs: number; recurrence?: PrivateAgendaRecurrence } | { error: string } {
  let leadMs = defaultLeadMs;
  let frequency: "daily" | "weekly" | undefined;
  let weekdays: number[] | undefined;
  let endsOn: string | undefined;
  const titleParts: string[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]!.toLowerCase();
    if (part === "--remind" || part === "--rappel") {
      const parsed = parseDurationMs(parts[index + 1] ?? "", true);
      if (parsed === null) return { error: french ? "Le rappel doit être une durée comme `10m`, `2h` ou `0m`." : "Reminder lead time must look like `10m`, `2h` or `0m`." };
      leadMs = parsed;
      index += 1;
    } else if (part === "--repeat" || part === "--répéter" || part === "--repeter") {
      const repeat = parts[index + 1]?.toLowerCase();
      if (repeat !== "daily" && repeat !== "weekly" && repeat !== "quotidien" && repeat !== "quotidienne" && repeat !== "hebdo" && repeat !== "weekly") {
        return { error: french ? "Choisis `daily` ou `weekly` pour la répétition." : "Choose `daily` or `weekly` for repetition." };
      }
      frequency = repeat === "daily" || repeat === "quotidien" || repeat === "quotidienne" ? "daily" : "weekly";
      index += 1;
    } else if (part === "--days" || part === "--jours") {
      const parsed = parseWeekdays(parts[index + 1] ?? "");
      if (!parsed) return { error: french ? "Indique les jours, par exemple `--jours lun,mer,ven`." : "List weekdays, for example `--days mon,wed,fri`." };
      weekdays = parsed;
      index += 1;
    } else if (part === "--until" || part === "--jusquau") {
      endsOn = parts[index + 1];
      if (!endsOn || !/^\d{4}-\d{2}-\d{2}$/.test(endsOn) || !resolveLocalDateTime(endsOn, "12:00", timezone).ok) {
        return { error: french ? "La fin doit être une date valide au format `AAAA-MM-JJ`." : "The end date must be valid and use `YYYY-MM-DD`." };
      }
      index += 1;
    } else {
      titleParts.push(parts[index]!);
    }
  }
  const title = titleParts.join(" ").replace(/\s+/g, " ").trim();
  if (!title || title.length > 120 || /[\r\n]/.test(title)) {
    return { error: french ? "Ajoute un titre de 1 à 120 caractères." : "Add a title between 1 and 120 characters." };
  }
  if (!frequency && (weekdays || endsOn)) {
    return { error: french ? "Les options de jours et de fin nécessitent `--repeat daily` ou `--repeat weekly`." : "Weekday and end-date options require `--repeat daily` or `--repeat weekly`." };
  }
  if (!frequency) return { title, leadMs };
  const local = localDateTimeAt(startAtMs, timezone);
  if (!local) return { error: french ? "Impossible de lire l’heure locale de l’événement." : "Could not read the event's local time." };
  if (endsOn && endsOn < local.date) return { error: french ? "La date de fin doit être le jour de l’événement ou après." : "The end date must be on or after the event date." };
  if (frequency === "weekly") {
    weekdays ??= [weekdayForLocalDate(local.date)!];
    if (!weekdays.includes(weekdayForLocalDate(local.date)!)) {
      return { error: french ? "Le premier événement doit tomber sur l’un des jours choisis." : "The first event must fall on one of the selected weekdays." };
    }
  } else if (weekdays) {
    return { error: french ? "Les jours précis s’utilisent avec une répétition `weekly`." : "Selected weekdays are only used with `weekly` repetition." };
  }
  return {
    title,
    leadMs,
    recurrence: {
      frequency,
      ...(weekdays ? { weekdays } : {}),
      timezone,
      localTime: local.time,
      ...(endsOn ? { endsOn } : {}),
    },
  };
}

async function addEvent(
  userId: string,
  date: string,
  time: string,
  reminderParts: string[],
  french: boolean,
  dependencies: PrivateAgendaDependencies,
): Promise<string> {
  return withAgendaLock(userId, dependencies, agenda => {
    const resolved = resolveAppointment(date, time, agenda.timezone, dependencies.now(), french);
    if ("error" in resolved) return { changed: false, value: resolved.error };
    const parsed = parseEventOptions(reminderParts, DEFAULT_REMINDER_LEAD_MS, agenda.timezone, resolved.epochMs, french);
    if ("error" in parsed) return { changed: false, value: parsed.error };
    const startsAt = new Date(resolved.epochMs).toISOString();
    const reminderAt = new Date(resolved.epochMs - parsed.leadMs).toISOString();
    const id = freshId(agenda.events);
    const event: PrivateAgendaEvent = {
      id,
      kind: "event",
      title: parsed.title,
      startsAt,
      reminderAt,
      reminderLeadMs: parsed.leadMs,
      reminderStatus: "pending",
      ...(parsed.recurrence ? {
        recurrence: parsed.recurrence,
        currentOccurrenceId: freshId(agenda.events, [id]),
      } : {}),
      createdAt: new Date(dependencies.now()).toISOString(),
      updatedAt: new Date(dependencies.now()).toISOString(),
    };
    agenda.events.push(event);
    return {
      changed: true,
      value: french
        ? `✅ **Événement ajouté** · \`${event.id}\`\n${event.title}\n${formatAgendaTime(resolved.epochMs, agenda.timezone, true)}${parsed.recurrence ? `\nRépétition : ${parsed.recurrence.frequency === "daily" ? "chaque jour" : `chaque ${parsed.recurrence.weekdays?.map(day => ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"][day]).join(", ")}`}${parsed.recurrence.endsOn ? ` jusqu’au ${parsed.recurrence.endsOn}` : ""}` : ""}\nRappel : ${formatAgendaTime(resolved.epochMs - parsed.leadMs, agenda.timezone, true)}`
        : `✅ **Event added** · \`${event.id}\`\n${event.title}\n${formatAgendaTime(resolved.epochMs, agenda.timezone, false)}${parsed.recurrence ? `\nRepeats: ${parsed.recurrence.frequency === "daily" ? "daily" : `weekly on ${parsed.recurrence.weekdays?.map(day => ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][day]).join(", ")}`}${parsed.recurrence.endsOn ? ` until ${parsed.recurrence.endsOn}` : ""}` : ""}\nReminder: ${formatAgendaTime(resolved.epochMs - parsed.leadMs, agenda.timezone, false)}`,
    };
  });
}

function nextRecurringStart(
  recurrence: PrivateAgendaRecurrence,
  currentStartMs: number,
  reminderLeadMs: number,
  nowMs: number,
): number | null {
  const current = localDateTimeAt(currentStartMs, recurrence.timezone);
  if (!current) return null;
  let date = current.date;
  for (let offset = 1; offset <= 3660; offset += 1) {
    const candidateDate = addLocalCalendarDays(current.date, offset);
    if (!candidateDate) return null;
    date = candidateDate;
    if (recurrence.endsOn && date > recurrence.endsOn) return null;
    if (recurrence.frequency === "weekly" && !recurrence.weekdays?.includes(weekdayForLocalDate(date) ?? -1)) continue;
    const resolved = resolveLocalDateTime(date, recurrence.localTime, recurrence.timezone);
    if (!resolved.ok || resolved.epochMs <= currentStartMs) continue;
    if (resolved.epochMs - reminderLeadMs <= nowMs) continue;
    return resolved.epochMs;
  }
  return null;
}

export function buildReminderSnoozeRow(eventId: string, french = false): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`private_agenda_snooze:${eventId}:10m`).setLabel(french ? "Reporter 10 min" : "Snooze 10m").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`private_agenda_snooze:${eventId}:1h`).setLabel(french ? "Reporter 1 h" : "Snooze 1h").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`private_agenda_snooze:${eventId}:1d`).setLabel(french ? "Reporter 1 jour" : "Snooze 1d").setStyle(ButtonStyle.Secondary),
  );
}

export async function snoozePrivateAgendaReminder(
  userId: string,
  eventId: string,
  durationMs: number,
  french: boolean,
  dependencies: PrivateAgendaDependencies = defaultDependencies,
): Promise<string> {
  return withAgendaLock(userId, dependencies, agenda => {
    const event = agenda.events.find(item => item.id === eventId.toUpperCase() && item.kind === "event");
    if (!event) return { changed: false, value: french ? "❌ Rappel introuvable dans ton agenda." : "❌ Reminder not found in your agenda." };
    if (event.reminderStatus === "sending") {
      return { changed: false, value: french ? "⏳ L’envoi de ce rappel a déjà commencé." : "⏳ This reminder is already being sent." };
    }
    if (event.reminderStatus === "cancelled") {
      return { changed: false, value: french ? "🔕 Ce rappel est désactivé. Réactive-le avant de le reporter." : "🔕 This reminder is disabled. Re-enable it before snoozing." };
    }
    if (!Number.isSafeInteger(durationMs) || durationMs < 10_000 || durationMs > 30 * 86_400_000) {
      return { changed: false, value: french ? "❌ Choisis un délai entre 10 secondes et 30 jours." : "❌ Choose an interval between 10 seconds and 30 days." };
    }
    const reminderAtMs = dependencies.now() + durationMs;
    event.reminderAt = new Date(reminderAtMs).toISOString();
    event.reminderStatus = "pending";
    delete event.reminderClaimedAt;
    event.updatedAt = new Date(dependencies.now()).toISOString();
    return {
      changed: true,
      value: french
        ? `⏰ Rappel reporté · \`${event.id}\`\n${event.title}\n${formatAgendaTime(reminderAtMs, agenda.timezone, true)}`
        : `⏰ Reminder snoozed · \`${event.id}\`\n${event.title}\n${formatAgendaTime(reminderAtMs, agenda.timezone, false)}`,
    };
  });
}

export async function getPrivateAgendaTimezone(
  userId: string,
  dependencies: PrivateAgendaDependencies = defaultDependencies,
): Promise<string> {
  return (await readAgenda(userId, dependencies)).timezone;
}

export type ConversationReminderResult =
  | { ok: true; eventId: string; confirmation: string }
  | { ok: false; message: string };

export interface PendingConversationReminderList {
  timezone: string;
  events: PrivateAgendaEvent[];
}

export async function listPendingConversationReminders(
  userId: string,
  dependencies: PrivateAgendaDependencies = defaultDependencies,
  includeRecentlySent = false,
): Promise<PendingConversationReminderList> {
  const agenda = await readAgenda(userId, dependencies);
  return {
    timezone: agenda.timezone,
    events: agenda.events.filter(event =>
      event.kind === "event" &&
      event.reminderAt !== null &&
      (event.reminderStatus === "pending" || event.reminderStatus === "failed"
        || (includeRecentlySent && event.reminderStatus === "sent"
          && dependencies.now() - Date.parse(event.updatedAt) <= 7 * 86_400_000)),
    ),
  };
}

async function createConversationAgendaEntry(
  userId: string,
  dueAtMs: number,
  title: string,
  reminderLeadMs: number,
  french: boolean,
  dependencies: PrivateAgendaDependencies = defaultDependencies,
  appointmentReminders = false,
  customReminderLeadMs?: number[],
): Promise<ConversationReminderResult> {
  const cleanTitle = title.replace(/\s+/g, " ").trim();
  if (!cleanTitle || cleanTitle.length > 120 || /[\r\n]/.test(title)) {
    return { ok: false, message: french ? "Le titre du rappel doit faire entre 1 et 120 caractères." : "The reminder title must be between 1 and 120 characters." };
  }

  try {
    const result = await withAgendaLock<ConversationReminderResult>(userId, dependencies, (agenda) => {
      const now = dependencies.now();
      if (!Number.isFinite(dueAtMs) || dueAtMs < now + 10_000) {
        return { changed: false, value: { ok: false as const, message: french ? "Choisis un moment dans le futur." : "Choose a time in the future." } };
      }
      if (!isValidTimeZone(agenda.timezone)) {
        return { changed: false, value: { ok: false as const, message: french ? "Le fuseau horaire de ton agenda est invalide." : "Your agenda time zone is invalid." } };
      }
      const timestamp = new Date(dueAtMs).toISOString();
      let reminderPlan: { at: string; leadMs: number }[] | undefined;
      let skippedRequestedAlerts = false;
      if (customReminderLeadMs?.length) {
        if (customReminderLeadMs.length > 4 || customReminderLeadMs.some(leadMs =>
          !Number.isSafeInteger(leadMs) || leadMs < 0 || leadMs > 365 * 86_400_000,
        )) {
          return {
            changed: false,
            value: { ok: false as const, message: french ? "Je peux programmer jusqu’à quatre alertes, entre l’heure du rendez-vous et 365 jours avant." : "I can schedule up to four alerts, from event time to 365 days before." },
          };
        }
        const candidates = [...new Set(customReminderLeadMs)]
          .sort((a, b) => b - a)
          .map(leadMs => ({ at: new Date(dueAtMs - leadMs).toISOString(), leadMs }));
        reminderPlan = candidates.filter(item => Date.parse(item.at) > now + 10_000);
        skippedRequestedAlerts = reminderPlan.length < candidates.length;
        if (!reminderPlan.length) {
          return {
            changed: false,
            value: { ok: false as const, message: french ? "Toutes les alertes demandées seraient déjà passées. Choisis des alertes plus proches du rendez-vous." : "All requested alerts would already have passed. Choose alerts closer to the event." },
          };
        }
      } else if (appointmentReminders) {
        const localStart = localDateTimeAt(dueAtMs, agenda.timezone);
        const previousDate = localStart ? addLocalCalendarDays(localStart.date, -1) : null;
        const previousDay = localStart && previousDate
          ? resolveLocalDateTime(previousDate, localStart.time, agenda.timezone)
          : null;
        const candidates = [
          previousDay?.ok ? { at: new Date(previousDay.epochMs).toISOString(), leadMs: dueAtMs - previousDay.epochMs } : null,
          { at: new Date(dueAtMs - DEFAULT_REMINDER_LEAD_MS).toISOString(), leadMs: DEFAULT_REMINDER_LEAD_MS },
        ].filter((item): item is { at: string; leadMs: number } => item !== null);
        reminderPlan = candidates.filter(item => Date.parse(item.at) > now + 10_000);
        if (!reminderPlan.length) reminderPlan = [candidates[candidates.length - 1]!];
      }
      const firstReminder = reminderPlan?.[0] ?? {
        at: new Date(dueAtMs - reminderLeadMs).toISOString(),
        leadMs: reminderLeadMs,
      };
      const event: PrivateAgendaEvent = {
        id: freshId(agenda.events),
        kind: "event",
        title: cleanTitle,
        startsAt: timestamp,
        reminderAt: firstReminder.at,
        reminderLeadMs: firstReminder.leadMs,
        reminderStatus: "pending",
        ...(reminderPlan ? { reminderPlan } : {}),
        createdAt: new Date(now).toISOString(),
        updatedAt: new Date(now).toISOString(),
      };
      agenda.events.push(event);
      const when = formatAgendaTime(dueAtMs, agenda.timezone, french);
      const reminders = reminderPlan?.map(item => {
        const label = reminderLeadLabel(item.leadMs, french);
        return `${label} : ${formatAgendaTime(Date.parse(item.at), agenda.timezone, french)}`;
      });
      const skippedNotice = skippedRequestedAlerts
        ? french ? "\nCertaines alertes demandées étaient déjà passées; seules les alertes à venir sont programmées." : "\nSome requested alert times had already passed; only future alerts were scheduled."
        : "";
      return {
        changed: true,
        value: {
          ok: true as const,
          eventId: event.id,
          confirmation: reminderLeadMs === 0
            ? french
              ? `✅ Rappel enregistré · \`${event.id}\`\n${cleanTitle}\n${when}`
              : `✅ Reminder saved · \`${event.id}\`\n${cleanTitle}\n${when}`
            : french
              ? `✅ Événement ajouté · \`${event.id}\`\n${cleanTitle}\n${when}\n${reminders
                ? `Rappels : ${reminders.join(" · ")}${skippedNotice}`
                : `Rappel : ${formatAgendaTime(Date.parse(firstReminder.at), agenda.timezone, true)}${skippedNotice}`}`
              : `✅ Event added · \`${event.id}\`\n${cleanTitle}\n${when}\n${reminders
                ? `Reminders: ${reminders.join(" · ")}${skippedNotice}`
                : `Reminder: ${formatAgendaTime(Date.parse(firstReminder.at), agenda.timezone, false)}${skippedNotice}`}`,
        },
      };
    });
    return result;
  } catch (error) {
    logger.error({ error, ownerKey: hashUserId(userId) }, "Could not save a conversation reminder");
    return {
      ok: false,
      message: french
        ? "🔒 Je n’ai pas pu enregistrer ce rappel. Rien n’a été ajouté."
        : "🔒 I couldn't save this reminder. Nothing was added.",
    };
  }
}

export function createConversationReminder(
  userId: string,
  dueAtMs: number,
  title: string,
  french: boolean,
  dependencies: PrivateAgendaDependencies = defaultDependencies,
): Promise<ConversationReminderResult> {
  return createConversationAgendaEntry(userId, dueAtMs, title, 0, french, dependencies);
}

export function createConversationAgendaEvent(
  userId: string,
  startsAtMs: number,
  title: string,
  french: boolean,
  dependencies: PrivateAgendaDependencies = defaultDependencies,
  reminderOffsetsMs?: number[],
): Promise<ConversationReminderResult> {
  return createConversationAgendaEntry(userId, startsAtMs, title, DEFAULT_REMINDER_LEAD_MS, french, dependencies, true, reminderOffsetsMs);
}

export async function editPrivateAgendaEvent(
  userId: string,
  id: string,
  date: string,
  time: string,
  reminderParts: string[],
  french: boolean,
  dependencies: PrivateAgendaDependencies = defaultDependencies,
): Promise<string> {
  return withAgendaLock(userId, dependencies, agenda => {
    const event = agenda.events.find(item => item.id === id.toUpperCase() && item.kind === "event" && !item.seriesId);
    if (!event) return { changed: false, value: french ? "❌ Événement introuvable dans ton agenda." : "❌ Event not found in your agenda." };
    const parsed = parseReminderAndTitle(reminderParts, event.reminderLeadMs, french);
    if ("error" in parsed) return { changed: false, value: parsed.error };
    const resolved = resolveAppointment(date, time, agenda.timezone, dependencies.now(), french);
    if ("error" in resolved) return { changed: false, value: resolved.error };
    if (event.recurrence) {
      const local = localDateTimeAt(resolved.epochMs, agenda.timezone);
      if (!local || (event.recurrence.endsOn && local.date > event.recurrence.endsOn)) {
        return { changed: false, value: french ? "❌ La prochaine occurrence doit précéder la date de fin de la répétition." : "❌ The next occurrence must be on or before the repeat end date." };
      }
      if (event.recurrence.frequency === "weekly" && !event.recurrence.weekdays?.includes(weekdayForLocalDate(local.date) ?? -1)) {
        return { changed: false, value: french ? "❌ Choisis un jour inclus dans la répétition hebdomadaire." : "❌ Choose a day included in the weekly repeat." };
      }
      event.recurrence = { ...event.recurrence, timezone: agenda.timezone, localTime: local.time };
    }
    event.title = parsed.title;
    event.startsAt = new Date(resolved.epochMs).toISOString();
    event.updatedAt = new Date(dependencies.now()).toISOString();
    if (event.reminderStatus !== "cancelled" || parsed.explicitlySet) {
      if (event.reminderPlan?.length && !parsed.explicitlySet) {
        const rebased = event.reminderPlan.map(item => {
          if (item.leadMs >= 23 * 60 * 60_000 && item.leadMs <= 25 * 60 * 60_000) {
            const local = localDateTimeAt(resolved.epochMs, agenda.timezone);
            const previousDate = local ? addLocalCalendarDays(local.date, -1) : null;
            const previousDay = local && previousDate
              ? resolveLocalDateTime(previousDate, local.time, agenda.timezone)
              : null;
            return previousDay?.ok
              ? { ...item, at: new Date(previousDay.epochMs).toISOString(), leadMs: resolved.epochMs - previousDay.epochMs }
              : null;
          }
          return { ...item, at: new Date(resolved.epochMs - item.leadMs).toISOString() };
        }).filter((item): item is { at: string; leadMs: number } => item !== null);
        const remaining = rebased.filter(item => Date.parse(item.at) > dependencies.now() + 10_000);
        event.reminderPlan = remaining.length ? remaining : [rebased.at(-1)!];
        event.reminderLeadMs = event.reminderPlan[0]!.leadMs;
        event.reminderAt = event.reminderPlan[0]!.at;
      } else {
        event.reminderLeadMs = parsed.leadMs;
        event.reminderAt = new Date(resolved.epochMs - parsed.leadMs).toISOString();
        delete event.reminderPlan;
      }
      event.reminderStatus = "pending";
      delete event.reminderClaimedAt;
    }
    const reminderTimes = event.reminderPlan?.length
      ? event.reminderPlan.map(item => Date.parse(item.at))
      : event.reminderAt ? [Date.parse(event.reminderAt)] : [];
    const reminderLabel = reminderTimes.length > 1
      ? (french ? "Rappels" : "Reminders")
      : (french ? "Rappel" : "Reminder");
    const reminderSummary = reminderTimes.length
      ? `\n${reminderLabel} : ${reminderTimes.map(at => formatAgendaTime(at, agenda.timezone, french)).join(" · ")}`
      : `\n${french ? "Rappel désactivé" : "Reminder disabled"}`;
    return {
      changed: true,
      value: french
        ? `✅ Événement \`${event.id}\` modifié.\n${event.title}\n${formatAgendaTime(resolved.epochMs, agenda.timezone, true)}${reminderSummary}`
        : `✅ Event \`${event.id}\` updated.\n${event.title}\n${formatAgendaTime(resolved.epochMs, agenda.timezone, false)}${reminderSummary}`,
    };
  });
}

export async function listConversationAgendaEvents(
  userId: string,
  dependencies: PrivateAgendaDependencies = defaultDependencies,
): Promise<{ timezone: string; events: PrivateAgendaEvent[] }> {
  const agenda = await readAgenda(userId, dependencies);
  return {
    timezone: agenda.timezone,
    events: agenda.events.filter(event => event.kind === "event" && !event.seriesId),
  };
}

export async function deletePrivateAgendaEvent(
  userId: string,
  id: string,
  french: boolean,
  dependencies: PrivateAgendaDependencies = defaultDependencies,
): Promise<string> {
  return withAgendaLock(userId, dependencies, agenda => {
    const index = agenda.events.findIndex(item =>
      item.id === id.toUpperCase() && item.kind === "event" && !item.seriesId,
    );
    if (index < 0) {
      return { changed: false, value: french ? "❌ Événement introuvable dans ton agenda." : "❌ Event not found in your agenda." };
    }
    const [event] = agenda.events.splice(index, 1);
    return {
      changed: true,
      value: french
        ? `🗑️ Événement \`${event!.id}\` supprimé.\n${event!.title}\n${formatAgendaTime(Date.parse(event!.startsAt), agenda.timezone, true)}`
        : `🗑️ Event \`${event!.id}\` deleted.\n${event!.title}\n${formatAgendaTime(Date.parse(event!.startsAt), agenda.timezone, false)}`,
    };
  });
}

export type RecentAgendaUndoResult =
  | { kind: "undone"; message: string }
  | { kind: "expired"; message: string }
  | { kind: "changed"; message: string }
  | { kind: "missing"; message: string };

export async function undoRecentPrivateAgendaEvent(
  userId: string,
  id: string,
  french: boolean,
  dependencies: PrivateAgendaDependencies = defaultDependencies,
  maxAgeMs = 2 * 60_000,
): Promise<RecentAgendaUndoResult> {
  return withAgendaLock<RecentAgendaUndoResult>(userId, dependencies, agenda => {
    const index = agenda.events.findIndex(item =>
      item.id === id.toUpperCase() && item.kind === "event" && !item.seriesId,
    );
    if (index < 0) {
      return {
        changed: false,
        value: {
          kind: "missing" as const,
          message: french ? "Je ne trouve plus cet événement dans ton agenda." : "I can no longer find this event in your agenda.",
        },
      };
    }
    const event = agenda.events[index]!;
    const createdAt = Date.parse(event.createdAt);
    const age = dependencies.now() - createdAt;
    if (!Number.isFinite(createdAt) || age < 0 || age > maxAgeMs) {
      return {
        changed: false,
        value: {
          kind: "expired" as const,
          message: french ? "Le délai pour annuler cet ajout est passé. Aucun changement n’a été fait." : "The time to undo this addition has passed. Nothing was changed.",
        },
      };
    }
    if (
      event.updatedAt !== event.createdAt ||
      event.reminderStatus !== "pending" ||
      Boolean(event.reminderClaimedAt) ||
      Boolean(event.recurrence)
    ) {
      return {
        changed: false,
        value: {
          kind: "changed" as const,
          message: french ? "Cet événement a déjà changé ou son rappel a commencé. Je ne l’ai pas supprimé." : "This event has changed or its reminder has started. I didn't delete it.",
        },
      };
    }
    agenda.events.splice(index, 1);
    return {
      changed: true,
      value: {
        kind: "undone" as const,
        message: french ? `↩️ Ajout annulé · ${event.title}` : `↩️ Addition undone · ${event.title}`,
      },
    };
  });
}

async function mutateEvent(
  userId: string,
  id: string,
  action: "cancel" | "remind" | "delete",
  french: boolean,
  dependencies: PrivateAgendaDependencies,
): Promise<string> {
  return withAgendaLock(userId, dependencies, agenda => {
    const index = agenda.events.findIndex(item => item.id === id.toUpperCase());
    if (index < 0) return { changed: false, value: french ? "❌ Élément introuvable dans ton agenda." : "❌ Item not found in your agenda." };
    const event = agenda.events[index]!;
    if (event.seriesId) {
      return { changed: false, value: french ? "ℹ️ Une occurrence passée d’une répétition ne peut pas être modifiée ni supprimée." : "ℹ️ A past occurrence in a repeating series can't be edited or deleted." };
    }
    if (action === "delete") {
      agenda.events.splice(index, 1);
      return { changed: true, value: french ? `🗑️ Élément \`${event.id}\` supprimé.` : `🗑️ Item \`${event.id}\` deleted.` };
    }
    if (action === "cancel") {
      if (event.reminderStatus === "sent") return { changed: false, value: french ? "ℹ️ Ce rappel a déjà été envoyé. Tu peux supprimer l’élément avec `agenda delete`." : "ℹ️ This reminder has already been sent. You can remove it with `agenda delete`." };
      if (event.reminderStatus === "sending") return { changed: false, value: french ? "⏳ L’envoi de ce rappel a déjà commencé; je ne peux plus l’annuler à temps." : "⏳ This reminder is already being sent, so I can't cancel it in time." };
      event.reminderStatus = "cancelled";
      event.reminderAt = null;
      delete event.reminderClaimedAt;
      event.updatedAt = new Date(dependencies.now()).toISOString();
      return { changed: true, value: french ? `🔕 Rappel de \`${event.id}\` désactivé. L’événement reste dans ton agenda.` : `🔕 Reminder for \`${event.id}\` disabled. The event stays in your agenda.` };
    }
    if (!isValidTimeZone(agenda.timezone)) {
      return { changed: false, value: french ? "❌ Fuseau horaire invalide; règle-le avant de réactiver le rappel." : "❌ Invalid time zone; update it before re-enabling the reminder." };
    }
    event.reminderAt = event.reminderPlan?.[0]?.at
      ?? new Date(Date.parse(event.startsAt) - event.reminderLeadMs).toISOString();
    event.reminderStatus = "pending";
    delete event.reminderClaimedAt;
    event.updatedAt = new Date(dependencies.now()).toISOString();
    return { changed: true, value: french ? `🔔 Rappel de \`${event.id}\` réactivé.` : `🔔 Reminder for \`${event.id}\` enabled.` };
  });
}

export function cancelPrivateAgendaReminder(
  userId: string,
  eventId: string,
  french: boolean,
  dependencies: PrivateAgendaDependencies = defaultDependencies,
): Promise<string> {
  return mutateEvent(userId, eventId, "cancel", french, dependencies);
}

export async function reschedulePrivateAgendaReminder(
  userId: string,
  eventId: string,
  dueAtMs: number,
  french: boolean,
  dependencies: PrivateAgendaDependencies = defaultDependencies,
): Promise<string> {
  return withAgendaLock(userId, dependencies, agenda => {
    const event = agenda.events.find(item => item.id === eventId.toUpperCase() && item.kind === "event");
    if (!event) return { changed: false, value: french ? "❌ Rappel introuvable dans ton agenda." : "❌ Reminder not found in your agenda." };
    if (event.reminderStatus === "sent") {
      return { changed: false, value: french ? "ℹ️ Ce rappel a déjà été envoyé; crée-en un nouveau pour choisir une autre heure." : "ℹ️ This reminder has already been sent; create a new one to choose another time." };
    }
    if (event.reminderStatus === "sending") {
      return { changed: false, value: french ? "⏳ L’envoi de ce rappel a déjà commencé; je ne peux plus le déplacer à temps." : "⏳ This reminder is already being sent, so I can't move it in time." };
    }
    if (!Number.isFinite(dueAtMs) || dueAtMs <= dependencies.now() + 10_000) {
      return { changed: false, value: french ? "❌ Choisis une heure future pour le rappel." : "❌ Choose a future time for the reminder." };
    }
    if (!isValidTimeZone(agenda.timezone)) {
      return { changed: false, value: french ? "❌ Fuseau horaire invalide; corrige-le avant de déplacer le rappel." : "❌ Invalid time zone; update it before moving the reminder." };
    }
    const startsAt = Date.parse(event.startsAt);
    if (!Number.isFinite(startsAt)) {
      return { changed: false, value: french ? "❌ La date de cet événement est invalide; modifie-le avec `!agenda`." : "❌ This event has an invalid date; edit it with `!agenda`." };
    }
    if (event.reminderLeadMs > 0 && startsAt <= dependencies.now()) {
      return { changed: false, value: french ? "❌ Cet événement est déjà passé; je ne peux pas déplacer son rappel." : "❌ This event has already passed, so I can't move its reminder." };
    }
    if (event.reminderLeadMs > 0 && dueAtMs >= startsAt) {
      return { changed: false, value: french ? "❌ Le rappel d’un événement doit rester avant l’événement. Pour décaler l’événement, modifie-le dans `!agenda`." : "❌ An event reminder must stay before the event. To move the event itself, edit it in `!agenda`." };
    }
    const nextReminderAt = new Date(dueAtMs).toISOString();
    if (event.reminderLeadMs === 0) {
      event.startsAt = nextReminderAt;
    } else {
      event.reminderLeadMs = startsAt - dueAtMs;
    }
    event.reminderAt = nextReminderAt;
    event.reminderStatus = "pending";
    delete event.reminderPlan;
    delete event.reminderClaimedAt;
    event.updatedAt = new Date(dependencies.now()).toISOString();
    const formatted = formatAgendaTime(dueAtMs, agenda.timezone, french);
    return {
      changed: true,
      value: french
        ? `✅ Rappel déplacé · \`${event.id}\`\n${event.title}\n${formatted}`
        : `✅ Reminder moved · \`${event.id}\`\n${event.title}\n${formatted}`,
    };
  });
}

export async function handlePrivateAgendaCommand(
  message: Message,
  args: string[],
  prefix = "!",
  dependencies: PrivateAgendaDependencies = defaultDependencies,
): Promise<void> {
  const french = language(message) === "fr";
  const userId = message.author.id;
  const sub = args[0]?.toLowerCase();
  try {
    if (!sub || sub === "help" || sub === "aide") {
      await sendPrivateReply(message, usage(french, prefix), french);
      return;
    }
    if (sub === "timezone" || sub === "fuseau") {
      if (!args[1]) {
        const agenda = await readAgenda(userId, dependencies);
        await sendPrivateReply(message, french
          ? `🌍 Fuseau de ton agenda : **${agenda.timezone}**. Change-le avec \`${prefix}agenda timezone Europe/Paris\`.`
          : `🌍 Your agenda time zone is **${agenda.timezone}**. Change it with \`${prefix}agenda timezone Europe/Paris\`.`, french);
        return;
      }
      const timezone = args[1]!.trim();
      if (!isValidTimeZone(timezone)) {
        await sendPrivateReply(message, french ? "❌ Fuseau IANA invalide. Exemple : `Europe/Paris` ou `America/Toronto`." : "❌ Invalid IANA time zone. Example: `Europe/Paris` or `America/Toronto`.", french);
        return;
      }
      const result = await withAgendaLock(userId, dependencies, agenda => {
        agenda.timezone = timezone;
        return { changed: true, value: french ? `✅ Fuseau de ton agenda : **${timezone}**.` : `✅ Agenda time zone: **${timezone}**.` };
      });
      await sendPrivateReply(message, result, french);
      return;
    }
    if (sub === "list" || sub === "liste") {
      const agenda = await readAgenda(userId, dependencies);
      await sendPrivateReply(message, buildList(agenda, french, dependencies.now()), french);
      return;
    }
    if (sub === "add" || sub === "ajouter") {
      if (args.length < 4) {
        await sendPrivateReply(message, usage(french, prefix), french);
        return;
      }
      const result = await addEvent(userId, args[1]!, args[2]!, args.slice(3), french, dependencies);
      await sendPrivateReply(message, result, french);
      return;
    }
    if (sub === "edit" || sub === "modifier") {
      if (args.length < 5) {
        await sendPrivateReply(message, usage(french, prefix), french);
        return;
      }
      const result = await editPrivateAgendaEvent(userId, args[1]!, args[2]!, args[3]!, args.slice(4), french, dependencies);
      await sendPrivateReply(message, result, french);
      return;
    }
    if (sub === "cancel" || sub === "annuler" || sub === "remind" || sub === "rappel" || sub === "delete" || sub === "supprimer") {
      const id = args[1]?.trim();
      if (!id) {
        await sendPrivateReply(message, usage(french, prefix), french);
        return;
      }
      const action = sub === "remind" || sub === "rappel" ? "remind" : sub === "delete" || sub === "supprimer" ? "delete" : "cancel";
      if (action === "delete" || action === "cancel") {
        const confirmation = await requestPrivateAgendaDeletionConfirmation(
          userId,
          id,
          action === "delete" ? "delete" : "disable_reminder",
          french,
          dependencies,
        );
        await sendPrivateReply(message, confirmation.content, french, confirmation.components);
        return;
      }
      const result = await mutateEvent(userId, id, action, french, dependencies);
      await sendPrivateReply(message, result, french);
      return;
    }
    await sendPrivateReply(message, usage(french, prefix), french);
  } catch (err) {
    logger.error({ err, ownerKey: hashUserId(userId) }, "Private agenda command failed");
    await sendPrivateReply(message, french
      ? "🔒 Le stockage chiffré de l’agenda est indisponible. Rien n’a été enregistré."
      : "🔒 Encrypted agenda storage is unavailable. Nothing was saved.", french);
  }
}

export async function handlePrivateTimerCommand(
  message: Message,
  args: string[],
  prefix = "!",
  dependencies: PrivateAgendaDependencies = defaultDependencies,
): Promise<void> {
  const french = language(message) === "fr";
  if (args[0]?.toLowerCase() === "cancel" || args[0]?.toLowerCase() === "annuler") {
    const id = args[1]?.trim();
    if (!id) {
      await sendPrivateReply(message, french
        ? `⏱️ Utilise \`${prefix}timer cancel <ID>\`.`
        : `⏱️ Use \`${prefix}timer cancel <ID>\`.`, french);
      return;
    }
    const confirmation = await requestPrivateAgendaDeletionConfirmation(
      message.author.id,
      id,
      "cancel_timer",
      french,
      dependencies,
    );
    await sendPrivateReply(message, confirmation.content, french, confirmation.components);
    return;
  }
  const durationMs = parseDurationMs(args[0] ?? "");
  const title = args.slice(1).join(" ").replace(/\s+/g, " ").trim()
    || (french ? "Minuteur" : "Timer");
  if (durationMs === null || title.length > 120) {
    await sendPrivateReply(message, french
      ? `⏱️ Utilise \`${prefix}timer 20m <libellé>\` (de 10 secondes à 365 jours).`
      : `⏱️ Use \`${prefix}timer 20m <label>\` (10 seconds to 365 days).`, french);
    return;
  }
  try {
    const userId = message.author.id;
    const nowMs = dependencies.now();
    const result = await withAgendaLock(userId, dependencies, agenda => {
      const event: PrivateAgendaEvent = {
        id: freshId(agenda.events),
        kind: "timer",
        title,
        startsAt: new Date(nowMs + durationMs).toISOString(),
        reminderAt: new Date(nowMs + durationMs).toISOString(),
        reminderLeadMs: 0,
        reminderStatus: "pending",
        createdAt: new Date(nowMs).toISOString(),
        updatedAt: new Date(nowMs).toISOString(),
      };
      agenda.events.push(event);
      return {
        changed: true,
        value: french
          ? `⏱️ Minuteur lancé · \`${event.id}\`\n${event.title}\nFin : ${formatAgendaTime(Date.parse(event.startsAt), agenda.timezone, true)}`
          : `⏱️ Timer started · \`${event.id}\`\n${event.title}\nDue: ${formatAgendaTime(Date.parse(event.startsAt), agenda.timezone, false)}`,
      };
    });
    await sendPrivateReply(message, result, french);
  } catch (err) {
    logger.error({ err, ownerKey: hashUserId(message.author.id) }, "Private timer creation failed");
    await sendPrivateReply(message, french
      ? "🔒 Le stockage chiffré de l’agenda est indisponible. Aucun minuteur n’a été créé."
      : "🔒 Encrypted agenda storage is unavailable. No timer was created.", french);
  }
}

function reminderMessage(event: PrivateAgendaEvent, timezone: string, french: boolean): string {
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

async function claimReminder(
  userId: string,
  eventId: string,
  nowMs: number,
  dependencies: PrivateAgendaDependencies,
): Promise<{ agenda: PrivateAgendaData; event: PrivateAgendaEvent } | null> {
  return withAgendaLock(userId, dependencies, agenda => {
    const event = agenda.events.find(item => item.id === eventId);
    if (!event || event.reminderStatus !== "pending" || !event.reminderAt
      || Date.parse(event.reminderAt) > nowMs || !isValidTimeZone(agenda.timezone)) {
      return { changed: false, value: null };
    }
    event.reminderStatus = "sending";
    event.reminderClaimedAt = new Date(nowMs).toISOString();
    event.updatedAt = new Date(nowMs).toISOString();
    return { changed: true, value: { agenda: { ...agenda }, event: { ...event } } };
  });
}

async function finishReminder(
  userId: string,
  eventId: string,
  claimedAt: string,
  status: Extract<PrivateAgendaReminderStatus, "sent" | "failed">,
  nowMs: number,
  dependencies: PrivateAgendaDependencies,
): Promise<void> {
  await withAgendaLock(userId, dependencies, agenda => {
    const event = agenda.events.find(item => item.id === eventId);
    if (!event || event.reminderStatus !== "sending" || event.reminderClaimedAt !== claimedAt) {
      return { changed: false, value: undefined };
    }
    if (status === "sent" && event.reminderPlan?.length) {
      const remaining = event.reminderPlan.slice(1);
      if (remaining.length) {
        event.reminderPlan = remaining;
        event.reminderAt = remaining[0]!.at;
        event.reminderLeadMs = remaining[0]!.leadMs;
        event.reminderStatus = "pending";
        event.updatedAt = new Date(nowMs).toISOString();
        delete event.reminderClaimedAt;
        return { changed: true, value: undefined };
      }
      delete event.reminderPlan;
    }
    event.reminderStatus = status;
    event.updatedAt = new Date(nowMs).toISOString();
    if (status === "sent" && event.recurrence) {
      const occurrenceId = event.currentOccurrenceId ?? freshId(agenda.events);
      const completed: PrivateAgendaEvent = {
        ...event,
        id: occurrenceId,
        seriesId: event.id,
        reminderStatus: "sent",
        updatedAt: new Date(nowMs).toISOString(),
      };
      delete completed.recurrence;
      delete completed.currentOccurrenceId;
      delete completed.reminderClaimedAt;
      agenda.events.push(completed);

      const nextStart = nextRecurringStart(event.recurrence, Date.parse(event.startsAt), event.reminderLeadMs, nowMs);
      if (nextStart === null) {
        delete event.recurrence;
        delete event.currentOccurrenceId;
      } else {
        event.startsAt = new Date(nextStart).toISOString();
        event.reminderAt = new Date(nextStart - event.reminderLeadMs).toISOString();
        event.reminderStatus = "pending";
        event.currentOccurrenceId = freshId(agenda.events);
      }
    }
    delete event.reminderClaimedAt;
    return { changed: true, value: undefined };
  });
}

export async function runPrivateAgendaReminderCycle(
  client: Client,
  now = new Date(),
  dependencies: PrivateAgendaDependencies = defaultDependencies,
): Promise<void> {
  if (schedulerRunning) return;
  schedulerRunning = true;
  const nowMs = now.getTime();
  try {
    const agendas = await dependencies.list();
    for (const agenda of agendas) {
      if (!agenda.userId || !isValidTimeZone(agenda.timezone)) continue;
      for (const candidate of agenda.events) {
        if (candidate.reminderStatus === "sending" && candidate.reminderClaimedAt
          && nowMs - Date.parse(candidate.reminderClaimedAt) > 2 * 60_000) {
          await finishReminder(
            agenda.userId,
            candidate.id,
            candidate.reminderClaimedAt,
            "failed",
            nowMs,
            dependencies,
          ).catch(err => logger.error({ err, ownerKey: hashUserId(agenda.userId) }, "Stale private reminder could not be released"));
          continue;
        }
        if (candidate.reminderStatus !== "pending" || !candidate.reminderAt
          || Date.parse(candidate.reminderAt) > nowMs) continue;
        const claim = await claimReminder(agenda.userId, candidate.id, nowMs, dependencies);
        if (!claim) continue;
        const claimTime = claim.event.reminderClaimedAt!;
        let sent = false;
        try {
          const current = await dependencies.load(agenda.userId);
          const stillPending = current?.events.some(event =>
            event.id === claim.event.id && event.reminderStatus === "sending" && event.reminderClaimedAt === claimTime,
          ) ?? false;
          if (stillPending && hashUserId(current!.userId) === hashUserId(agenda.userId)) {
            const french = getEffectiveLanguage(null, agenda.userId) === "fr";
            await dependencies.sendReminder(
              client,
              agenda.userId,
              reminderMessage(claim.event, claim.agenda.timezone, french),
              claim.event.kind === "event" ? claim.event.currentOccurrenceId ?? claim.event.id : undefined,
              french,
            );
            sent = true;
          }
        } catch (err) {
          logger.warn({ err, ownerKey: hashUserId(agenda.userId), eventId: claim.event.id }, "Private agenda reminder could not be delivered");
        }
        await finishReminder(agenda.userId, claim.event.id, claimTime, sent ? "sent" : "failed", nowMs, dependencies)
          .catch(err => logger.error({ err, ownerKey: hashUserId(agenda.userId) }, "Private agenda reminder status could not be saved"));
      }
    }
  } catch (err) {
    if (nowMs - lastSchedulerLoadWarningAt >= 5 * 60_000) {
      lastSchedulerLoadWarningAt = nowMs;
      logger.warn({ err }, "Private agenda reminder cycle could not load encrypted records");
    }
  } finally {
    schedulerRunning = false;
  }
}

export function startPrivateAgendaReminderScheduler(client: Client): void {
  if (startedSchedulers.has(client)) return;
  startedSchedulers.add(client);
  const timer = setInterval(() => {
    void runPrivateAgendaReminderCycle(client).catch(err => logger.error({ err }, "Private agenda reminder cycle failed"));
  }, SCHEDULER_INTERVAL_MS);
  timer.unref();
  void runPrivateAgendaReminderCycle(client);
}
