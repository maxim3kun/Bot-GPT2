import { AttachmentBuilder, ChannelType, Message } from "discord.js";
import OpenAI from "openai";
import { logger } from "../lib/logger";
import { getPrefix } from "./prefix-store";
import { getEffectiveLanguage } from "./effective-language.js";
import { botText } from "./bot-i18n.js";
import { getAiTimezone, saveAiTimezone } from "../lib/db";
import { formatSearchContext, type WebSearchResult } from "../lib/web-search.js";
import { sendHelpPaginator } from "./help-builders.js";
import { handlePokemon } from "./pokemon.js";
import { extractNaturalHelpCommand, extractPokemonQuery, isTopListQuery } from "../lib/ai-functions.js";
import { moderateMentionedMessage } from "./ai-moderation.js";
import { normalizeResearchAnswer } from "./ai-answer-format.js";
import {
  buildUserProvidedChart, buildUserProvidedLinkChart, researchChartAvailableMeasureQuestion, researchChartNotice,
} from "./research-charts.js";
import { chartUrlsInText, fetchUserChartUrlEvidence } from "./chart-url-import.js";
import { createResearchChartInputPrompt, isUserProvidedChartRequest } from "./research-chart-input.js";
import { isExplicitResearchChartRequest, isUnlicensedMarketDataRequest } from "../lib/research-chart-intent.js";
import { chartContextPrompt, getChartContextFromReply, getRecentChartFollowUpContext, registerChart } from "./ai-chart-context.js";
import { createResearchChartMeasureRows } from "./ai-research-sources.js";
import { verifiedCurrentGameOverviewAnswer } from "./ai-research-policy.js";
import { handleAiActionRequest } from "./ai-actions.js";
import { currentAiRequestTraceId, measureAiRequestStage, withAiRequestTrace } from "./ai-request-tracing.js";
import { type AiRequestTraceMode } from "./ai-observability-policy.js";
import { commandSafety } from "./ai-command-intent.js";
import { type CommandOptions } from "./ai-command-dispatch.js";
import { createReliableCompletion } from "./ai-reliable-completion.js";
import { AiInFlightRequestRegistry, aiInFlightNotice, type AiInFlightRequestIdentity } from "./ai-inflight-requests.js";
import { classifyUnansweredTopic, recordOwnerLearningGap } from "./ai-owner-learning.js";
import { shouldSkipConversation } from "./ai-conversation-policy.js";
import { buildSpeakerContext, clarifyMentionedRecipient, currentUserTurn } from "./ai-speaker-context.js";
import { rememberConversationTurn } from "./ai-conversation-memory.js";
import { hasPlayfulGrudge } from "./ai-banter-memory.js";
import { researchForTurn } from "./ai-research-service.js";
import { type ResearchRetryPlanner } from "./ai-research-retry.js";
import { multiplicationTableReply, simpleArithmeticReply } from "./ai-calculator.js";
import { getRandomFrenchVoiceGreeting } from "./voice-greeting-cache.js";
import {
  classifyAiMessage, creatorClaimAcknowledgementReply, currentTimeAnswer, directCapabilitiesAnswer,
  directCreatorAnswer, directCreatorPreferenceAnswer, directGreeting, directIdentityAnswer,
  isCurrentGameOverviewRequest, isLatestNewsRequest, isWeatherRequest, isExplicitlyUncertainAnswer,
  isWritingHelpRequest, needsFallbackWebResearch, requestedTimePlace, resolveTimeZone,
} from "./ai-router.js";
import { classifyMultiIntentQuestion } from "./ai-multi-intent.js";
import { isPotentialMixedRequest, resolveMixedRequestWithGemini } from "./ai-gemini-multi-intent.js";
import { handlePublicTransportRequest } from "./public-transport.js";
import { authorizeTransport, handleTransportDialogue } from "./transport-dialogue.js";
import { handleWeatherDialogue } from "./weather-dialogue.js";
import { type UserLang } from "./user-lang-store.js";
import { isSendable } from "./message-utils.js";
import { isBotOwner } from "./owner.js";
import {
  addToHistory, buildMessageResearchQuery, conversationKey, getAiHistory, getAiResponseLanguage,
  recentHistoryForModel, rememberTimeRequest,
} from "./ai-conversation-history.js";
import { buildAiSystemPrompt, isPornographicSiteListRequest, PORNOGRAPHIC_SITE_REFUSAL } from "./ai-system-prompt.js";
import {
  buildMemberMemoryContext, replyIfMarketDataIsUnlicensed, replyWithAiAnswer, replyWithCompactWritingHelp,
  replyWithDeterministicResearchChart, replyWithLatestNews, reportAiQuestionFailure, resolveAmbiguousTextRoute,
  tryOwnerKnowledgeResponse,
} from "./ai-reply-helpers.js";

// ── AI question answerer ─────────────────────────────────────────────────────
// In-flight AI request registry, custom/official research-chart handling and
// the prefixed AI question pipeline (routing, research, memory, delivery).
// Extracted from bot.ts without behaviour changes; the shared runtime
// dependencies are injected by the bot entry point.

export interface AiQuestionAnswererDeps {
  openai: OpenAI | null;
  researchRetryPlanner: ResearchRetryPlanner | undefined;
  stripMentions: (content: string) => string;
  getBotUserId: () => string | undefined;
}

/**
 * Typing indicators are cosmetic: never await them. A queued or slow typing
 * REST call must not delay the AI work, and must not sit in Discord's REST
 * queue ahead of the actual reply.
 */
export function sendTypingQuietly(message: Message): void {
  if (!isSendable(message.channel)) return;
  void message.channel.sendTyping().catch(() => null);
}

export function createAiQuestionAnswerer(deps: AiQuestionAnswererDeps) {
  const { openai, researchRetryPlanner, stripMentions, getBotUserId } = deps;

  const inFlightAiRequests = new AiInFlightRequestRegistry();
  const runInFlightAiRequest = async (
    message: Message,
    identity: AiInFlightRequestIdentity,
    work: () => Promise<void>,
    responseLanguage = getEffectiveLanguage(message.guildId, message.author.id),
  ): Promise<void> => {
    const pending = inFlightAiRequests.start(identity, work);
    const language = responseLanguage;
    if (pending.status === "full") {
      await message.reply({
        content: aiInFlightNotice(language, "full"),
        allowedMentions: { parse: [], repliedUser: false },
      }).catch((error) => logger.warn({ err: error }, "Could not acknowledge a busy AI request queue"));
      return;
    }
    if (pending.status === "joined") {
      const receipt = await message.reply({
        content: aiInFlightNotice(language, "joined"),
        allowedMentions: { parse: [], repliedUser: false },
      }).catch((error) => {
        logger.warn({ err: error }, "Could not acknowledge a repeated AI request");
        return null;
      });
      if (receipt) {
        void pending.promise.then(
          () => receipt.edit({
            content: aiInFlightNotice(language, "finished"),
            allowedMentions: { parse: [], repliedUser: false },
          }),
          () => receipt.edit({
            content: aiInFlightNotice(language, "failed"),
            allowedMentions: { parse: [], repliedUser: false },
          }),
        ).catch((error) => logger.debug({ err: error }, "Could not update a repeated AI request notice"));
      }
      return;
    }
    await pending.promise;
  };

  const handleCustomResearchChart = async (
    message: Message,
    prompt: string,
    language: Parameters<typeof botText>[0],
  ): Promise<boolean> => {
    if (!isExplicitResearchChartRequest(prompt)) return false;
    if (isUnlicensedMarketDataRequest(prompt)) {
      await message.reply(researchChartNotice(language, "market-data-unlicensed"));
      return true;
    }

    const urls = chartUrlsInText(prompt);
    if (urls.length > 1) {
      await message.reply(language === "fr"
        ? "Envoie un seul lien HTTPS avec ta demande pour que je sache quel tableau lire."
        : "Send one HTTPS link with your request so I know which table to read.");
      return true;
    }
    if (urls.length === 1) {
      const evidence = await fetchUserChartUrlEvidence(prompt, urls[0]!);
      if (evidence.status !== "ready") {
        const text = evidence.status === "blocked"
          ? language === "fr"
            ? "Je peux lire uniquement un lien HTTPS public, sans connexion, jeton d’accès ni redirection vers une adresse privée."
            : "I can only read a public HTTPS link, without sign-in tokens or redirects to a private address."
          : evidence.status === "no-table"
            ? language === "fr"
              ? "Je n’ai pas trouvé de tableau numérique lisible sur ce lien. Essaie une page qui affiche le tableau directement."
              : "I couldn't find a readable numeric table at that link. Try a page that displays the table directly."
            : language === "fr"
              ? "Je n’ai pas pu lire ce lien cette fois. Vérifie qu’il est public et réessaie."
              : "I couldn't read that link this time. Check that it is public and try again.";
        await message.reply(text);
        return true;
      }
      const chart = await buildUserProvidedLinkChart(
        evidence.chartPrompt,
        evidence.source,
        language,
        new Date(),
        message.author.id,
        prompt,
      );
      const safeSourceUrl = new URL(evidence.source.url);
      safeSourceUrl.search = "";
      safeSourceUrl.hash = "";
      const sourceReference = safeSourceUrl.toString().length <= 1_200
        ? safeSourceUrl.toString()
        : safeSourceUrl.origin;
      if (chart.status === "ready") {
        const chartMessage = await message.reply({
          content: language === "fr"
            ? `Voilà le graphique. Les valeurs sont reprises du tableau du lien fourni, sans vérification indépendante.\nSource : ${sourceReference}`
            : `Here's the chart. Values are copied from your link and have not been independently verified.\nSource: ${sourceReference}`,
          files: [new AttachmentBuilder(chart.buffer, { name: chart.fileName, description: chart.altText })],
          allowedMentions: { parse: [] },
        });
        registerChart([chartMessage.id], chart.dataContext, message.channelId, message.author.id);
      } else if (chart.status === "needs-measure") {
        await message.reply({
          content: `${researchChartAvailableMeasureQuestion(language)}\n\n${language === "fr" ? "Les valeurs viennent du lien fourni et ne sont pas vérifiées indépendamment." : "Values come from your link and are not independently verified."}\nSource: ${sourceReference}`,
          components: createResearchChartMeasureRows(chart.selectionId, chart.measures, language),
          allowedMentions: { parse: [] },
        });
      } else {
        await message.reply(language === "fr"
          ? chart.status === "render-failed"
            ? researchChartNotice(language, "render-failed")
            : "Je n’ai pas pu repérer une série de périodes et de nombres suffisamment claire dans le tableau."
          : chart.status === "render-failed"
            ? researchChartNotice(language, "render-failed")
            : "I couldn't identify a clear series of periods and numbers in that table.");
      }
      return true;
    }

    const rows = prompt.split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => /^.{1,64}?\s*[:|,]\s*[+-]?\d[\d\s,.'’]*$/.test(line));
    if (rows.length >= 2) {
      const title = prompt
        .replace(/<@!?\d+>/g, "")
        .replace(/\b(?:fais(?:-moi)?|cr[eé]e(?:-moi)?|montre(?:-moi)?|affiche(?:-moi)?|make|create|show)\b/gi, "")
        .replace(/\b(?:un|une|le|la|les|des|du|de|sur|graphique|graphe|courbe|diagramme|chart|graph|plot)\b/gi, "")
        .replace(/^\s*[:\- ]+/, "")
        .trim();
      const measure = /relation/i.test(title)
        ? language === "fr" ? "Nombre de relations" : "Number of relationships"
        : language === "fr" ? "Valeur" : "Value";
      const chart = await buildUserProvidedChart(title, measure, rows.join("\n"), language);
      if (chart.status === "ready") {
        const chartMessage = await message.reply({
          content: language === "fr"
            ? "Voilà le graphique d’après les valeurs que tu as fournies. Elles n’ont pas été vérifiées par une source externe."
            : "Here's the chart from the values you supplied. They have not been externally verified.",
          files: [new AttachmentBuilder(chart.buffer, { name: chart.fileName, description: chart.altText })],
          allowedMentions: { parse: [] },
        });
        registerChart([chartMessage.id], chart.dataContext, message.channelId, message.author.id);
      } else {
        await message.reply(language === "fr"
          ? "Je n’ai pas pu lire les lignes. Utilise le format `2022: 0`, une ligne par période, avec au moins deux lignes."
          : "I couldn't read those rows. Use `2022: 0`, one line per period, with at least two lines.");
      }
      return true;
    }

    if (!isUserProvidedChartRequest(prompt)) return false;

    const flow = createResearchChartInputPrompt(message.author.id, prompt, language);
    try {
      if (message.channel.type === ChannelType.DM) {
        await message.reply({ content: flow.content, components: flow.components, allowedMentions: { parse: [] } });
      } else {
        await message.author.send({ content: flow.content, components: flow.components, allowedMentions: { parse: [] } });
        await message.reply(language === "fr"
          ? "Je t’ai envoyé en message privé un formulaire pour saisir tes valeurs; le graphique y restera aussi."
          : "I sent you a private form for the values; the chart will stay there too.");
      }
    } catch {
      await message.reply(language === "fr"
        ? "Je ne peux pas t’envoyer le formulaire privé. Active les messages privés de ce serveur et renvoie ta demande."
        : "I couldn't send you the private form. Enable this server's direct messages and send your request again.");
    }
    return true;
  };

  const handleOfficialResearchChart = async (
    message: Message,
    prompt: string,
    language: UserLang,
  ): Promise<void> => {
    sendTypingQuietly(message);
    let evidence: WebSearchResult[] = [];
    try {
      const research = await measureAiRequestStage("research", () => researchForTurn(
        message,
        prompt,
        [],
        true,
        prompt,
        language,
        undefined,
        undefined,
        undefined,
        undefined,
        null,
        researchRetryPlanner,
      ));
      evidence = research.results;
    } catch (error) {
      logger.warn({ err: error }, "Chart source research failed; returning without AI estimates");
    }
    await replyWithDeterministicResearchChart(message, prompt, evidence, language);
  };

  const answerAiQuestionInner = async (
    message: Message,
    userText: string,
    responseLang: Parameters<typeof botText>[0],
    prefix: string,
    commandOptions: CommandOptions = {},
  ): Promise<void> => {
    const prompt = userText.trim();
    const aiResponseLang = getAiResponseLanguage(message.author.id, prompt, responseLang);
    const chartContext = getChartContextFromReply(message.reference?.messageId, message.channelId)
      ?? getRecentChartFollowUpContext(message.channelId, message.author.id, prompt);
    let compactWritingRequest = !commandOptions.voiceInput && !chartContext
      && isWritingHelpRequest(prompt) && !isExplicitResearchChartRequest(prompt);
    if (!prompt) {
      await message.reply(aiResponseLang === "fr"
        ? `🤖 Pose une question après \`${prefix}ask\` ou \`${prefix}ia\`.`
        : `🤖 Ask a question after \`${prefix}ask\`.`);
      return;
    }

    let alreadyModerated = false;
    if (openai && await hasPlayfulGrudge(message.guildId, message.author.id)) {
      if (await moderateMentionedMessage(message, openai, aiResponseLang)) return;
      alreadyModerated = true;
    }
    if (shouldSkipConversation(stripMentions(prompt))) return;
    let route = await measureAiRequestStage("routing", () => classifyAiMessage(prompt));
    const textRoute = await resolveAmbiguousTextRoute(openai, prompt, aiResponseLang, route, compactWritingRequest);
    route = textRoute.route;
    compactWritingRequest = textRoute.compactWritingRequest;
    const suppressWebResearch = textRoute.suppressWebResearch;
    const suppressActions = textRoute.suppressActions;
    if (!compactWritingRequest && !suppressActions && await clarifyMentionedRecipient(message, prompt, aiResponseLang)) return;
    if (isPornographicSiteListRequest(prompt)) {
      await message.reply(PORNOGRAPHIC_SITE_REFUSAL);
      return;
    }
    if (!compactWritingRequest && !suppressActions && commandSafety(prompt) === "multiple" &&
      await handleAiActionRequest(message, prompt, openai, aiResponseLang, commandOptions)) return;
    if (!compactWritingRequest && !suppressActions && !commandSafety(prompt) && extractNaturalHelpCommand(prompt) === "help") {
      await sendHelpPaginator(message, aiResponseLang);
      return;
    }
    const pokemonQuery = !compactWritingRequest && !suppressActions && !commandSafety(prompt) && extractPokemonQuery(prompt);
    if (pokemonQuery) {
      await handlePokemon(pokemonQuery, aiResponseLang, (opts) => message.reply(opts as Parameters<typeof message.reply>[0]));
      return;
    }

    const tableReply = compactWritingRequest ? null : multiplicationTableReply(prompt, aiResponseLang);
    if (tableReply) {
      addToHistory(conversationKey(message), "user", currentUserTurn(message, prompt));
      addToHistory(conversationKey(message), "assistant", tableReply);
      await message.reply(tableReply);
      return;
    }

    const arithmeticReply = compactWritingRequest ? null : simpleArithmeticReply(prompt, aiResponseLang);
    if (arithmeticReply) {
      addToHistory(conversationKey(message), "user", currentUserTurn(message, prompt));
      addToHistory(conversationKey(message), "assistant", arithmeticReply);
      await message.reply(arithmeticReply);
      return;
    }

    if (!compactWritingRequest && await handleCustomResearchChart(message, prompt, aiResponseLang)) return;
    if (!compactWritingRequest && await replyIfMarketDataIsUnlicensed(message, prompt, aiResponseLang)) return;
    if (!chartContext && isExplicitResearchChartRequest(prompt)) {
      await handleOfficialResearchChart(message, prompt, aiResponseLang);
      return;
    }
    let multiIntent = chartContext || compactWritingRequest || suppressWebResearch || isExplicitResearchChartRequest(prompt)
      ? null : classifyMultiIntentQuestion(prompt);
    let transportHandledSeparately = false;
    if (!chartContext && !compactWritingRequest && !suppressWebResearch && openai &&
      !isExplicitResearchChartRequest(prompt) && isPotentialMixedRequest(prompt)) {
      sendTypingQuietly(message);
      if (!alreadyModerated && await moderateMentionedMessage(message, openai, aiResponseLang)) return;
      alreadyModerated = true;
      const resolved = await measureAiRequestStage("routing", () =>
        resolveMixedRequestWithGemini(message, prompt, aiResponseLang, multiIntent));
      if (resolved.handled) return;
      multiIntent = resolved.plan;
    }
    if (!compactWritingRequest && !chartContext && !multiIntent && await handleWeatherDialogue(message, prompt, aiResponseLang)) return;
    if (multiIntent?.transportQuery) {
      transportHandledSeparately = await handleTransportDialogue(message, multiIntent.transportQuery, aiResponseLang);
    } else if (!compactWritingRequest && !chartContext && await handleTransportDialogue(message, prompt, aiResponseLang)) return;
    if (!compactWritingRequest && !suppressActions &&
      await handleAiActionRequest(message, prompt, openai, aiResponseLang, commandOptions)) return;
    if (!chartContext && !multiIntent && route.intent === "greeting") {
      const greeting = commandOptions.voiceInput && aiResponseLang === "fr"
        ? getRandomFrenchVoiceGreeting().text
        : directGreeting(message, aiResponseLang);
      await message.reply(greeting);
      return;
    }
    if (!chartContext && !multiIntent && route.intent === "identity") {
      await message.reply(directIdentityAnswer(aiResponseLang));
      return;
    }
    if (!chartContext && !multiIntent && route.intent === "creator") {
      await message.reply(
        creatorClaimAcknowledgementReply(prompt, aiResponseLang, isBotOwner(message.author.id))
          ?? directCreatorAnswer(aiResponseLang, isBotOwner(message.author.id)),
      );
      return;
    }
    if (!chartContext && !multiIntent && route.intent === "creator_preference") {
      await message.reply(directCreatorPreferenceAnswer(aiResponseLang));
      return;
    }
    if (!chartContext && !multiIntent && route.intent === "capabilities") {
      await message.reply(directCapabilitiesAnswer(aiResponseLang));
      return;
    }
    if (!chartContext && !multiIntent && route.intent === "time" && !route.needsResearch && !isWeatherRequest(prompt)) {
      const explicitPlace = requestedTimePlace(prompt);
      const timezone = explicitPlace ? resolveTimeZone(explicitPlace) : null;
      if (explicitPlace && timezone) await saveAiTimezone(message.author.id, explicitPlace, timezone);
      const savedTime = await getAiTimezone(message.author.id);
      if (!explicitPlace && !savedTime) rememberTimeRequest(message);
      await message.reply(currentTimeAnswer(prompt, savedTime?.place, aiResponseLang));
      return;
    }
    if (route.intent === "discord_action") {
      await message.reply("⚠️ I can't execute that Discord action from a chat request, and I won't claim that I did.");
      return;
    }
    if (!openai) {
      await message.reply(botText(aiResponseLang, "aiDisabled", prefix));
      return;
    }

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
  };

  const answerAiQuestion = (
    message: Message,
    userText: string,
    responseLang: Parameters<typeof botText>[0],
    prefix: string,
    commandOptions: CommandOptions = {},
  ): Promise<void> => {
    const mode: AiRequestTraceMode = commandOptions.voiceInput ? "voice" : "command";
    const work = () => currentAiRequestTraceId()
      ? answerAiQuestionInner(message, userText, responseLang, prefix, commandOptions)
      : withAiRequestTrace(mode, () => answerAiQuestionInner(message, userText, responseLang, prefix, commandOptions));
    if (!commandOptions.voiceInput) return work();
    return runInFlightAiRequest(message, {
      guildId: message.guildId,
      channelId: message.channelId,
      userId: message.author.id,
      personaId: commandOptions.personaId ?? null,
      surface: "voice",
      text: userText,
      replyToMessageId: message.reference?.messageId ?? null,
      attachmentIds: [...message.attachments.keys()],
    }, work, responseLang);
  };

  return {
    runInFlightAiRequest,
    handleCustomResearchChart,
    handleOfficialResearchChart,
    answerAiQuestion,
  };
}

export type AiQuestionAnswerer = ReturnType<typeof createAiQuestionAnswerer>;
export type AnswerAiQuestion = AiQuestionAnswerer["answerAiQuestion"];
export type RunInFlightAiRequest = AiQuestionAnswerer["runInFlightAiRequest"];
export type HandleCustomResearchChart = AiQuestionAnswerer["handleCustomResearchChart"];
export type HandleOfficialResearchChart = AiQuestionAnswerer["handleOfficialResearchChart"];
