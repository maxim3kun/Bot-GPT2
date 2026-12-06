import type { Message } from "discord.js";
import type OpenAI from "openai";
import { logger } from "../lib/logger.js";
import { commandSafety, selectAiCommand } from "./ai-command-intent.js";
import {
  handleAiCommandRequest,
  knownRadioStations,
  type CommandOptions,
} from "./ai-command-dispatch.js";
import {
  handleExplicitConversationReminder,
  parseConversationAgendaEvent,
  parseConversationReminder,
} from "./ai-conversation-reminders.js";
import { getPrivateAgendaTimezone } from "./private-agenda.js";
import type { UserLang } from "./user-lang-store.js";
import type { AiCommandAction } from "./ai-command-tools.js";
import { measureAiRequestStage } from "./ai-request-tracing.js";

type PlannedStep =
  | { kind: "command"; text: string; action: AiCommandAction; domain: string; readOnly: boolean }
  | { kind: "reminder" | "agenda"; text: string; domain: "agenda"; readOnly: false };

type SegmentResult =
  | { kind: "ready"; step: PlannedStep }
  | { kind: "clarify"; handler: "command" | "agenda"; text: string }
  | { kind: "unknown"; text: string };

export type AiActionPlanParse =
  | { kind: "none" }
  | { kind: "ready"; steps: PlannedStep[] }
  | { kind: "clarify"; handler: "command" | "agenda"; text: string }
  | { kind: "unknown"; text: string }
  | { kind: "dependent"; text: string };

const attemptedPlans = new Map<string, { expiresAt: number; promise: Promise<boolean> }>();
const actionStarter = /^(?:(?:rappelle(?:-|\s)?moi|remind\s+me|rappels?|reminders?|n'oublie(?:\s+pas)?)\b|(?:mets?|mette|ajoute|programme|crée|cree)\b|(?:lance|démarre|demarre|joue|cherche|recherche|ouvre|affiche|montre|arrête|arrete|stop|pause|reprends|passe|horaires?|bus|m[eé]tro|tram|train|itin[eé]raire|trajet|agenda)\b)/i;
const actionSeparator = /\s+\b(?:et\s+puis|puis|ensuite|and\s+then|et|and|then)\b\s+|[,;]\s*|[.!?]\s+|\n+/gi;

export function splitNaturalActionSegments(text: string): string[] {
  const segments: string[] = [];
  let cursor = 0;
  for (const match of text.matchAll(actionSeparator)) {
    const index = match.index ?? 0;
    const end = index + match[0].length;
    if (end >= text.length || !actionStarter.test(text.slice(end))) continue;
    const previous = text.slice(cursor, index).trim();
    if (!previous) continue;
    segments.push(previous);
    cursor = end;
  }
  const last = text.slice(cursor).trim();
  if (last) segments.push(last);
  return segments;
}

function commandDomain(action: AiCommandAction): { domain: string; readOnly: boolean } {
  if (["play_radio", "play_youtube", "search_youtube", "music_pause", "music_resume", "music_skip", "music_stop"].includes(action.name)) {
    return { domain: "audio", readOnly: action.name === "search_youtube" };
  }
  if (action.name === "music_queue" || action.name === "music_current") return { domain: "audio", readOnly: true };
  if (action.name.startsWith("start_")) return { domain: "games", readOnly: false };
  if (action.name === "search_transport" || action.name === "plan_journey") return { domain: "transport", readOnly: true };
  if (action.name === "get_weather") return { domain: "weather", readOnly: true };
  if (action.name === "civic_lookup") return { domain: "civic", readOnly: true };
  if (action.name === "show_private_agenda") return { domain: "agenda", readOnly: true };
  if (action.name === "module_diagnostic") return { domain: "admin", readOnly: true };
  return { domain: action.name, readOnly: true };
}

function classifySegment(text: string, nowMs: number, timezone: string): SegmentResult {
  const agendaEvent = parseConversationAgendaEvent(text, nowMs, timezone);
  if (agendaEvent.kind === "ready") return { kind: "ready", step: { kind: "agenda", text, domain: "agenda", readOnly: false } };
  if (agendaEvent.kind === "clarify") return { kind: "clarify", handler: "agenda", text };

  const reminder = parseConversationReminder(text, nowMs, timezone, "explicit");
  if (reminder.kind === "ready") return { kind: "ready", step: { kind: "reminder", text, domain: "agenda", readOnly: false } };
  if (reminder.kind === "clarify") return { kind: "clarify", handler: "agenda", text };

  const command = selectAiCommand(text, knownRadioStations());
  if (command.kind === "action") {
    return { kind: "ready", step: { kind: "command", text, action: command.action, ...commandDomain(command.action) } };
  }
  if (command.kind === "clarify") return { kind: "clarify", handler: "command", text };
  return { kind: "unknown", text };
}

export async function parseNaturalActionPlan(text: string, userId: string, nowMs = Date.now()): Promise<AiActionPlanParse> {
  if (commandSafety(text) === "quoted") return { kind: "none" };
  const segments = splitNaturalActionSegments(text);
  if (segments.length < 2) return { kind: "none" };

  const timezone = segments.some(segment => /\b(?:rappel|rappelle|reminder|remind|agenda|n'oublie)\b/i.test(segment))
    ? await getPrivateAgendaTimezoneFromContext(userId)
    : "Europe/Paris";
  const results = segments.map(segment => classifySegment(segment, nowMs, timezone));
  const clarification = results.find((result): result is Extract<SegmentResult, { kind: "clarify" }> => result.kind === "clarify");
  if (clarification) return clarification;
  const unknown = results.find((result): result is Extract<SegmentResult, { kind: "unknown" }> => result.kind === "unknown");
  if (unknown) return unknown;

  const steps = results.map(result => (result as Extract<SegmentResult, { kind: "ready" }>).step);
  if (steps.length > 4) return { kind: "dependent", text: "too_many" };

  const domainSteps = new Map<string, PlannedStep[]>();
  for (const step of steps) {
    const grouped = domainSteps.get(step.domain) ?? [];
    grouped.push(step);
    domainSteps.set(step.domain, grouped);
  }
  for (const grouped of domainSteps.values()) {
    if (grouped.length > 1 && grouped.some(step => !step.readOnly)) {
      return { kind: "dependent", text: grouped[0]!.domain };
    }
  }
  if (steps.some(step => step.kind === "command" && step.action.name === "get_weather" && step.action.atDestination)
    && steps.some(step => step.kind === "command" && step.action.name === "plan_journey")) {
    return { kind: "dependent", text: "journey_weather" };
  }

  return { kind: "ready", steps };
}

async function getPrivateAgendaTimezoneFromContext(userId: string): Promise<string> {
  return getPrivateAgendaTimezone(userId);
}

type StepMessage = { message: Message; outputCount: () => number };

function labelStepMessage(message: Message, index: number, total: number): StepMessage {
  let outputCount = 0;
  const prefix = `**Étape ${index}/${total} :** `;
  const addPrefix = (payload: unknown): unknown => {
    outputCount += 1;
    if (typeof payload === "string") return `${prefix}${payload}`;
    if (payload && typeof payload === "object") {
      const data = payload as Record<string, unknown>;
      return { ...data, content: `${prefix}${typeof data.content === "string" ? data.content : ""}` };
    }
    return { content: prefix };
  };
  const author = new Proxy(message.author, {
    get(target, property) {
      if (property === "send") return async (payload: unknown) => {
        const sent = await target.send(addPrefix(payload) as never);
        return new Proxy(sent, {
          get(sentMessage, sentProperty) {
            if (sentProperty === "edit") {
              return (editPayload: unknown) => sentMessage.edit(addPrefix(editPayload) as never);
            }
            return Reflect.get(sentMessage, sentProperty, sentMessage);
          },
        });
      };
      return Reflect.get(target, property, target);
    },
  });
  const labeled = new Proxy(message, {
    get(target, property) {
      if (property === "id") return `${target.id}:action-plan:${index}`;
      if (property === "reply") return (payload: unknown) => target.reply(addPrefix(payload) as never);
      if (property === "author") return author;
      return Reflect.get(target, property, target);
    },
  });
  return { message: labeled, outputCount: () => outputCount };
}

function clarificationText(language: UserLang, result: Extract<AiActionPlanParse, { kind: "dependent" }>): string {
  if (result.text === "too_many") {
    return language === "fr"
      ? "Je peux traiter jusqu’à quatre actions indépendantes à la fois. Aucune action n’a été lancée."
      : "I can handle up to four independent actions at once. No action was started.";
  }
  if (result.text === "journey_weather") {
    return language === "fr"
      ? "La météo à destination dépend du trajet. Demande d’abord l’itinéraire, puis la météo; aucune action n’a été lancée."
      : "Weather at the destination depends on the route. Ask for the route first, then the weather; no action was started.";
  }
  return language === "fr"
    ? "Ces actions touchent la même fonction et peuvent dépendre l’une de l’autre. Envoie-les séparément; aucune action n’a été lancée."
    : "These actions affect the same feature and may depend on each other. Send them separately; no action was started.";
}

export function handleAiActionPlanRequest(
  message: Message,
  text: string,
  openai: OpenAI | null,
  language: UserLang,
  options: CommandOptions = {},
): Promise<boolean> {
  return measureAiRequestStage("action", () => {
    const hasMultipleSteps = splitNaturalActionSegments(text).length > 1 || commandSafety(text) === "multiple";
    if (!hasMultipleSteps) return runAiActionPlanRequest(message, text, openai, language, options);
    const now = Date.now();
    for (const [identity, entry] of attemptedPlans) if (entry.expiresAt <= now) attemptedPlans.delete(identity);
    const identity = `${message.guildId ?? "dm"}:${message.channelId}:${message.author.id}:${message.id}`;
    const previous = attemptedPlans.get(identity);
    if (previous) return previous.promise;
    if (attemptedPlans.size >= 1000) {
      const oldest = attemptedPlans.keys().next().value;
      if (oldest) attemptedPlans.delete(oldest);
    }
    const promise = runAiActionPlanRequest(message, text, openai, language, options);
    attemptedPlans.set(identity, { expiresAt: now + 5 * 60_000, promise });
    return promise;
  });
}

async function runAiActionPlanRequest(
  message: Message,
  text: string,
  openai: OpenAI | null,
  language: UserLang,
  options: CommandOptions,
): Promise<boolean> {
  let plan: AiActionPlanParse;
  try {
    plan = await parseNaturalActionPlan(text, message.author.id);
  } catch (error) {
    logger.error({ error }, "Could not resolve timezone for a composed reminder request");
    await message.reply({
      content: language === "fr"
        ? "Je n’ai pas pu valider toutes les étapes ou vérifier ton fuseau horaire. Aucune action n’a été exécutée; réessaie dans un instant."
        : "I couldn't validate every step or verify your timezone. No action was executed; try again shortly.",
      allowedMentions: { parse: [] },
    }).catch(() => null);
    return true;
  }
  if (plan.kind === "none") {
    if (commandSafety(text) !== "multiple") return false;
    await message.reply({
      content: language === "fr"
        ? "Aucune action exécutée. Sépare clairement les actions ou donne une seule commande à la fois."
        : "No action was executed. Separate the actions clearly or give one command at a time.",
      allowedMentions: { parse: [] },
    });
    return true;
  }
  if (plan.kind === "unknown") {
    await message.reply({
      content: language === "fr"
        ? `Aucune action exécutée. Je n’ai pas reconnu cette partie : « ${plan.text.slice(0, 120)} ». Reformule toutes les actions.`
        : `No action was executed. I didn't recognize this part: “${plan.text.slice(0, 120)}”. Rephrase all actions.`,
      allowedMentions: { parse: [] },
    });
    return true;
  }
  if (plan.kind === "dependent") {
    await message.reply({ content: clarificationText(language, plan), allowedMentions: { parse: [] } });
    return true;
  }
  if (plan.kind === "clarify") {
    if (plan.handler === "agenda") {
      await handleExplicitConversationReminder(message, plan.text, language);
    } else {
      await handleAiCommandRequest(message, plan.text, openai, language, options);
    }
    await message.reply({
      content: language === "fr"
        ? "Aucune autre étape n’a été lancée. Après ta précision, renvoie la demande complète pour exécuter le reste."
        : "No other steps were started. After clarifying, resend the full request to run the remaining steps.",
      allowedMentions: { parse: [] },
    }).catch(() => null);
    return true;
  }

  for (let index = 0; index < plan.steps.length; index += 1) {
    const step = plan.steps[index]!;
    const labeled = labelStepMessage(message, index + 1, plan.steps.length);
    try {
      const handled = step.kind === "command"
        ? await handleAiCommandRequest(labeled.message, step.text, openai, language, options)
        : await handleExplicitConversationReminder(labeled.message, step.text, language);
      if (!handled && labeled.outputCount() === 0) {
        await labeled.message.reply({
          content: language === "fr" ? "Aucune action exécutée pour cette étape." : "No action was executed for this step.",
          allowedMentions: { parse: [] },
        });
      } else if (labeled.outputCount() === 0) {
        await labeled.message.reply({
          content: language === "fr"
            ? "Je n’ai pas reçu de résultat de cette étape. Vérifie avant de la relancer."
            : "I didn't receive a result for this step. Check before retrying it.",
          allowedMentions: { parse: [] },
        });
      }
    } catch (error) {
      logger.error({ error, step: index + 1 }, "AI action plan step failed");
      await labeled.message.reply({
        content: language === "fr"
          ? "Je ne peux pas confirmer le résultat de cette étape. Vérifie avant de la relancer."
          : "I can't confirm the result of this step. Check before retrying it.",
        allowedMentions: { parse: [] },
      }).catch(() => null);
    }
  }
  await message.reply({
    content: language === "fr"
      ? `🧾 Les résultats des ${plan.steps.length} étapes sont numérotés ci-dessus.`
      : `🧾 The results of all ${plan.steps.length} steps are numbered above.`,
    allowedMentions: { parse: [] },
  }).catch(() => null);
  return true;
}
