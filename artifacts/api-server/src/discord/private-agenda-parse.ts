import type { PrivateAgendaRecurrence } from "../lib/db.js";
import {
  addLocalCalendarDays,
  localDateTimeAt,
  parseDurationMs,
  resolveLocalDateTime,
  weekdayForLocalDate,
} from "./private-agenda-time.js";

export function parseReminderAndTitle(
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

export function resolveAppointment(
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

export function parseEventOptions(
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

export function nextRecurringStart(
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
