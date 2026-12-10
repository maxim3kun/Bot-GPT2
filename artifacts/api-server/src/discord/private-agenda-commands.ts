import type { Message } from "discord.js";
import { hashUserId, type PrivateAgendaEvent } from "../lib/db.js";
import { logger } from "../lib/logger.js";
import {
  defaultDependencies,
  freshId,
  language,
  readAgenda,
  withAgendaLock,
  type PrivateAgendaDependencies,
} from "./private-agenda-core.js";
import { requestPrivateAgendaDeletionConfirmation } from "./private-agenda-deletion.js";
import { addEvent, editPrivateAgendaEvent, mutateEvent } from "./private-agenda-events.js";
import { formatAgendaTime, isValidTimeZone, parseDurationMs } from "./private-agenda-time.js";
import { buildList, sendPrivateReply, usage } from "./private-agenda-ui.js";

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
