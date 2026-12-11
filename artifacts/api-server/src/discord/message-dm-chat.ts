import OpenAI from "openai";
import { logger } from "../lib/logger";
import { getPrefix } from "./prefix-store";
import { getAiTimezone, saveAiTimezone } from "../lib/db";
import { formatSearchContext } from "../lib/web-search.js";
import { sendHelpPaginator } from "./help-builders.js";
import { handlePokemon } from "./pokemon.js";
import { extractNaturalHelpCommand, extractPokemonQuery, isTopListQuery } from "../lib/ai-functions.js";
import { offerConversationReminder } from "./ai-conversation-reminders.js";
import { handleExplicitMemoryRequest } from "./ai-memory.js";
import { maybeAskMainAssistantCreatorPrivately } from "./ai-personas.js";
import { moderateMentionedMessage } from "./ai-moderation.js";
import { normalizeResearchAnswer } from "./ai-answer-format.js";
import { isExplicitResearchChartRequest } from "../lib/research-chart-intent.js";
import { chartContextPrompt, getChartContextFromReply, getRecentChartFollowUpContext } from "./ai-chart-context.js";
import { verifiedCurrentGameOverviewAnswer } from "./ai-research-policy.js";
import { handleAiActionRequest } from "./ai-actions.js";
import { measureAiRequestStage } from "./ai-request-tracing.js";
import { commandSafety } from "./ai-command-intent.js";
import { createReliableCompletion } from "./ai-reliable-completion.js";
import { buildSpeakerContext, currentUserTurn } from "./ai-speaker-context.js";
import { rememberConversationTurn } from "./ai-conversation-memory.js";
import { researchForTurn } from "./ai-research-service.js";
import { classifyAiMessage, creatorClaimAcknowledgementReply, currentTimeAnswer, directCapabilitiesAnswer, directCreatorAnswer, directCreatorPreferenceAnswer, directGreeting, directIdentityAnswer, isCurrentGameOverviewRequest, isLatestNewsRequest, isWeatherRequest, isWritingHelpRequest, requestedTimePlace, resolveTimeZone } from "./ai-router.js";
import { classifyMultiIntentQuestion } from "./ai-multi-intent.js";
import { isPotentialMixedRequest, resolveMixedRequestWithGemini } from "./ai-gemini-multi-intent.js";
import { handlePublicTransportRequest } from "./public-transport.js";
import { authorizeTransport, handleTransportDialogue } from "./transport-dialogue.js";
import { handleAiMessageAnalysis } from "./ai-message-analysis.js";
import { isSendable } from "./message-utils.js";
import { isBotOwner } from "./owner.js";
import { handleNaturalCustomCommandRequest } from "./custom-commands.js";
import { handleNaturalServerAdminRequest } from "./server-admin-dm.js";
import { addToHistory, buildMessageResearchQuery, conversationKey, getAiHistory, getAiResponseLanguage, recentHistoryForModel, rememberTimeRequest } from "./ai-conversation-history.js";
import { buildAiSystemPrompt, isPornographicSiteListRequest, PORNOGRAPHIC_SITE_REFUSAL } from "./ai-system-prompt.js";
import { buildMemberMemoryContext, replyIfMarketDataIsUnlicensed, replyWithAiAnswer, replyWithCompactWritingHelp, replyWithLatestNews, reportAiQuestionFailure, resolveAmbiguousTextRoute, tryOwnerKnowledgeResponse } from "./ai-reply-helpers.js";
import { type MessageHandlerContext } from "./message-handler-context.js";

// DM AI chat: routing, memory and analysis requests, help, weather,
// transport, research charts and the conversational reply with memory.
// Extracted from the messageCreate pipeline without behaviour changes.

export async function handleDmAiChat(ctx: MessageHandlerContext): Promise<boolean> {
  const { client, openai, researchRetryPlanner, handleCustomResearchChart, handleOfficialResearchChart, getBotUserId, message, botId, content, guildPrefix, responseLang, isDm } = ctx;
  // --- DM AI chat ---
  if (isDm && !content.startsWith(guildPrefix)) {
    const userText = content.trim();
    if (!userText) { await message.reply("Hey! 👋 Send me a message and I'll do my best to help!"); return true; }
    const aiResponseLang = getAiResponseLanguage(message.author.id, userText, responseLang);
    const chartContext = getChartContextFromReply(message.reference?.messageId, message.channelId)
      ?? getRecentChartFollowUpContext(message.channelId, message.author.id, userText);
    let compactWritingRequest = !chartContext && isWritingHelpRequest(userText)
      && !isExplicitResearchChartRequest(userText);
    let route = await measureAiRequestStage("routing", () => classifyAiMessage(userText));
    const textRoute = await resolveAmbiguousTextRoute(openai, userText, aiResponseLang, route, compactWritingRequest);
    route = textRoute.route;
    compactWritingRequest = textRoute.compactWritingRequest;
    const suppressWebResearch = textRoute.suppressWebResearch;
    const suppressActions = textRoute.suppressActions;
    if (!compactWritingRequest && !suppressActions && await handleNaturalServerAdminRequest(message, client, userText)) return true;
    if (!compactWritingRequest && !suppressActions && await handleNaturalCustomCommandRequest(message, userText)) return true;
    if (!compactWritingRequest && !suppressActions &&
      await handleExplicitMemoryRequest(message, userText, botId, aiResponseLang)) return true;
    if (!compactWritingRequest && !suppressActions &&
      await handleAiMessageAnalysis(message, userText, openai, aiResponseLang, botId)) return true;
    if (isPornographicSiteListRequest(userText)) {
      await message.reply(PORNOGRAPHIC_SITE_REFUSAL);
      return true;
    }
    if (!compactWritingRequest && !suppressActions && !commandSafety(userText) &&
      extractNaturalHelpCommand(userText) === "help") {
      await sendHelpPaginator(message, aiResponseLang);
      return true;
    }
    const pokemonQuery = !compactWritingRequest && !suppressActions &&
      !commandSafety(userText) && extractPokemonQuery(userText);
    if (pokemonQuery) {
      await handlePokemon(pokemonQuery, aiResponseLang, (opts) => message.reply(opts as Parameters<typeof message.reply>[0]));
      return true;
    }
    if (!compactWritingRequest && !suppressActions &&
      await handleAiActionRequest(message, userText, openai, aiResponseLang)) return true;
    if (!compactWritingRequest && await replyIfMarketDataIsUnlicensed(message, userText, aiResponseLang)) return true;
    if (!compactWritingRequest && await handleCustomResearchChart(message, userText, aiResponseLang)) return true;
    if (!chartContext && isExplicitResearchChartRequest(userText)) {
      await handleOfficialResearchChart(message, userText, aiResponseLang);
      return true;
    }
    let multiIntent = chartContext || compactWritingRequest || suppressWebResearch || isExplicitResearchChartRequest(userText)
      ? null : classifyMultiIntentQuestion(userText);
    let transportHandledSeparately = false;
    if (!chartContext && !compactWritingRequest && !suppressWebResearch && openai &&
      !isExplicitResearchChartRequest(userText) && isPotentialMixedRequest(userText)) {
      if (await moderateMentionedMessage(message, openai, aiResponseLang)) return true;
      const resolved = await measureAiRequestStage("routing", () =>
        resolveMixedRequestWithGemini(message, userText, aiResponseLang, multiIntent));
      if (resolved.handled) return true;
      multiIntent = resolved.plan;
    }
    if (!chartContext && !multiIntent && route.intent === "greeting") {
      await message.reply(directGreeting(message, aiResponseLang));
      return true;
    }
    if (!chartContext && !multiIntent && route.intent === "identity") {
      await message.reply(directIdentityAnswer(aiResponseLang));
      return true;
    }
    if (!chartContext && !multiIntent && route.intent === "creator") {
      await message.reply(
        creatorClaimAcknowledgementReply(userText, aiResponseLang, isBotOwner(message.author.id))
          ?? directCreatorAnswer(aiResponseLang, isBotOwner(message.author.id)),
      );
      return true;
    }
    if (!chartContext && !multiIntent && route.intent === "creator_preference") {
      await message.reply(directCreatorPreferenceAnswer(aiResponseLang));
      return true;
    }
    if (!chartContext && !multiIntent && route.intent === "capabilities") {
      await message.reply(directCapabilitiesAnswer(aiResponseLang));
      return true;
    }
    if (!chartContext && !multiIntent && route.intent === "time" && !route.needsResearch && !isWeatherRequest(userText)) {
      const explicitPlace = requestedTimePlace(userText);
      const timezone = explicitPlace ? resolveTimeZone(explicitPlace) : null;
      if (explicitPlace && timezone) await saveAiTimezone(message.author.id, explicitPlace, timezone);
      const savedTime = await getAiTimezone(message.author.id);
      const answer = currentTimeAnswer(userText, savedTime?.place, aiResponseLang);
      if (!explicitPlace && !savedTime) rememberTimeRequest(message);
      await message.reply(answer);
      return true;
    }
    if (route.intent === "discord_action") {
      await message.reply(
        aiResponseLang === "fr"
          ? "⚠️ Je ne peux pas encore exécuter cette action Discord depuis une conversation. Je ne vais pas prétendre l’avoir faite."
          : "⚠️ I can't execute that Discord action from a chat request, and I won't claim that I did.",
      );
      return true;
    }
    if (!openai) {
      await message.reply(aiResponseLang === "fr"
        ? "❌ Les fonctions IA ne sont pas configurées. Demande à un modérateur de les activer."
        : "❌ AI features are not configured. Ask a moderator to set them up.");
      return true;
    }
    try {
      if (compactWritingRequest) {
        if (isSendable(message.channel)) void message.channel.sendTyping().catch(() => null);
        await replyWithCompactWritingHelp(message, userText, openai, aiResponseLang);
        return true;
      }
      if (multiIntent?.weatherQuery && !await authorizeTransport(message, aiResponseLang)) return true;
      if (multiIntent?.transportQuery) {
        transportHandledSeparately = await handleTransportDialogue(message, multiIntent.transportQuery, aiResponseLang);
        if (!transportHandledSeparately) {
          transportHandledSeparately = await handlePublicTransportRequest(message, multiIntent.transportQuery, aiResponseLang);
        }
        if (!transportHandledSeparately) {
          await message.reply(aiResponseLang === "fr"
            ? "Je n’ai pas réussi à traiter cette partie transport avec les modules officiels. Je réponds aux autres parties sans inventer de trajet."
            : "I couldn't handle the transport part with the official modules. I'll answer the other parts without inventing a route.");
        }
      } else if (!chartContext && !multiIntent && await handlePublicTransportRequest(message, userText, aiResponseLang)) return true;
      const ownerKnowledge = chartContext
        ? { handled: false, preferenceGuidance: "" }
        : await tryOwnerKnowledgeResponse(message, userText, route, Boolean(multiIntent), aiResponseLang, getBotUserId());
      if (ownerKnowledge.handled) return true;
      if (isSendable(message.channel)) void message.channel.sendTyping().catch(() => null);
      addToHistory(conversationKey(message), "user", currentUserTurn(message, userText));
      const history = getAiHistory(conversationKey(message));
      const timeQuery = chartContext ? undefined : multiIntent?.timeQuery ?? (route.intent === "time" ? userText : undefined);
      const explicitPlace = timeQuery ? requestedTimePlace(timeQuery) : null;
      const timezone = explicitPlace ? resolveTimeZone(explicitPlace) : null;
      const shouldSearch = !suppressWebResearch && !chartContext && (
        isTopListQuery(userText) || route.needsResearch ||
        Boolean(multiIntent?.weatherQuery || multiIntent?.footballQuery || multiIntent?.researchQueries?.length)
      );
      const searchQuery = shouldSearch
        ? isLatestNewsRequest(userText) ? userText : buildMessageResearchQuery(message, userText)
        : userText;
      const [memoryContext, timeContext, research, speakerContext] = await Promise.all([
        buildMemberMemoryContext(message, userText),
        (async () => {
          if (explicitPlace && timezone) await saveAiTimezone(message.author.id, explicitPlace, timezone);
          const savedTime = timeQuery ? await getAiTimezone(message.author.id) : null;
          return timeQuery ? currentTimeAnswer(timeQuery, savedTime?.place, aiResponseLang) : "";
        })(),
        measureAiRequestStage("research", () => researchForTurn(message, userText, history, shouldSearch, searchQuery, aiResponseLang,
          undefined, undefined, undefined, undefined, multiIntent, researchRetryPlanner)),
        buildSpeakerContext(message, userText),
      ]);
      if (multiIntent?.weatherQuery && !await authorizeTransport(message, aiResponseLang)) return true;
      const webResults = research.results;
      if (research.immediateReply) {
        addToHistory(conversationKey(message), "assistant", research.immediateReply);
        await message.reply({ content: research.immediateReply, allowedMentions: { parse: [] } });
        return true;
      }
      if (!chartContext && !research.correction && await replyWithLatestNews(message, userText, webResults, aiResponseLang)) {
        rememberConversationTurn(message, userText, openai);
        return true;
      }
      const webContext = formatSearchContext(webResults);
      const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
        { role: "system", content: buildAiSystemPrompt(userText, route.intent, webContext, memoryContext, timeContext, aiResponseLang, getPrefix(message.guildId), ownerKnowledge.preferenceGuidance) },
        { role: "system", content: speakerContext },
        ...(research.guidance ? [{ role: "system" as const, content: research.guidance }] : []),
        ...(chartContext ? [{ role: "system" as const, content: chartContextPrompt(chartContext) }] : []),
        ...recentHistoryForModel(history),
      ];
      const response = await createReliableCompletion(openai, {
        model: "openai/gpt-oss-120b",
        currentUserText: userText,
        evidence: webResults, correction: research.correction, responseLanguage: aiResponseLang,
        verifiedFacts: timeContext ? [timeContext] : [],
        messages,
      });
      if (response.intentionallySilent) return true;
      const currentGameAnswer = isCurrentGameOverviewRequest(userText)
        ? verifiedCurrentGameOverviewAnswer(webResults, aiResponseLang) : null;
      const verifiedSources = currentGameAnswer?.sources ?? response.reviewedSources ?? webResults;
      const rawReply = response.choices[0]?.message?.content
        ?? (aiResponseLang === "fr" ? "Désolé, je n’ai pas réussi à formuler une réponse." : "Sorry, I couldn't come up with a response! 😅");
      const reply = webResults.length
        ? normalizeResearchAnswer(currentGameAnswer?.text ?? rawReply) : rawReply;
      addToHistory(conversationKey(message), "assistant", reply);
      await replyWithAiAnswer(message, reply, verifiedSources, userText, aiResponseLang, {
        openai, messages, prompt: userText, evidence: currentGameAnswer?.sources ?? webResults,
        verifiedCalculations: response.verifiedCalculations ?? [],
        verifiedFacts: timeContext ? [timeContext] : [],
      }, undefined, chartContext ?? undefined);
      void offerConversationReminder(message, userText, aiResponseLang);
      rememberConversationTurn(message, userText, openai, false, reply);
      void maybeAskMainAssistantCreatorPrivately(message, userText, reply, openai, aiResponseLang);
    } catch (err) {
      logger.error({ err }, "DM AI error");
      await reportAiQuestionFailure(message, err, aiResponseLang, "groq");
    }
    return true;
  }

  return false;
}
