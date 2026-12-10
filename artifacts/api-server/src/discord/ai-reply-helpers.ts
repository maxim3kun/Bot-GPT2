import { isTopListQuery } from "../lib/ai-functions.js";
import { logger } from "../lib/logger";
import { isExplicitResearchChartRequest, isUnlicensedMarketDataRequest } from "../lib/research-chart-intent.js";
import { WebSearchResult, formatLatestNewsAnswer } from "../lib/web-search.js";
import { attachAnswerDetailsCollector, buildAnswerDetailsRow, generateAnswerDetails, shouldOfferAnswerDetails } from "./ai-answer-details.js";
import { ActiveChartContext, registerChart, rememberChartMessage } from "./ai-chart-context.js";
import { commandSafety } from "./ai-command-intent.js";
import { addToHistory, conversationKey } from "./ai-conversation-history.js";
import { prependReportedInsultPing, removeCasualEmDashes, stripBotMention } from "./ai-conversation-policy.js";
import { isFactualCorrection } from "./ai-correction-policy.js";
import { trackAiReplies } from "./ai-feedback.js";
import { getAiPromptContext } from "./ai-memory.js";
import { buildOwnerAiPreferenceGuidance, canUseOwnerKnowledgeForQuestion, deliverOwnerKnowledgeAnswer, findMatchingOwnerKnowledgeEntry, loadOwnerKnowledgeData } from "./ai-owner-knowledge.js";
import { createReliableCompletion } from "./ai-reliable-completion.js";
import { sendReplySequence } from "./ai-reply-sequence.js";
import { measureAiRequestStage } from "./ai-request-tracing.js";
import { createResearchChartMeasureRows, createSearchSourceButton, sourcesForDisplay } from "./ai-research-sources.js";
import { AiRoute, classifyAiMessage, isAmbiguousWritingResearchRequest, isExplicitlyUncertainAnswer, isLatestNewsRequest, isWeatherRequest } from "./ai-router.js";
import { currentUserTurn } from "./ai-speaker-context.js";
import { classifyAmbiguousTextIntent } from "./ai-text-intent-classifier.js";
import { travelResearchFooter, travelResearchKind } from "./ai-travel-research.js";
import { buildWritingHelpMessages } from "./ai-writing-help.js";
import { getVirtualTipPromptContext } from "./casino-tip-memory.js";
import { GroqPoolUnavailableError, groqCooldownMs } from "./groq-text-provider-pool.js";
import { moduleFallbackMessage } from "./module-fallback.js";
import { reportModuleFailure } from "./module-technician.js";
import { DISCORD_OWNER_ID } from "./owner.js";
import { cancelResearchChartInputPrompt, chartInputFallbackCopy, createResearchChartInputPrompt } from "./research-chart-input.js";
import { buildVerifiedResearchChart, researchChartAnswer, researchChartNotice } from "./research-charts.js";
import { UserLang } from "./user-lang-store.js";
import { AttachmentBuilder, ChannelType, Message } from "discord.js";
import { randomUUID } from "node:crypto";
import OpenAI from "openai";

// ── AI reply helpers ─────────────────────────────────────────────────────────
// Memory context, owner-knowledge answers, AI answer delivery (sources and
// details buttons), deterministic charts, compact writing help, ambiguous
// route resolution, failure reporting and latest-news replies. Extracted from
// bot.ts without behaviour changes.

export async function buildMemberMemoryContext(message: Message, currentText: string): Promise<string> {
  const [personalMemory, tipMemory] = await Promise.all([
    getAiPromptContext(message.guildId, message.author.id),
    getVirtualTipPromptContext(message.author.id, currentText),
  ]);
  return [personalMemory, tipMemory].filter(Boolean).join("\n");
}

export async function tryOwnerKnowledgeResponse(
  message: Message,
  prompt: string,
  route: ReturnType<typeof classifyAiMessage>,
  isMixed: boolean,
  language: UserLang,
  botId?: string,
): Promise<{ handled: boolean; preferenceGuidance: string }> {
  const stored = await loadOwnerKnowledgeData(DISCORD_OWNER_ID);
  if (!stored.available) return { handled: false, preferenceGuidance: "" };
  const preferenceGuidance = buildOwnerAiPreferenceGuidance(stored.data.aiPreferences);
  const eligible = canUseOwnerKnowledgeForQuestion({
    routeIntent: route.intent,
    needsResearch: route.needsResearch,
    isMixed,
    isTopList: isTopListQuery(prompt),
    isWeather: isWeatherRequest(prompt),
  }) && !commandSafety(prompt) && !isFactualCorrection(prompt);
  if (!eligible) return { handled: false, preferenceGuidance };

  const entry = findMatchingOwnerKnowledgeEntry(stripBotMention(prompt, botId), stored.data.entries);
  if (!entry) return { handled: false, preferenceGuidance };
  await deliverOwnerKnowledgeAnswer(message, entry, language);
  return { handled: true, preferenceGuidance };
}

// Search results are kept briefly so the public AI answer stays compact. The
// user can open them privately with the 🔎 button instead of filling the
// channel with links on every researched answer.
export async function replyWithAiAnswer(
  message: Message,
  answer: string,
  webResults: WebSearchResult[],
  travelQuery?: string,
  language: UserLang = "en",
  detailsContext?: {
    openai: OpenAI;
    messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[];
    prompt: string;
    evidence: WebSearchResult[];
    verifiedCalculations: unknown[];
    verifiedFacts: string[];
    verifiedTextEvidence?: boolean;
  },
  explicitMentionUserId?: string,
  chartContextToCarry?: ActiveChartContext,
): Promise<void> {
  const chartPrompt = detailsContext?.prompt ?? travelQuery ?? "";
  let chartAttachment: AttachmentBuilder | undefined;
  let chartDataContext: import("./research-charts.js").ResearchChartDataContext | undefined;
  let chartInputPrompt: ReturnType<typeof createResearchChartInputPrompt> | null = null;
  let chartInputSentToDm = false;
  let chartStatus: "market-data-unlicensed" | "no-verified-table" | "render-failed" | "needs-measure" | "ready" | "not-requested" = "not-requested";
  let chartMeasureRows: ReturnType<typeof createResearchChartMeasureRows> = [];
  if (chartPrompt) {
    try {
      const chartSources = detailsContext?.evidence ?? webResults;
      const chart = await buildVerifiedResearchChart(chartPrompt, chartSources, language, new Date(), message.author.id);
      chartStatus = chart.status;
      if (chart.status === "ready") {
        chartDataContext = chart.dataContext;
        chartAttachment = new AttachmentBuilder(chart.buffer, {
          name: chart.fileName,
          description: chart.altText,
        });
      } else if (chart.status === "needs-measure") {
        chartMeasureRows = createResearchChartMeasureRows(chart.selectionId, chart.measures, language);
      }
    } catch (error) {
      chartStatus = "render-failed";
      logger.warn({ err: error, messageId: message.id }, "Verified research chart could not be rendered");
    }
  }
  if (chartStatus === "no-verified-table" && isExplicitResearchChartRequest(chartPrompt)) {
    const inputPrompt = createResearchChartInputPrompt(message.author.id, chartPrompt, language);
    if (message.channel.type === ChannelType.DM) {
      chartInputPrompt = inputPrompt;
    } else {
      try {
        await message.author.send({
          content: `${researchChartNotice(language, "no-verified-table")}\n\n${inputPrompt.content}`,
          components: inputPrompt.components,
          allowedMentions: { parse: [] },
        });
        chartInputSentToDm = true;
      } catch (error) {
        cancelResearchChartInputPrompt(inputPrompt.id);
        logger.info({ err: error, userId: message.author.id }, "Chart data form could not be sent by DM");
      }
    }
  }
  let answerForDisplay = researchChartAnswer(
    answer,
    chartStatus,
    language,
    isExplicitlyUncertainAnswer(answer),
    detailsContext?.verifiedTextEvidence ?? false,
  );
  if (chartInputPrompt) answerForDisplay = `${answerForDisplay}\n\n${chartInputPrompt.content}`;
  else if (chartStatus === "no-verified-table" && isExplicitResearchChartRequest(chartPrompt)) {
    answerForDisplay = `${answerForDisplay}\n\n${chartInputFallbackCopy(language, chartInputSentToDm)}`;
  }
  const kind = travelQuery ? travelResearchKind(travelQuery) : null;
  const checkedOn = kind && webResults.length
    ? new Intl.DateTimeFormat(language === "fr" ? "fr-FR" : "en-GB", {
      timeZone: "Europe/Paris", dateStyle: "long",
    }).format(new Date())
    : "";
  const casualAnswer = webResults.length ? answerForDisplay : removeCasualEmDashes(answerForDisplay);
  const displayAnswer = explicitMentionUserId
    ? prependReportedInsultPing(casualAnswer, explicitMentionUserId, language)
    : casualAnswer;
  const sourcedAnswer = kind && webResults.length
    ? `${displayAnswer.trim()}${travelResearchFooter(kind, checkedOn, language)}`
    : displayAnswer;
  const chunks = sourcedAnswer.match(/[\s\S]{1,2000}/g) ?? [sourcedAnswer];
  const sourceResults = chartStatus === "market-data-unlicensed"
    ? []
    : sourcesForDisplay(webResults, detailsContext?.evidence ?? []);
  const sourcesButton = createSearchSourceButton(sourceResults, message.author.id, language);
  const detailsCustomId = chartStatus !== "market-data-unlicensed" && detailsContext && shouldOfferAnswerDetails(detailsContext.prompt, answerForDisplay, detailsContext.evidence.some(result => !!result.content?.trim()))
    ? `ai_details:${randomUUID()}`
    : null;
  const detailsRow = detailsCustomId ? buildAnswerDetailsRow(detailsCustomId, language, sourcesButton) : null;
  const firstAllowedMentions = explicitMentionUserId
    ? { users: [explicitMentionUserId], parse: [] as const }
    : { parse: [] as const };
  const replyRows = [
    ...chartMeasureRows,
    ...(chartInputPrompt?.components ?? []),
    ...(detailsRow ? [detailsRow] : sourcesButton ? [sourcesButton] : []),
  ].slice(0, 5);
  const firstReply = replyRows.length
    ? { content: chunks[0]!, components: replyRows, ...(chartAttachment ? {} : { flags: ["SuppressEmbeds" as const] }) }
    : chunks[0]!;

  const payloads: Parameters<typeof message.reply>[0][] = [
    typeof firstReply === "string"
      ? {
          content: firstReply,
          ...(chartAttachment ? { files: [chartAttachment] } : {}),
          allowedMentions: firstAllowedMentions,
        }
      : {
          ...firstReply,
          ...(chartAttachment ? { files: [chartAttachment] } : {}),
          allowedMentions: firstAllowedMentions,
        },
    ...chunks.slice(1).map((chunk) => ({
      content: chunk,
      ...(webResults.length ? { flags: ["SuppressEmbeds" as const] } : {}),
      allowedMentions: { parse: [] as const },
    })),
  ];
  const send = (payload: Parameters<typeof message.reply>[0]) => message.reply(payload);
  const delivery = await measureAiRequestStage("delivery", async () => {
    const first = await measureAiRequestStage("delivery_initial", () => send(payloads[0]!));
    const rest = payloads.length > 1
      ? await measureAiRequestStage(
        "delivery_followup",
        () => sendReplySequence(payloads.slice(1), send),
        result => result.complete ? undefined : { name: "DiscordDeliveryIncomplete" },
      )
      : { sent: [], complete: true };
    return { sent: [first, ...rest.sent], complete: rest.complete };
  }, result => result.complete ? undefined : { name: "DiscordDeliveryIncomplete" });
  const replies = delivery.sent;
  if (!delivery.complete) {
    logger.warn({ messageId: message.id, deliveredChunks: replies.length, expectedChunks: payloads.length },
      "AI answer was only partially delivered; suppressing a duplicate fallback reply");
  }
  if (chartDataContext && replies.length) {
    registerChart(replies.map((reply) => reply.id), chartDataContext, message.channelId, message.author.id);
  } else if (chartContextToCarry && replies.length) {
    for (const reply of replies) rememberChartMessage(reply.id, chartContextToCarry);
  }
  if (detailsCustomId && detailsRow) {
    try {
      attachAnswerDetailsCollector(replies[0]!, {
        customId: detailsCustomId,
        userId: message.author.id,
        language,
        sourceRow: sourcesButton,
        generate: () => generateAnswerDetails({
          ...detailsContext!,
          answer,
          language,
          sourceRow: sourcesButton,
        }),
      });
    } catch (error) {
      logger.warn({ messageId: message.id, error }, "AI answer details button could not be activated");
    }
  }
  await trackAiReplies(replies, "bot", message.content).catch((error) => {
    logger.warn({ messageId: message.id, error }, "AI answer delivery could not be recorded");
  });
}

export async function replyWithDeterministicResearchChart(
  message: Message,
  prompt: string,
  webResults: WebSearchResult[],
  language: UserLang,
): Promise<void> {
  // The chart is built from the verified table itself. A second model answer
  // adds latency and quota use without changing the chart or its notice.
  await replyWithAiAnswer(message, "", webResults, prompt, language);
}

export async function replyWithCompactWritingHelp(
  message: Message,
  prompt: string,
  openai: OpenAI,
  language: UserLang,
): Promise<void> {
  const response = await createReliableCompletion(openai, {
    model: "openai/gpt-oss-120b",
    promptMode: "compact-writing",
    max_completion_tokens: 180,
    currentUserText: prompt,
    responseLanguage: language,
    messages: buildWritingHelpMessages(prompt),
  });
  if (response.intentionallySilent) return;
  const reply = response.choices[0]?.message?.content?.trim()
    || (language === "fr"
      ? "Je n’ai pas réussi à reformuler ce texte. Peux-tu le renvoyer ?"
      : "I couldn't rephrase that text. Could you send it again?");
  addToHistory(conversationKey(message), "user", currentUserTurn(message, prompt));
  addToHistory(conversationKey(message), "assistant", reply);
  await replyWithAiAnswer(message, reply, [], undefined, language);
}

export type ResolvedTextRoute = {
  route: AiRoute;
  compactWritingRequest: boolean;
  suppressWebResearch: boolean;
  suppressActions: boolean;
};

export async function resolveAmbiguousTextRoute(
  openai: OpenAI | null,
  text: string,
  language: UserLang,
  route: AiRoute,
  compactWritingRequest: boolean,
): Promise<ResolvedTextRoute> {
  if (!openai || !compactWritingRequest || !isAmbiguousWritingResearchRequest(text)) {
    return { route, compactWritingRequest, suppressWebResearch: false, suppressActions: false };
  }
  const category = await classifyAmbiguousTextIntent(openai, text, language);
  if (category === "research") {
    return {
      route: { ...route, intent: "research", needsResearch: true },
      compactWritingRequest: false,
      suppressWebResearch: false,
      suppressActions: true,
    };
  }
  if (category === "general") {
    return {
      route: { ...route, intent: "general", needsResearch: false },
      compactWritingRequest: false,
      suppressWebResearch: true,
      suppressActions: true,
    };
  }
  if (category === "writing") {
    return {
      route: { ...route, intent: "creative", needsResearch: false },
      compactWritingRequest: true,
      suppressWebResearch: true,
      suppressActions: false,
    };
  }
  return { route, compactWritingRequest, suppressWebResearch: false, suppressActions: false };
}

export async function replyIfMarketDataIsUnlicensed(message: Message, prompt: string, language: UserLang): Promise<boolean> {
  if (!isUnlicensedMarketDataRequest(prompt)) return false;
  await message.reply({
    content: researchChartNotice(language, "market-data-unlicensed"),
    allowedMentions: { parse: [] },
  });
  return true;
}

export async function reportAiQuestionFailure(
  message: Message,
  error: unknown,
  language: UserLang,
  dependency?: "groq",
): Promise<void> {
  try {
    await reportModuleFailure(message, "ai", error, dependency);
  } catch (reportError) {
    logger.warn({ messageId: message.id, reportError }, "AI failure could not be reported to diagnostics");
  }
  const retryAfterMs = error instanceof GroqPoolUnavailableError
    ? error.status === 429 ? error.retryAfterMs : null
    : error && typeof error === "object" && (error as { status?: unknown }).status === 429
      ? groqCooldownMs(error)
      : null;
  const retryMessage = retryAfterMs !== null
    ? (() => {
      const seconds = Math.ceil(retryAfterMs / 1_000);
      const wait = seconds < 60 ? `${seconds} s` : `${Math.ceil(seconds / 60)} min`;
      return language === "fr"
        ? `⏳ Groq limite temporairement cette demande. Réessaie dans environ ${wait}.`
        : `⏳ Groq temporarily rate-limited this request. Try again in about ${wait}.`;
    })()
    : error instanceof GroqPoolUnavailableError
      ? language === "fr"
        ? "⚠️ Les clés IA configurées ne sont pas accessibles pour le moment. Réessaie plus tard."
        : "⚠️ The configured AI keys are unavailable right now. Try again later."
      : moduleFallbackMessage("ai", language);
  await measureAiRequestStage("delivery", () => message.reply(retryMessage))
    .catch(() => null);
}

export async function replyWithLatestNews(
  message: Message,
  prompt: string,
  webResults: WebSearchResult[],
  language: string,
): Promise<boolean> {
  if (!isLatestNewsRequest(prompt)) return false;

  const citedSources = webResults.filter((result) => formatLatestNewsAnswer([result])).slice(0, 3);
  const answer = formatLatestNewsAnswer(citedSources);
  if (!answer) {
    await message.reply(language === "fr"
      ? "Je n’ai pas trouvé d’articles récents, datés et suffisamment précis pour te présenter de vraies actualités. Essaie avec un sujet ou un pays."
      : "I couldn't find recent, dated, specific articles to report as real news. Try asking about a topic or country.");
    return true;
  }

  addToHistory(conversationKey(message), "assistant", answer);
  await replyWithAiAnswer(message, answer, citedSources);
  return true;
}

// ── Bot entry point ───────────────────────────────────────────────────────────

// ── Website viewer helpers ────────────────────────────────────────────────────

