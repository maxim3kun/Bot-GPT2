import type { Message } from "discord.js";
import type OpenAI from "openai";
import { logger } from "../lib/logger";
import { getPrefix } from "./prefix-store";
import { getAiTimezone, saveAiTimezone } from "../lib/db";
import { formatSearchContext, type WebSearchResult } from "../lib/web-search.js";
import { isTopListQuery } from "../lib/ai-functions.js";
import { moderateMentionedMessage } from "./ai-moderation.js";
import { normalizeResearchAnswer } from "./ai-answer-format.js";
import { isExplicitResearchChartRequest } from "../lib/research-chart-intent.js";
import { chartContextPrompt } from "./ai-chart-context.js";
import { verifiedCurrentGameOverviewAnswer } from "./ai-research-policy.js";
import { measureAiRequestStage } from "./ai-request-tracing.js";
import type { CommandOptions } from "./ai-command-dispatch.js";
import { createReliableCompletion } from "./ai-reliable-completion.js";
import { classifyUnansweredTopic, recordOwnerLearningGap } from "./ai-owner-learning.js";
import { buildSpeakerContext, currentUserTurn } from "./ai-speaker-context.js";
import { rememberConversationTurn } from "./ai-conversation-memory.js";
import { researchForTurn } from "./ai-research-service.js";
import {
  isCurrentGameOverviewRequest, isExplicitlyUncertainAnswer, isLatestNewsRequest,
  needsFallbackWebResearch, requestedTimePlace, resolveTimeZone, currentTimeAnswer,
} from "./ai-router.js";
import { handlePublicTransportRequest } from "./public-transport.js";
import { authorizeTransport } from "./transport-dialogue.js";
import {
  addToHistory, buildMessageResearchQuery, conversationKey, getAiHistory, recentHistoryForModel,
} from "./ai-conversation-history.js";
import { buildAiSystemPrompt } from "./ai-system-prompt.js";
import {
  buildMemberMemoryContext, replyWithAiAnswer, replyWithCompactWritingHelp, replyWithLatestNews,
  reportAiQuestionFailure, tryOwnerKnowledgeResponse,
} from "./ai-reply-helpers.js";
import {
  sendTypingQuietly, type AiQuestionAnswererDeps, type AiQuestionContext,
} from "./ai-question-answerer-core.js";

// ── AI question answerer: model phase ───────────────────────────────────────
// Second phase of the prefixed AI question pipeline, reached only when
// routing did not already reply: owner knowledge, memory/speaker context,
// web research (with the uncertain-answer fallback), the reliable completion
// and delivery. Body moved verbatim from answerAiQuestionInner's try/catch;
// the routing state arrives as the explicit AiQuestionContext.

export async function answerAiQuestionWithModel(
  deps: Pick<AiQuestionAnswererDeps, "researchRetryPlanner" | "stripMentions" | "getBotUserId">,
  message: Message,
  userText: string,
  commandOptions: CommandOptions,
  context: AiQuestionContext,
): Promise<void> {
  const { researchRetryPlanner, stripMentions, getBotUserId } = deps;
  const {
    openai, prompt, aiResponseLang, chartContext, compactWritingRequest,
    alreadyModerated, route, suppressWebResearch, multiIntent,
  } = context;
  let { transportHandledSeparately } = context;
  try {
    sendTypingQuietly(message);
    if (!alreadyModerated && await moderateMentionedMessage(message, openai, aiResponseLang)) return;
    if (compactWritingRequest) {
      await replyWithCompactWritingHelp(message, prompt, openai, aiResponseLang);
      return;
    }
    if (multiIntent?.transportQuery && !transportHandledSeparately) {
      transportHandledSeparately = await handlePublicTransportRequest(message, multiIntent.transportQuery, aiResponseLang);
      if (!transportHandledSeparately) {
        void recordOwnerLearningGap(classifyUnansweredTopic(prompt, true));
        await message.reply(aiResponseLang === "fr"
          ? "Je n’ai pas réussi à traiter cette partie transport avec les modules officiels. Je réponds aux autres parties sans inventer de trajet."
          : "I couldn't handle the transport part with the official modules. I'll answer the other parts without inventing a route.");
        transportHandledSeparately = true;
      }
    } else if (!chartContext && !multiIntent && await handlePublicTransportRequest(message, prompt, aiResponseLang)) return;
    const ownerKnowledge = chartContext
      ? { handled: false, preferenceGuidance: "" }
      : await tryOwnerKnowledgeResponse(message, prompt, route, Boolean(multiIntent), aiResponseLang, getBotUserId());
    if (ownerKnowledge.handled) return;
    addToHistory(conversationKey(message), "user", currentUserTurn(message, prompt));
    const history = getAiHistory(conversationKey(message));
    const timeQuery = chartContext ? undefined : multiIntent?.timeQuery ?? (route.intent === "time" ? prompt : undefined);
    const explicitPlace = timeQuery ? requestedTimePlace(timeQuery) : null;
    const timezone = explicitPlace ? resolveTimeZone(explicitPlace) : null;
    const shouldSearch = !suppressWebResearch && !chartContext && (
      isExplicitResearchChartRequest(prompt) || isTopListQuery(prompt) || route.needsResearch ||
      Boolean(multiIntent?.weatherQuery || multiIntent?.footballQuery || multiIntent?.researchQueries?.length)
    );
    if (multiIntent?.weatherQuery && !await authorizeTransport(message, aiResponseLang)) return;
    const searchQuery = shouldSearch
      ? isLatestNewsRequest(prompt) ? prompt : buildMessageResearchQuery(message, prompt)
      : prompt;
    const [memoryContext, timeContext, initialResearch, speakerContext] = await Promise.all([
      buildMemberMemoryContext(message, prompt),
      (async () => {
        if (explicitPlace && timezone) await saveAiTimezone(message.author.id, explicitPlace, timezone);
        const savedTime = timeQuery ? await getAiTimezone(message.author.id) : null;
        return timeQuery ? currentTimeAnswer(timeQuery, savedTime?.place, aiResponseLang) : "";
      })(),
      measureAiRequestStage("research", () => researchForTurn(message, prompt, history, shouldSearch, searchQuery, aiResponseLang,
        undefined, undefined, undefined, undefined, multiIntent, researchRetryPlanner)),
      buildSpeakerContext(message, prompt),
    ]);
    let research = initialResearch;
    if (multiIntent?.weatherQuery && !await authorizeTransport(message, aiResponseLang)) return;
    let webResults = research.results;
    if (research.immediateReply) {
      if (isExplicitlyUncertainAnswer(research.immediateReply)) {
        void recordOwnerLearningGap(classifyUnansweredTopic(prompt, Boolean(multiIntent)));
      }
      addToHistory(conversationKey(message), "assistant", research.immediateReply);
      await message.reply({ content: research.immediateReply, allowedMentions: { parse: [] } });
      return;
    }
    if (!chartContext && !isExplicitResearchChartRequest(prompt) && !research.correction &&
      await replyWithLatestNews(message, prompt, webResults, aiResponseLang)) {
      rememberConversationTurn(message, prompt, openai);
      return;
    }
    let messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
      { role: "system", content: buildAiSystemPrompt(prompt, route.intent, formatSearchContext(webResults), memoryContext, timeContext, aiResponseLang, getPrefix(message.guildId), ownerKnowledge.preferenceGuidance, commandOptions.voiceInterruption, commandOptions.voiceInput) },
      { role: "system", content: speakerContext },
      ...(research.guidance ? [{ role: "system" as const, content: research.guidance }] : []),
      ...(chartContext ? [{ role: "system" as const, content: chartContextPrompt(chartContext) }] : []),
      ...recentHistoryForModel(history),
    ];
    const createAnswer = (evidence: WebSearchResult[], correction: typeof research.correction) => createReliableCompletion(openai, {
      model: "openai/gpt-oss-120b",
      currentUserText: stripMentions(prompt),
      evidence, correction, responseLanguage: aiResponseLang,
      verifiedFacts: timeContext ? [timeContext] : [],
      latencyContext: commandOptions.voiceInput ? "voice" : undefined,
      messages,
    });
    let response = await createAnswer(webResults, research.correction);
    if (response.intentionallySilent) return;
    let rawReply = response.choices[0]?.message?.content
      ?? (aiResponseLang === "fr" ? "Désolé, je n’ai pas réussi à formuler une réponse." : "Sorry, I couldn't come up with a response! 😅");
    let retriedWithResearch = false;
    if (!chartContext && !isExplicitResearchChartRequest(prompt) && webResults.length === 0 && needsFallbackWebResearch(rawReply, route.intent)) {
      retriedWithResearch = true;
      sendTypingQuietly(message);
      let fallbackResearch: Awaited<ReturnType<typeof researchForTurn>>;
      try {
        fallbackResearch = await measureAiRequestStage("research", () => researchForTurn(
          message,
          prompt,
          getAiHistory(conversationKey(message)),
          true,
          buildMessageResearchQuery(message, prompt),
          aiResponseLang,
          undefined, undefined, undefined, undefined, undefined, researchRetryPlanner,
        ));
      } catch (error) {
        logger.warn({ err: error }, "Uncertain answer web fallback failed");
        void recordOwnerLearningGap(classifyUnansweredTopic(prompt, Boolean(multiIntent)));
        await message.reply(aiResponseLang === "fr"
          ? "J’ai essayé de vérifier sur Internet, mais la recherche ne répond pas. Je préfère ne pas inventer la réponse."
          : "I tried to check online, but search is unavailable. I won't invent the answer.");
        return;
      }
      if (fallbackResearch.immediateReply) {
        if (isExplicitlyUncertainAnswer(fallbackResearch.immediateReply)) {
          void recordOwnerLearningGap(classifyUnansweredTopic(prompt, Boolean(multiIntent)));
        }
        await message.reply({ content: fallbackResearch.immediateReply, allowedMentions: { parse: [] } });
        return;
      }
      if (fallbackResearch.results.length === 0) {
        void recordOwnerLearningGap(classifyUnansweredTopic(prompt, Boolean(multiIntent)));
        await message.reply(aiResponseLang === "fr"
          ? "J’ai vérifié sur Internet, mais je n’ai pas trouvé de source exploitable pour répondre sans risquer de me tromper."
          : "I checked online, but couldn't find usable evidence to answer reliably.");
        return;
      }
      research = fallbackResearch;
      webResults = research.results;
      messages = [
        { role: "system", content: buildAiSystemPrompt(prompt, route.intent, formatSearchContext(webResults), memoryContext, timeContext, aiResponseLang, getPrefix(message.guildId), ownerKnowledge.preferenceGuidance, commandOptions.voiceInterruption, commandOptions.voiceInput) },
        { role: "system", content: await buildSpeakerContext(message, userText) },
        { role: "system", content: research.guidance },
        ...(chartContext ? [{ role: "system" as const, content: chartContextPrompt(chartContext) }] : []),
        ...getAiHistory(conversationKey(message)),
      ];
      response = await createAnswer(webResults, research.correction);
      if (response.intentionallySilent) return;
      rawReply = response.choices[0]?.message?.content
        ?? (aiResponseLang === "fr" ? "Désolé, je n’ai pas réussi à formuler une réponse." : "Sorry, I couldn't come up with a response! 😅");
    }
    if (retriedWithResearch && needsFallbackWebResearch(rawReply, route.intent)) {
      rawReply = aiResponseLang === "fr"
        ? "J’ai vérifié les sources accessibles, mais elles ne permettent pas de confirmer une réponse fiable."
        : "I checked the available sources, but they don't support a reliable answer.";
    }
    const currentGameAnswer = isCurrentGameOverviewRequest(prompt)
      ? verifiedCurrentGameOverviewAnswer(webResults, aiResponseLang) : null;
    const verifiedSources = currentGameAnswer?.sources ?? response.reviewedSources ?? webResults;
    const reply = webResults.length
      ? normalizeResearchAnswer(currentGameAnswer?.text ?? rawReply) : rawReply;
    if (isExplicitlyUncertainAnswer(reply)) {
      void recordOwnerLearningGap(classifyUnansweredTopic(prompt, Boolean(multiIntent)));
    }
    addToHistory(conversationKey(message), "assistant", reply);
    await replyWithAiAnswer(message, reply, verifiedSources, prompt, aiResponseLang, {
      openai, messages, prompt, evidence: currentGameAnswer?.sources ?? webResults,
      verifiedCalculations: response.verifiedCalculations ?? [],
      verifiedFacts: timeContext ? [timeContext] : [],
      verifiedTextEvidence: Boolean(response.reviewedSources?.length),
    }, undefined, chartContext ?? undefined);
    rememberConversationTurn(message, prompt, openai, false, reply);
  } catch (err) {
    logger.error({ err }, "Prefixed AI question error");
    await reportAiQuestionFailure(message, err, aiResponseLang, process.env["GROQ_API_KEY"] ? "groq" : undefined);
  }
}
