import type OpenAI from "openai";
import type { Message } from "discord.js";
import { incrementGroqCalls } from "../lib/bot-stats.js";
import { logger } from "../lib/logger.js";
import { commandSafety, selectAiCommand } from "./ai-command-intent.js";
import { authorizeTransport } from "./transport-dialogue.js";
import { travelTurn } from "./transport-intent.js";
import type { UserLang } from "./user-lang-store.js";

export type TransportTriageIntent = "conversation" | "information" | "timetable" | "journey" | "uncertain";
export interface TransportTriageResult {
  intent: TransportTriageIntent;
  confidence: "high" | "low";
}

const normalize = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .toLowerCase().replace(/\s+/g, " ").trim();

/** Only broad, explicit requests reach the model; single mentions stay local. */
export function isTransportTriageCandidate(text: string): boolean {
  const n = normalize(text);
  if (commandSafety(text)) return false;
  const transport = /\b(?:transport(?:s)?|public transit|public transport|bus|metro|m[eé]tro|train|tram|rer)\b/.test(n);
  const asks = /\b(?:peux[- ]tu|pourrais[- ]tu|can you|could you|aide[- ]moi|help me|comment|how|what|which|parle[- ]moi|tell me|explique[- ]moi|i need|j['’]ai besoin)\b/.test(n);
  if (!transport || !asks) return false;
  const localAction = selectAiCommand(text, {});
  const travel = travelTurn(text);
  return localAction.kind === "none" && !travel.request && !travel.stationQuestion;
}

function parseResult(content: string | null | undefined): TransportTriageResult {
  try {
    const start = content?.indexOf("{") ?? -1, end = content?.lastIndexOf("}") ?? -1;
    if (start < 0 || end < start) throw new Error("missing JSON");
    const parsed = JSON.parse(content!.slice(start, end + 1)) as Record<string, unknown>;
    const allowed = new Set<TransportTriageIntent>(["conversation", "information", "timetable", "journey", "uncertain"]);
    if (typeof parsed.intent !== "string" || !allowed.has(parsed.intent as TransportTriageIntent) ||
      parsed.confidence !== "high" && parsed.confidence !== "low") throw new Error("invalid triage result");
    return { intent: parsed.intent as TransportTriageIntent, confidence: parsed.confidence };
  } catch {
    return { intent: "uncertain", confidence: "low" };
  }
}

export async function triageTransportIntent(openai: OpenAI, text: string): Promise<TransportTriageResult> {
  try {
    const response = await openai.chat.completions.create({
      model: "openai/gpt-oss-20b",
      max_completion_tokens: 70,
      temperature: 0,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: "Classify the user's explicit but underspecified public-transport request. Return JSON only: " +
            "{\"intent\":\"conversation|information|timetable|journey|uncertain\",\"confidence\":\"high|low\"}. " +
            "conversation means no transport task is actually being requested; information means a general explanation; " +
            "timetable means departure/arrival times; journey means directions between places. " +
            "Use low confidence and uncertain if the request does not clearly fit. Never invent places or parameters. " +
            "This is classification only: do not answer, call tools, or execute anything.",
        },
        { role: "user", content: text.slice(0, 500) },
      ],
    });
    incrementGroqCalls();
    return parseResult(response.choices[0]?.message?.content);
  } catch (error) {
    logger.warn({ err: error }, "AI intent triage failed");
    return { intent: "uncertain", confidence: "low" };
  }
}

/** Sends a targeted clarification only when local intent rules are insufficient. */
export async function clarifyAmbiguousTransportRequest(
  message: Message, text: string, openai: OpenAI | null, language: UserLang,
  authorize: (message: Message, language: string) => Promise<boolean> = authorizeTransport,
): Promise<boolean> {
  if (!isTransportTriageCandidate(text)) return false;
  // The classifier receives user text, so it follows the same AI feature,
  // permission and consent checks as the route handler.
  if (!await authorize(message, language)) return true;
  const result = openai ? await triageTransportIntent(openai, text) : { intent: "uncertain" as const, confidence: "low" as const };
  if (result.confidence === "high" && (result.intent === "information" || result.intent === "conversation")) return false;
  const fr = language === "fr";
  const content = result.confidence === "high" && result.intent === "journey"
    ? fr ? "Tu veux calculer un itinéraire. D’où pars-tu et où veux-tu aller ?"
      : "You want a route. Where are you leaving from, and where are you going?"
    : result.confidence === "high" && result.intent === "timetable"
      ? fr ? "Tu veux des horaires. Pour quel moyen de transport et dans quelle ville ?"
        : "You want timetable information. Which type of transport and which city?"
      : fr ? "Tu veux parler des transports, chercher des horaires ou calculer un itinéraire ?"
        : "Do you want general transport information, timetable information, or a route?";
  await message.reply({ content, allowedMentions: { parse: [] } });
  return true;
}
