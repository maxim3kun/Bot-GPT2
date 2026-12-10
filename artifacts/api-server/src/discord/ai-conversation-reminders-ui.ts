import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} from "discord.js";
import { french } from "./ai-conversation-reminders-context.js";
import type {
  ConversationAgendaEventParse,
  ConversationAgendaManagementParse,
} from "./ai-conversation-reminders-parse.js";
import type { UserLang } from "./user-lang-store.js";

export function reminderManagementClarification(
  reason: "target" | "time" | "interval" | "invalid-time",
  language: UserLang,
): string {
  if (language === "fr") {
    if (reason === "invalid-time") return "Je n’arrive pas à interpréter cette heure. Donne-moi une date et une heure futures, par exemple « demain à 16h ».";
    if (reason === "interval") return "De combien de temps veux-tu reporter le rappel ? Par exemple : « de 10 minutes » ou « d’une heure ».";
    return reason === "time"
      ? "À quelle date et à quelle heure déplacer le rappel ? Par exemple : « décale le rappel du dentiste à demain 16h »."
      : "Je ne peux pas identifier le rappel. Précise son titre ou son ID, ou utilise `!agenda list`.";
  }
  if (reason === "invalid-time") return "I couldn't interpret that time. Give me a future date and time, such as “tomorrow at 4pm”.";
  if (reason === "interval") return "How long should I snooze the reminder? For example: “for 10 minutes” or “for an hour”.";
  return reason === "time"
    ? "What date and time should I move the reminder to? For example: “move my dentist reminder to tomorrow at 4pm”."
    : "I can't identify the reminder. Specify its title or ID, or use `!agenda list`.";
}

export function buildReminderCancelRow(
  eventId: string,
  language: UserLang,
): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`private_agenda_cancel:${eventId}`)
      .setLabel(language === "fr" ? "Annuler ce rappel" : "Cancel this reminder")
      .setStyle(ButtonStyle.Danger),
  );
}

export function buildAgendaCreationControlsRow(
  eventId: string,
  language: UserLang,
): ActionRowBuilder<ButtonBuilder> {
  const french = language === "fr";
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`private_agenda_undo:${eventId}`)
      .setLabel(french ? "Annuler l’ajout" : "Undo addition")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`private_agenda_cancel:${eventId}`)
      .setLabel(french ? "Désactiver le rappel" : "Disable reminder")
      .setStyle(ButtonStyle.Secondary),
  );
}

export function agendaManagementClarification(
  reason: Extract<ConversationAgendaManagementParse, { kind: "clarify" }>["reason"],
  action: "edit" | "delete",
  language: UserLang,
): string {
  if (language === "fr") {
    if (reason === "target") return "Je ne peux pas choisir entre ces événements. Réponds avec l’ID de celui que tu veux gérer.";
    if (reason === "date-time") return "À quelle date et à quelle heure veux-tu déplacer cet événement ?";
    if (reason === "date") return "À quelle date veux-tu déplacer cet événement ?";
    if (reason === "time") return "À quelle heure veux-tu déplacer cet événement ?";
    return "Je n’arrive pas à interpréter cette date ou cette heure. Donne une date et une heure futures.";
  }
  if (reason === "target") return "I can't choose between these events. Reply with the ID of the one you want to manage.";
  if (reason === "date-time") return "What date and time should I move this event to?";
  if (reason === "date") return "What date should I move this event to?";
  if (reason === "time") return "What time should I move this event to?";
  return "I couldn't interpret that date or time. Give me a future date and time.";
}

export function reminderClarification(language: UserLang, reason: "date-time" | "date" | "time" | "title" | "invalid-time"): string {
  if (french(language)) {
    if (reason === "title") return "Que dois-je te rappeler ? Ajoute le sujet du rappel.";
    if (reason === "invalid-time") return "Je n’arrive pas à interpréter cette date ou cette heure. Donne-moi une date et une heure précises, par exemple « demain à 15h ».";
    if (reason === "date") return "À quelle date veux-tu ce rappel ? Je ne vais pas supposer que tu parles d’aujourd’hui ou de demain.";
    if (reason === "time") return "À quelle heure veux-tu ce rappel ? Réponds par exemple « à 15h ».";
    return "Il me manque la date ou l’heure. Précise les deux, par exemple « rappelle-moi demain à 15h d’appeler le dentiste ».";
  }
  if (reason === "title") return "What should I remind you about? Add the reminder subject.";
  if (reason === "invalid-time") return "I couldn't interpret that date or time. Give me a clear date and time, such as “tomorrow at 3pm”.";
  if (reason === "date") return "What date should I use? I won't assume you mean today or tomorrow.";
  if (reason === "time") return "What time should I use? For example, reply “at 3pm”.";
  return "I need a date and time, for example “remind me tomorrow at 3pm to call the dentist”.";
}

function agendaDateLabel(date: string, language: UserLang): string {
  const [year, month, day] = date.split("-");
  return language === "fr" ? `${day}/${month}/${year}` : `${year}-${month}-${day}`;
}

export function agendaClarification(
  reason: NonNullable<Extract<ConversationAgendaEventParse, { kind: "clarify" }>["reason"]>,
  date: string | null,
  suggestedDate: string | undefined,
  knownTime: string | undefined,
  language: UserLang,
): string {
  const isFrench = french(language);
  if (reason === "past-date") {
    if (isFrench && date && suggestedDate) return `La date du ${agendaDateLabel(date, language)} est déjà passée. Tu voulais dire le ${agendaDateLabel(suggestedDate, language)} ? Réponds à ce message avec « oui, à 15h » ou indique la bonne date et l’heure.`;
    if (!isFrench && date && suggestedDate) return `${agendaDateLabel(date, language)} is in the past. Did you mean ${agendaDateLabel(suggestedDate, language)}? Reply to this message with “yes, at 3pm” or give me the correct date and time.`;
    return isFrench ? "Cette date est déjà passée. Quelle date future voulais-tu inscrire ?" : "That date has passed. Which future date should I add?";
  }
  if (reason === "missing-time" && date) {
    return isFrench
      ? `À quelle heure ajouter cet événement du ${agendaDateLabel(date, language)} ? Réponds à ce message, par exemple « à 15h ».`
      : `What time should I add this event on ${agendaDateLabel(date, language)}? Reply to this message, for example “at 3pm”.`;
  }
  if (reason === "missing-date") {
    if (knownTime) {
      return isFrench
        ? `Quelle date dois-je ajouter à ton agenda ? Je garde l’heure déjà indiquée : **${knownTime}**.`
        : `What date should I add to your agenda? I'll keep the time you gave: **${knownTime}**.`;
    }
    return isFrench
      ? "Quelle date et quelle heure dois-je ajouter à ton agenda ? Réponds par exemple « 12/02/2027 à 15h »."
      : "What date and time should I add to your agenda? Reply with something like “2027-02-12 at 3pm”.";
  }
  if (reason === "invalid-date") {
    return isFrench ? "Cette date ne semble pas valide. Quelle date voulais-tu inscrire ?" : "That date doesn't look valid. Which date should I add?";
  }
  if (reason === "title") {
    return isFrench ? "Quel événement veux-tu inscrire dans ton agenda ?" : "What event should I add to your agenda?";
  }
  return isFrench
    ? "Je n’arrive pas à interpréter cette date ou cette heure. Réponds avec une date et une heure futures, par exemple « 12/02/2027 à 15h »."
    : "I couldn't interpret that date or time. Reply with a future date and time, such as “2027-02-12 at 3pm”.";
}
