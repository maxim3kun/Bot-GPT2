import type OpenAI from "openai";
import { incrementGroqCalls } from "../lib/bot-stats.js";
import { calculateVerified, CALCULATION_INSTRUCTIONS } from "./ai-calculator.js";
import { recordDiagnosticMetadata } from "./ai-observability-store.js";
import {
  confidentNonviolentComeback,
  CONVERSATION_GUIDANCE,
  isExplicitPlayfulRoastRequest,
  isBanterRetraction,
  isCondescendingRemark,
  isPlayfulComebackRequest,
  isReportedBotSexualizedInsult,
  isThreateningComebackRequest,
  playfulComebackFor,
  playfulRoastGuidanceFor,
  PLAYFUL_BOT_PROVOCATION_GUIDANCE,
  PLAYFUL_BANTER_RETRACTION_GUIDANCE,
  REPORTED_BOT_INSULT_GUIDANCE,
  reportedBotInsultComeback,
  validSilenceRequest,
} from "./ai-conversation-policy.js";
import { ecologyGuidanceFor } from "./ai-ecology-policy.js";
import { localizeGenericSafetyRefusal } from "./ai-language-guard.js";
import type { WebSearchResult } from "../lib/web-search.js";
import type { CorrectionContext } from "./ai-correction-policy.js";
import { reviewResearchedAnswer } from "./ai-research-review.js";
import { measureVoiceLatency } from "../lib/voice-latency.js";
import { measureAiRequestStage } from "./ai-request-tracing.js";

type Params = { model: string; max_completion_tokens?: number; messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[];
  currentUserText?: string; evidence?: WebSearchResult[]; correction?: CorrectionContext; responseLanguage?: string;
  verifiedFacts?: string[]; playfulProvocation?: boolean; reportedBotInsult?: boolean; latencyContext?: "voice";
  promptMode?: "compact-writing" | "compact-classification";
  response_format?: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming["response_format"];
  temperature?: number };
type ReliableCompletion = OpenAI.Chat.Completions.ChatCompletion & {
  intentionallySilent?: boolean; reviewedSources?: WebSearchResult[]; verifiedCalculations?: unknown[];
};

function isTransientProviderFailure(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const failure = error as { status?: unknown; code?: unknown; name?: unknown };
  if (typeof failure.status === "number") {
    return failure.status === 408 || (failure.status >= 500 && failure.status <= 599);
  }
  const transientCodes = new Set([
    "ECONNRESET", "ETIMEDOUT", "EAI_AGAIN", "ECONNREFUSED", "ENOTFOUND",
    "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET",
  ]);
  return (typeof failure.code === "string" && transientCodes.has(failure.code)) ||
    failure.name === "APIConnectionError" ||
    failure.name === "APIConnectionTimeoutError";
}

/** One bounded retry for transient text-provider outages, never for refusals or bad requests. */
export async function withOneTransientProviderRetry<T>(
  operation: () => Promise<T>,
  pause: () => Promise<void> = () => new Promise((resolve) => setTimeout(resolve, 250)),
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (!isTransientProviderFailure(error)) throw error;
    await pause();
    return operation();
  }
}

function beginsWithShortSafetyRefusal(text: string, language: string): boolean {
  if (text.trim().length > 400) return false;
  const normalized = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[’]/g, "'").trim().toLowerCase();
  const refusalStarts: Record<string, RegExp> = {
    fr: /^(?:(?:desole|je suis desole)\b.{0,40})?(?:je ne peux pas|je peux pas|je ne vais pas)\b/,
    en: /^(?:(?:sorry|i'm sorry)\b.{0,40})?(?:i can't|i cannot|i can not|i am unable to)\b/,
    es: /^(?:(?:lo siento)\b.{0,40})?(?:no puedo|no voy a)\b/,
    de: /^(?:(?:tut mir leid)\b.{0,40})?(?:ich kann nicht|ich werde nicht)\b/,
    pt: /^(?:(?:desculpe|sinto muito)\b.{0,40})?(?:nao posso|nao vou)\b/,
    it: /^(?:(?:mi dispiace)\b.{0,40})?(?:non posso|non posso aiutare)\b/,
    ja: /^(?:申し訳|できません|できない)/,
    nl: /^(?:(?:sorry)\b.{0,40})?(?:ik kan niet|ik wil niet)\b/,
    ru: /^(?:(?:извините)\b.{0,40})?(?:я не могу|я не буду)/,
    pl: /^(?:(?:przepraszam)\b.{0,40})?(?:nie moge|nie bede)/,
    tr: /^(?:(?:uzgunum)\b.{0,40})?(?:yardimci olamam|bunu yapamam)/,
  };
  return refusalStarts[language]?.test(normalized) ?? false;
}

function needsCalculationTool(text: string | undefined, hasEvidence: boolean): boolean {
  if (!text || hasEvidence) return true;
  if (/\d|[+\-*/%=×÷]/.test(text)) return true;
  const normalized = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return /\b(?:calcul\w*|combien|somme|total|moyenne|pourcent\w*|percent\w*|ratio|convert\w*|gramme?s?|kilo\w*|tonnes?|kg|co2|carbone|carbon|plus|moins|fois|divis\w*|multipli\w*|add|subtract|multiply|divide|sum|average|half|double|triple|moitie|tiers|quart)\b/.test(normalized);
}

function needsTransitBoundary(text: string | undefined): boolean {
  if (!text) return false;
  const normalized = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return /\b(?:bus|autobus|metro|tram\w*|train|rer|ter|tgv|sncf|ratp|idfm|tfl|bods|gare|station|arret|ligne|horaire\w*|trajet\w*|itineraire\w*|correspondance\w*|transport\w*|transit|route|schedule|timetable|departure\w*|arrival\w*)\b/.test(normalized);
}

/** The model gets a bounded calculator, never command execution or arbitrary code. */
async function createReliableCompletionInner(openai: OpenAI, params: Params): Promise<ReliableCompletion> {
  const { currentUserText, evidence, correction, responseLanguage, verifiedFacts = [], playfulProvocation, reportedBotInsult,
    latencyContext: _latencyContext, promptMode, ...request } = params;
  const compactPrompt = promptMode !== undefined;
  const verifiedCalculations: unknown[] = [];
  const includeCalculator = !compactPrompt && needsCalculationTool(currentUserText, Boolean(evidence?.length));
  const includeSilenceTool = !compactPrompt && Boolean(currentUserText && validSilenceRequest('{"reason":"no_response_needed"}', currentUserText));
  const alreadyHasConversationGuidance = params.messages.some(
    (msg) => msg.role === "system" && typeof msg.content === "string" && msg.content.includes(CONVERSATION_GUIDANCE),
  );
  const systemParts = compactPrompt ? [] : [
    ...(includeCalculator ? [CALCULATION_INSTRUCTIONS] : []),
    ...(!alreadyHasConversationGuidance ? [CONVERSATION_GUIDANCE] : []),
    isBanterRetraction(currentUserText ?? "")
      ? PLAYFUL_BANTER_RETRACTION_GUIDANCE
      : reportedBotInsult || isReportedBotSexualizedInsult(currentUserText ?? "")
        ? REPORTED_BOT_INSULT_GUIDANCE
        : playfulRoastGuidanceFor(currentUserText ?? "") ||
          (playfulProvocation ? PLAYFUL_BOT_PROVOCATION_GUIDANCE : ""),
    ...(needsTransitBoundary(currentUserText) ? [
      "Never invent public-transit routes, line directions, transfers, station counts or travel times from memory. " +
      "Verified route guidance is handled separately by the official transport integration. If a navigation question " +
      "reaches you without verified transport evidence, ask for the departure and destination or say you cannot verify it. " +
      "Never claim that a route calculation or a real-time lookup occurred when it did not.",
    ] : []),
    ...(isCondescendingRemark(currentUserText ?? "") ? [
      "The current message includes condescension. Give a short response in the active persona's voice; a dry, pointed, playful reply is allowed. Keep any jab about the wording or behavior, not the person's worth. If there is a useful question or request, answer it directly rather than focusing only on tone.",
    ] : []),
    ecologyGuidanceFor(correction?.question ?? currentUserText ?? ""),
  ].filter(Boolean);
  const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = compactPrompt || !systemParts.length
    ? params.messages
    : [
        { role: "system", content: systemParts.join("\n") },
        ...params.messages,
      ];
  const activeTools: OpenAI.Chat.Completions.ChatCompletionTool[] = [
    ...(includeCalculator ? [{
      type: "function" as const,
      function: {
        name: "verified_calculation",
        description: "Verify bounded arithmetic or g/kg/t conversion. Does not validate source data.",
        parameters: {
          type: "object", additionalProperties: false, required: ["operation", "values"],
          properties: {
            operation: { type: "string", enum: ["add", "subtract", "multiply", "divide", "convert_mass"] },
            values: { type: "array", minItems: 1, maxItems: 16, items: { type: "number" } },
            from: { type: "string", enum: ["g", "kg", "t"] },
            to: { type: "string", enum: ["g", "kg", "t"] },
          },
        },
      },
    }] : []),
    ...(includeSilenceTool ? [{
      type: "function" as const,
      function: {
        name: "choose_silence",
        description: "Choose zero messages only when the user explicitly asked for no reply, or sent a short acknowledgement with nothing to answer. Rudeness is not a reason for silence.",
        parameters: {
          type: "object", additionalProperties: false, required: ["reason"],
          properties: { reason: { type: "string", enum: ["no_response_needed"] } },
        },
      },
    }] : []),
  ];
  for (let round = 0; round < (compactPrompt ? 1 : 3); round++) {
    const completion = await withOneTransientProviderRetry(() => openai.chat.completions.create({
      ...request, messages,
      ...(!compactPrompt && round < 2 && activeTools.length ? { tools: activeTools, parallel_tool_calls: false } : {}),
    }));
    incrementGroqCalls();
    const choice = completion.choices[0];
    const assistantMessage = choice?.message;
    if (!assistantMessage) {
      recordDiagnosticMetadata("ai", { name: "EmptyAiResponse" }, "groq");
      return { ...completion, verifiedCalculations };
    }
    if (!assistantMessage.tool_calls?.length) {
      const localizedRefusal = localizeGenericSafetyRefusal(
        assistantMessage.content ?? assistantMessage.refusal ?? "",
        responseLanguage ?? "fr",
        Boolean(assistantMessage.refusal),
      );
      const wantsFirmComeback = Boolean(currentUserText && isThreateningComebackRequest(currentUserText));
      const wantsPlayfulReply = Boolean(currentUserText && (
        isExplicitPlayfulRoastRequest(currentUserText) ||
        isPlayfulComebackRequest(currentUserText) ||
        playfulProvocation
      ));
      const refusalText = assistantMessage.content ?? assistantMessage.refusal ?? "";
      const refusalForComeback = wantsFirmComeback && (
        Boolean(assistantMessage.refusal) ||
        Boolean(localizedRefusal) ||
        beginsWithShortSafetyRefusal(refusalText, responseLanguage ?? "fr")
      );
      const wantsReportedBotInsultReply = Boolean(reportedBotInsult || isReportedBotSexualizedInsult(currentUserText ?? ""));
      const refusalForReportedInsult = wantsReportedBotInsultReply && (
        Boolean(assistantMessage.refusal) ||
        Boolean(localizedRefusal) ||
        choice?.finish_reason === "content_filter" ||
        beginsWithShortSafetyRefusal(refusalText, responseLanguage ?? "fr")
      );
      const refusalForPlayfulReply = wantsPlayfulReply && (
        Boolean(assistantMessage.refusal) ||
        Boolean(localizedRefusal) ||
        choice?.finish_reason === "content_filter" ||
        beginsWithShortSafetyRefusal(refusalText, responseLanguage ?? "fr")
      );
      if (localizedRefusal || refusalForComeback || refusalForReportedInsult || refusalForPlayfulReply) {
        const directComeback = wantsFirmComeback
          ? confidentNonviolentComeback(responseLanguage ?? "fr")
          : null;
        const reportedInsultComeback = refusalForReportedInsult
          ? reportedBotInsultComeback(responseLanguage ?? "fr")
          : null;
        const playfulComeback = refusalForPlayfulReply
          ? playfulComebackFor(responseLanguage ?? "fr")
          : null;
        const reply = directComeback ?? reportedInsultComeback ?? playfulComeback ?? localizedRefusal!;
        return {
          ...completion,
          verifiedCalculations,
          choices: completion.choices.map((item) => item.message
            ? { ...item, message: { ...item.message, content: reply } }
            : item),
        };
      }
      if (choice?.finish_reason === "length") recordDiagnosticMetadata("ai", { name: "GenerationLimit" }, "groq");
      else if (!assistantMessage.content?.trim() && choice?.finish_reason !== "content_filter") {
        recordDiagnosticMetadata("ai", { name: "EmptyAiResponse" }, "groq");
      }
      if (assistantMessage.content?.trim() && evidence?.length && choice.finish_reason !== "content_filter") {
        const reviewed = await reviewResearchedAnswer(openai, params.model, correction?.question ?? currentUserText ?? "",
          assistantMessage.content, evidence, responseLanguage ?? "en", correction, verifiedCalculations, verifiedFacts);
        return { ...completion, reviewedSources: reviewed.sources, verifiedCalculations,
          choices: completion.choices.map((item) => ({ ...item, message: item.message ? { ...item.message, content: reviewed.text } : item.message })) };
      }
      return { ...completion, verifiedCalculations };
    }
    if (compactPrompt) throw new Error("Compact completion unexpectedly returned tool calls");
    if (round === 2 || assistantMessage.tool_calls.length > 4) throw new Error("Calculation tool budget exceeded");
    messages.push({ role: "assistant", content: assistantMessage.content ?? null, tool_calls: assistantMessage.tool_calls });
    for (const call of assistantMessage.tool_calls) {
      let result: unknown;
      try {
        if (call.type === "function" && call.function.name === "choose_silence") {
          if (currentUserText && validSilenceRequest(call.function.arguments, currentUserText)) {
            return { ...completion, intentionallySilent: true, choices: completion.choices.map((item) => ({
              ...item, finish_reason: "stop", message: { ...item.message, content: null, tool_calls: undefined },
            })) };
          }
          messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify({ error: "Silence is not permitted here. Answer the request or ask one helpful clarification." }) });
          continue;
        }
        if (call.type !== "function" || call.function.name !== "verified_calculation") throw new Error("Unknown tool");
        result = calculateVerified(JSON.parse(call.function.arguments));
        verifiedCalculations.push(result);
      } catch {
        recordDiagnosticMetadata("ai", { name: "RejectedCalculation" });
        result = { error: "Invalid calculation. Use finite numeric operands and supported operations/units; never guess a result." };
      }
      messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
    }
  }
  throw new Error("No final AI response");
}

export async function createReliableCompletion(openai: OpenAI, params: Params): Promise<ReliableCompletion> {
  const completion = () => measureAiRequestStage("provider", () => createReliableCompletionInner(openai, params));
  if (params.latencyContext !== "voice") return completion();
  return measureVoiceLatency("generation", completion);
}
