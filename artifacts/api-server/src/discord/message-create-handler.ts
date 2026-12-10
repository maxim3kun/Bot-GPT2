import { ChannelType, Client, Message, EmbedBuilder, GuildMember, PermissionFlagsBits } from "discord.js";
import os from "os";
import OpenAI from "openai";
import { logger } from "../lib/logger";
import {
  playMinesweeper, playGeoguessr, playTrivia, playGuessNumber, playConnect4, playGuessLogo, stopGuessLogo,
  isLogoActive,
} from "../games";
import { joinVoice, leaveVoice, speakText, isInVoice, toggleSubtitles } from "./voice";
import {
  playRadio, stopRadio, buildRadioListEmbed, langToPage, playYoutube, nowPlaying, RADIO_STATIONS, searchAndQueue,
  skipYoutube, getQueueEmbed, startVoteSkip, playLive, addCustomRadio, removeCustomRadio, customStations,
} from "./radio";
import { getLikes } from "./likes-store";
import { startKaraoke, stopKaraoke, setGuildKaraokeSource, getGuildKaraokeSource, setKaraokeOffset } from "./karaoke";
import { addToPlaylist, removePlaylist, listPlaylists, showPlaylist, playPlaylist } from "./playlist";
import { generateMusicTrack, handleSunoBalanceCommand } from "./music-generation-commands.js";
import { handleBirthday } from "./birthdays";
import {
  startQuestSetup, showQuestList, markQuestDone, markAllQuestsDone, showQuestProfile, resetQuests, setBullyMode,
  addQuestWithCoach, setReminderChannel, setSchedule, showQuestStats, getUserQuestData, negotiateQuests,
  improveActiveQuests, handleNaturalQuestRequest, buildQuestCommandHelp,
} from "./quests";
import { casinoWallet, getCasinoUserStats } from "./casino-store.js";
import { buildPlayerProfileEmbed } from "./player-profile.js";
import { handleProfilePrefixSubcommand, loadProfileBannerAttachment, resolveProfileStyle } from "./player-profile-cosmetics.js";
import { shazam } from "./shazam";
import { getPrefix } from "./prefix-store";
import { getLang, setLang } from "./lang-store";
import { getUserLangOverride, setUserLang, clearUserLang, isValidUserLang, USER_LANG_LABELS } from "./user-lang-store";
import { getEffectiveLanguage } from "./effective-language.js";
import { handleSetLanguageCommand } from "./server-language-command.js";
import { handleVoiceCommand } from "./voice-commands.js";
import { handleAdminUnlockTrigger } from "./admin-unlock.js";
import { botText, languageStoreErrorText } from "./bot-i18n.js";
import { commandSuggestText } from "./command-suggest-i18n.js";
import { handleNewCommand } from "./new-commands";
import { handleFood, handleFoodRate } from "./food";
import { handleUnknownCommand, checkCommandBlock, sendBlockedMessage } from "./command-suggest";
import { getSuggestPref } from "./suggest-prefs";
import { getAiTimezone, getUserProfileVisibility, isMongoConnected, getDbStats, saveAiTimezone } from "../lib/db";
import { getGroqCallCount } from "../lib/bot-stats";
import { getStoreStats, setBrandApproval, addBrandToStore, removeBrandFromStore } from "./logo-brand-store";
import { loadDynamicBrands } from "./logo-brands";
import { startLogoTestingJob, isTestingRunning, getTestingProgress } from "../lib/logo-tester";
import { saveArtist, isKnownArtist, removeArtist, listArtists } from "./artist-cache";
import { formatSearchContext } from "../lib/web-search.js";
import {
  COMPLIMENTS, COMPLIMENTS_FR, COMPLIMENTS_ES, COMPLIMENTS_DE, COMPLIMENTS_PT, COMPLIMENTS_IT, COMPLIMENTS_JA,
  COMPLIMENTS_NL, COMPLIMENTS_RU, COMPLIMENTS_PL, COMPLIMENTS_TR, JOKES, JOKES_FR, JOKES_ES, JOKES_DE, JOKES_PT,
  JOKES_IT, JOKES_JA, JOKES_NL, JOKES_RU, JOKES_PL, JOKES_TR, ENCOURAGEMENTS, ENCOURAGEMENTS_FR, ENCOURAGEMENTS_ES,
  ENCOURAGEMENTS_DE, ENCOURAGEMENTS_PT, ENCOURAGEMENTS_IT, ENCOURAGEMENTS_JA, ENCOURAGEMENTS_NL, ENCOURAGEMENTS_RU,
  ENCOURAGEMENTS_PL, ENCOURAGEMENTS_TR, EIGHT_BALL_RESPONSES, EIGHT_BALL_RESPONSES_FR, EIGHT_BALL_RESPONSES_ES,
  EIGHT_BALL_RESPONSES_DE, EIGHT_BALL_RESPONSES_PT, EIGHT_BALL_RESPONSES_IT, EIGHT_BALL_RESPONSES_JA,
  EIGHT_BALL_RESPONSES_NL, EIGHT_BALL_RESPONSES_RU, EIGHT_BALL_RESPONSES_PL, EIGHT_BALL_RESPONSES_TR, HUGS, HUGS_FR,
  HUGS_ES, HUGS_DE, HUGS_PT, HUGS_IT, HUGS_JA, HUGS_NL, HUGS_RU, HUGS_PL, HUGS_TR, MUSIC_PROMPT_EXAMPLES, getRandom,
  parseLanguage,
} from "./responses.js";
import {
  type HelpLanguage, resolveTopicKey, sendHelpTopic, sendHelpPaginator, sendSetupGuide, sendAdminGuide,
  setFavoriteCommandRunner,
} from "./help-builders.js";
import { createSlashMessageAdapter } from "./slash-message-adapter.js";
import { handleDefine } from "./define.js";
import { handleQrCreate, handleQrRead } from "./qrcode.js";
import { startEcho, stopEcho, processEchoMessage } from "./echo.js";
import { handlePokemon } from "./pokemon.js";
import { sendGeneratedImage } from "./image-command.js";
import { configuredImageProviders } from "./image-provider.js";
import { isSelfPhotoRequest, sendFictionalAssistantPhoto } from "./persona-images.js";
import { extractNaturalHelpCommand, extractPokemonQuery, isTopListQuery } from "../lib/ai-functions.js";
import { handleWelcomeCommand } from "./welcome.js";
import { handleScheduleCommand } from "./schedule.js";
import { handlePrivateAgendaCommand, handlePrivateTimerCommand } from "./private-agenda.js";
import {
  handleExplicitConversationReminder, handlePendingConversationAgendaClarification,
  handlePendingConversationReminderClarification, handlePendingConversationReminderManagement,
  offerConversationReminder,
} from "./ai-conversation-reminders.js";
import { handleBotReplyDeletionRequest } from "./ai-bot-message-deletion.js";
import { handleExplicitMemberMention } from "./ai-member-mention.js";
import { openDjConsole, hasDjPendingAdd, consumeDjPendingAdd } from "./dj.js";
import {
  openSoundboard, addCustomSound, removeCustomSound, getCustomSounds, buildSoundboardEmbed, buildSoundboardRows,
  type SoundPad,
} from "./soundboard.js";
import { handleExplicitMemoryRequest } from "./ai-memory.js";
import { handleAiPersonaNaturalMessage, getPersonaRequestScope, maybeAskMainAssistantCreatorPrivately } from "./ai-personas.js";
import { moderateMentionedMessage, wasPlayfullyProvoked } from "./ai-moderation.js";
import { normalizeResearchAnswer } from "./ai-answer-format.js";
import { isExplicitResearchChartRequest } from "../lib/research-chart-intent.js";
import { chartContextPrompt, getChartContextFromReply, getRecentChartFollowUpContext } from "./ai-chart-context.js";
import { verifiedCurrentGameOverviewAnswer } from "./ai-research-policy.js";
import { handleAiActionRequest } from "./ai-actions.js";
import { handleAiActionPlanRequest } from "./ai-action-plan.js";
import { currentAiRequestTraceId, measureAiRequestStage, withAiRequestTrace } from "./ai-request-tracing.js";
import { clarifyAmbiguousTransportRequest } from "./ai-intent-triage.js";
import { commandSafety } from "./ai-command-intent.js";
import { hasAiCommandParameterReply } from "./ai-command-dispatch.js";
import { createReliableCompletion } from "./ai-reliable-completion.js";
import { rememberCollectiveTurn } from "./ai-collective-memory.js";
import {
  creatorIdentityAcknowledgementReply, isReportedBotSexualizedInsult, shouldSkipConversation,
  uniqueReportedInsultMentionTarget,
} from "./ai-conversation-policy.js";
import { buildSpeakerContext, clarifyMentionedRecipient, currentUserTurn } from "./ai-speaker-context.js";
import { rememberConversationTurn } from "./ai-conversation-memory.js";
import { hasPlayfulGrudge } from "./ai-banter-memory.js";
import { researchForTurn } from "./ai-research-service.js";
import { type ResearchRetryPlanner } from "./ai-research-retry.js";
import {
  classifyAiMessage, creatorClaimAcknowledgementReply, currentTimeAnswer, directCapabilitiesAnswer,
  directCreatorAnswer, directCreatorPreferenceAnswer, directGreeting, directIdentityAnswer,
  isCurrentGameOverviewRequest, isLatestNewsRequest, isWeatherRequest, isWritingHelpRequest, requestedTimePlace,
  resolveTimeZone,
} from "./ai-router.js";
import { classifyMultiIntentQuestion } from "./ai-multi-intent.js";
import { isPotentialMixedRequest, resolveMixedRequestWithGemini } from "./ai-gemini-multi-intent.js";
import { handlePublicTransportRequest } from "./public-transport.js";
import { authorizeTransport, handleTransportDialogue, handleJourneyCommand } from "./transport-dialogue.js";
import { handleWeatherDialogue, handleWeatherCommand } from "./weather-dialogue.js";
import { handleTransportCommand, handleTransportFavoritesCommand } from "./transport-menu.js";
import { handleCivicCommand, isCivicCommand } from "./civic-command.js";
import { handleBlindtestMessage } from "./blindtest.js";
import { handleAnimationTest } from "./shellgame.js";
import { handleAiMessageAnalysis } from "./ai-message-analysis.js";
import { handleMessageLookupConsentReply, handleMessageLookupRequest } from "./ai-message-retrieval.js";
import { handleDirectMessageRequest } from "./direct-message-request.js";
import { handleChannelRecallRequest } from "./ai-channel-recall.js";
import { handlePollCommand } from "./poll.js";
import { handleGameMessageCommand, isGameMessageCommand } from "./message-game-commands.js";
import { handleDataExportCommand, isDataExportCommand } from "./data-export.js";
import { isSendable } from "./message-utils.js";
import { handleMessageAiCommand } from "./message-ai-commands.js";
import { isMessageAiCommand } from "./message-ai-command-routing.js";
import { handleAdminMessageCommand, isAdminMessageCommand } from "./admin-message-commands.js";
import { handleTranslationCommand, isTranslationCommand } from "./translation-command.js";
import { handleMemeCommand, isMemeCommand } from "./meme-command.js";
import { moduleForMessageCommand, moduleDependencyForCommand, reportModuleFailure } from "./module-technician.js";
import { moduleFallbackMessage, runModuleWithFallback } from "./module-fallback.js";
import { MessageEventDeduper } from "./message-event-dedupe.js";
import { isBotOwner } from "./owner.js";
import { handleCustomCommandManagement, handleNaturalCustomCommandRequest, runCustomCommand } from "./custom-commands.js";
import { handleNaturalServerAdminRequest, handleServerAdminDmCommand } from "./server-admin-dm.js";
import { openOwnerPanel } from "./owner-panel.js";
import { loadPlayerProfileCardData } from "./player-profile-card-data.js";
import {
  addToHistory, buildMessageResearchQuery, consumeTimeFollowUp, conversationKey, getAiHistory, getAiResponseLanguage,
  recentHistoryForModel, rememberTimeRequest,
} from "./ai-conversation-history.js";
import { describeAiMessageRequest, isBotMentioned } from "./ai-message-request.js";
import { buildAiSystemPrompt, isPornographicSiteListRequest, PORNOGRAPHIC_SITE_REFUSAL } from "./ai-system-prompt.js";
import { buildWebsiteMessage } from "./website-message.js";
import {
  buildMemberMemoryContext, replyIfMarketDataIsUnlicensed, replyWithAiAnswer, replyWithCompactWritingHelp,
  replyWithLatestNews, reportAiQuestionFailure, resolveAmbiguousTextRoute, tryOwnerKnowledgeResponse,
} from "./ai-reply-helpers.js";
import {
  type AnswerAiQuestion, type HandleCustomResearchChart, type HandleOfficialResearchChart, type RunInFlightAiRequest,
} from "./ai-question-answerer.js";

// ── Message create handler ───────────────────────────────────────────────────
// The full messageCreate pipeline: natural-language AI routing, DM chat, the
// prefixed command switch, the favourite-command runner and duplicate-event
// protection, registered in the same order as they were in bot.ts. Extracted
// without behaviour changes; the shared runtime dependencies are injected by
// the bot entry point.

export interface MessageCreateHandlerDeps {
  client: Client;
  client2: Client | null;
  openai: OpenAI | null;
  researchRetryPlanner: ResearchRetryPlanner | undefined;
  answerAiQuestion: AnswerAiQuestion;
  runInFlightAiRequest: RunInFlightAiRequest;
  handleCustomResearchChart: HandleCustomResearchChart;
  handleOfficialResearchChart: HandleOfficialResearchChart;
  stripMentions: (content: string) => string;
  getBotUserId: () => string | undefined;
}

export function registerMessageCreateHandler(deps: MessageCreateHandlerDeps): void {
  const {
    client, client2, openai, researchRetryPlanner, answerAiQuestion,
    runInFlightAiRequest, handleCustomResearchChart, handleOfficialResearchChart,
    stripMentions, getBotUserId,
  } = deps;

  // ── Message handler ──────────────────────────────────────────────────────────

  const messageEventDeduper = new MessageEventDeduper();
  const handleMessageCreateInner = async (message: Message) => {
    if (message.author.bot) return;
    if (await handleMessageLookupConsentReply(message, getEffectiveLanguage(message.guildId, message.author.id))) return;
    if (await handleAdminUnlockTrigger(message, client)) return;

    const botId = client.user?.id ?? "";
    const content = message.content;
    const chartReplyContext = getChartContextFromReply(message.reference?.messageId, message.channelId);
    const guildPrefix = getPrefix(message.guildId);
    const responseLang = getEffectiveLanguage(message.guildId, message.author.id);

    if (await handlePendingConversationReminderClarification(message, responseLang)) return;
    if (await handlePendingConversationAgendaClarification(message, responseLang)) return;
    if (await handlePendingConversationReminderManagement(message, responseLang)) return;
    if (await handleBotReplyDeletionRequest(message, botId, guildPrefix, responseLang)) return;
    if (await handleDirectMessageRequest(message, guildPrefix, botId, responseLang)) return;

    // --- Image generation ---
    if (content === "/image" || content.startsWith("/image ") || content === `${guildPrefix}image` || content.startsWith(`${guildPrefix}image `)) {
      const prompt = content.includes(" ") ? content.slice(content.indexOf(" ") + 1).trim() : "";
      const imageLanguage = getAiResponseLanguage(message.author.id, prompt, responseLang);
      await sendGeneratedImage(message, prompt, imageLanguage);
      return;
    }

    const isDm = message.channel.type === ChannelType.DM;
    if (!content.startsWith(guildPrefix) && !content.startsWith("/")) {
      const addressedToBot = isDm || Boolean(chartReplyContext) || (botId.length > 0 && isBotMentioned(message, botId));
      const cleanedContent = stripMentions(content);
      const chartRelatedContext = chartReplyContext
        ?? (addressedToBot ? getRecentChartFollowUpContext(message.channelId, message.author.id, cleanedContent) : null);
      const compactWritingRequest = addressedToBot && !chartRelatedContext && isWritingHelpRequest(cleanedContent)
        && !isExplicitResearchChartRequest(cleanedContent);
      if (addressedToBot && shouldSkipConversation(cleanedContent)) return;
      if (addressedToBot && !compactWritingRequest && await handleExplicitMemberMention(message, botId, responseLang)) return;
      if (addressedToBot && !compactWritingRequest && !commandSafety(cleanedContent) &&
        await handleNaturalQuestRequest(message, cleanedContent, openai)) return;
      if (addressedToBot && !compactWritingRequest && await handleAiActionPlanRequest(
        message,
        cleanedContent,
        openai,
        getAiResponseLanguage(message.author.id, cleanedContent, responseLang),
      )) return;
      if (addressedToBot && !compactWritingRequest && await handleExplicitConversationReminder(
        message,
        cleanedContent,
        getAiResponseLanguage(message.author.id, cleanedContent, responseLang),
      )) return;
      if (addressedToBot && !compactWritingRequest && await clarifyMentionedRecipient(message, cleanedContent,
        getAiResponseLanguage(message.author.id, cleanedContent, responseLang))) return;
      if (addressedToBot && !compactWritingRequest && await handleChannelRecallRequest(
        message,
        cleanedContent,
        getAiResponseLanguage(message.author.id, cleanedContent, responseLang),
      )) return;
      if (addressedToBot && !compactWritingRequest && await handleMessageLookupRequest(
        message,
        cleanedContent,
        getAiResponseLanguage(message.author.id, cleanedContent, responseLang),
        botId,
      )) return;
      if (!compactWritingRequest && !chartRelatedContext && await handleAiPersonaNaturalMessage(
        message,
        cleanedContent,
        openai,
        responseLang,
        addressedToBot,
        researchRetryPlanner,
      )) return;
      const mixedCandidate = isPotentialMixedRequest(cleanedContent);
      // In servers, weather and transport follow-ups are still explicit bot
      // interactions: ambient messages must not trigger consent checks or
      // Discord's "typing" indicator.
      if (addressedToBot && !compactWritingRequest && !chartRelatedContext && !mixedCandidate && !classifyMultiIntentQuestion(cleanedContent) && await handleWeatherDialogue(message, cleanedContent,
        getAiResponseLanguage(message.author.id, cleanedContent, responseLang))) return;
      if (addressedToBot && !compactWritingRequest && !mixedCandidate && await clarifyAmbiguousTransportRequest(message, cleanedContent, openai,
        getAiResponseLanguage(message.author.id, cleanedContent, responseLang))) return;
      if (addressedToBot && !compactWritingRequest && !chartRelatedContext && !mixedCandidate && await handleTransportDialogue(message, cleanedContent,
        getAiResponseLanguage(message.author.id, cleanedContent, responseLang))) return;
      // Route follow-ups have their own isolated context and must not become
      // city answers to a previous clock/time-zone question.
      const timeFollowUp = chartRelatedContext || compactWritingRequest ? null : await consumeTimeFollowUp(message, cleanedContent);
      if (timeFollowUp) { await message.reply(timeFollowUp); return; }
      if (!compactWritingRequest && (addressedToBot || hasAiCommandParameterReply(message)) && await handleAiActionRequest(
        message, cleanedContent, openai,
        getAiResponseLanguage(message.author.id, cleanedContent, responseLang),
      )) return;
      if (addressedToBot && !compactWritingRequest && isSelfPhotoRequest(cleanedContent)) {
        const imageLanguage = getAiResponseLanguage(message.author.id, cleanedContent, responseLang);
        await sendFictionalAssistantPhoto(
          message,
          {
            name: "MaximeGPT4",
            description: "A friendly fictional, gender-neutral AI assistant represented as an approachable adult character, with a warm expression, everyday clothing, and subtle digital details. Do not portray Maxime, the bot's creator, or any real person.",
          },
          imageLanguage,
        );
        return;
      }
    }

    // --- DM AI chat ---
    if (isDm && !content.startsWith(guildPrefix)) {
      const userText = content.trim();
      if (!userText) { await message.reply("Hey! 👋 Send me a message and I'll do my best to help!"); return; }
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
      if (!compactWritingRequest && !suppressActions && await handleNaturalServerAdminRequest(message, client, userText)) return;
      if (!compactWritingRequest && !suppressActions && await handleNaturalCustomCommandRequest(message, userText)) return;
      if (!compactWritingRequest && !suppressActions &&
        await handleExplicitMemoryRequest(message, userText, botId, aiResponseLang)) return;
      if (!compactWritingRequest && !suppressActions &&
        await handleAiMessageAnalysis(message, userText, openai, aiResponseLang, botId)) return;
      if (isPornographicSiteListRequest(userText)) {
        await message.reply(PORNOGRAPHIC_SITE_REFUSAL);
        return;
      }
      if (!compactWritingRequest && !suppressActions && !commandSafety(userText) &&
        extractNaturalHelpCommand(userText) === "help") {
        await sendHelpPaginator(message, aiResponseLang);
        return;
      }
      const pokemonQuery = !compactWritingRequest && !suppressActions &&
        !commandSafety(userText) && extractPokemonQuery(userText);
      if (pokemonQuery) {
        await handlePokemon(pokemonQuery, aiResponseLang, (opts) => message.reply(opts as Parameters<typeof message.reply>[0]));
        return;
      }
      if (!compactWritingRequest && !suppressActions &&
        await handleAiActionRequest(message, userText, openai, aiResponseLang)) return;
      if (!compactWritingRequest && await replyIfMarketDataIsUnlicensed(message, userText, aiResponseLang)) return;
      if (!compactWritingRequest && await handleCustomResearchChart(message, userText, aiResponseLang)) return;
      if (!chartContext && isExplicitResearchChartRequest(userText)) {
        await handleOfficialResearchChart(message, userText, aiResponseLang);
        return;
      }
      let multiIntent = chartContext || compactWritingRequest || suppressWebResearch || isExplicitResearchChartRequest(userText)
        ? null : classifyMultiIntentQuestion(userText);
      let transportHandledSeparately = false;
      if (!chartContext && !compactWritingRequest && !suppressWebResearch && openai &&
        !isExplicitResearchChartRequest(userText) && isPotentialMixedRequest(userText)) {
        if (await moderateMentionedMessage(message, openai, aiResponseLang)) return;
        const resolved = await measureAiRequestStage("routing", () =>
          resolveMixedRequestWithGemini(message, userText, aiResponseLang, multiIntent));
        if (resolved.handled) return;
        multiIntent = resolved.plan;
      }
      if (!chartContext && !multiIntent && route.intent === "greeting") {
        await message.reply(directGreeting(message, aiResponseLang));
        return;
      }
      if (!chartContext && !multiIntent && route.intent === "identity") {
        await message.reply(directIdentityAnswer(aiResponseLang));
        return;
      }
      if (!chartContext && !multiIntent && route.intent === "creator") {
        await message.reply(
          creatorClaimAcknowledgementReply(userText, aiResponseLang, isBotOwner(message.author.id))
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
      if (!chartContext && !multiIntent && route.intent === "time" && !route.needsResearch && !isWeatherRequest(userText)) {
        const explicitPlace = requestedTimePlace(userText);
        const timezone = explicitPlace ? resolveTimeZone(explicitPlace) : null;
        if (explicitPlace && timezone) await saveAiTimezone(message.author.id, explicitPlace, timezone);
        const savedTime = await getAiTimezone(message.author.id);
        const answer = currentTimeAnswer(userText, savedTime?.place, aiResponseLang);
        if (!explicitPlace && !savedTime) rememberTimeRequest(message);
        await message.reply(answer);
        return;
      }
      if (route.intent === "discord_action") {
        await message.reply(
          aiResponseLang === "fr"
            ? "⚠️ Je ne peux pas encore exécuter cette action Discord depuis une conversation. Je ne vais pas prétendre l’avoir faite."
            : "⚠️ I can't execute that Discord action from a chat request, and I won't claim that I did.",
        );
        return;
      }
      if (!openai) {
        await message.reply(aiResponseLang === "fr"
          ? "❌ Les fonctions IA ne sont pas configurées. Demande à un modérateur de les activer."
          : "❌ AI features are not configured. Ask a moderator to set them up.");
        return;
      }
      try {
        if (compactWritingRequest) {
          if (isSendable(message.channel)) await message.channel.sendTyping();
          await replyWithCompactWritingHelp(message, userText, openai, aiResponseLang);
          return;
        }
        if (multiIntent?.weatherQuery && !await authorizeTransport(message, aiResponseLang)) return;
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
        } else if (!chartContext && !multiIntent && await handlePublicTransportRequest(message, userText, aiResponseLang)) return;
        const ownerKnowledge = chartContext
          ? { handled: false, preferenceGuidance: "" }
          : await tryOwnerKnowledgeResponse(message, userText, route, Boolean(multiIntent), aiResponseLang, getBotUserId());
        if (ownerKnowledge.handled) return;
        if (isSendable(message.channel)) await message.channel.sendTyping();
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
        if (multiIntent?.weatherQuery && !await authorizeTransport(message, aiResponseLang)) return;
        const webResults = research.results;
        if (research.immediateReply) {
          addToHistory(conversationKey(message), "assistant", research.immediateReply);
          await message.reply({ content: research.immediateReply, allowedMentions: { parse: [] } });
          return;
        }
        if (!chartContext && !research.correction && await replyWithLatestNews(message, userText, webResults, aiResponseLang)) {
          rememberConversationTurn(message, userText, openai);
          return;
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
        if (response.intentionallySilent) return;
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
      return;
    }

    // --- @mention AI chat ---
    if (!isDm && botId && (isBotMentioned(message, botId) || Boolean(chartReplyContext))) {
      const userText = stripMentions(content);
      if (!userText) { await message.reply("Hey! 👋 Mention me with a message and I'll help!"); return; }
      const chartContext = chartReplyContext
        ?? getRecentChartFollowUpContext(message.channelId, message.author.id, userText);
      let compactWritingRequest = !chartContext && isWritingHelpRequest(userText)
        && !isExplicitResearchChartRequest(userText);
      const reportedBotInsult = isReportedBotSexualizedInsult(userText);
      const reportedTargetId = reportedBotInsult
        ? uniqueReportedInsultMentionTarget([...message.mentions.users.values()], message.author.id, botId)
        : null;
      const aiResponseLang = getAiResponseLanguage(message.author.id, userText, responseLang);
      let route = await measureAiRequestStage("routing", () => classifyAiMessage(userText));
      const textRoute = await resolveAmbiguousTextRoute(openai, userText, aiResponseLang, route, compactWritingRequest);
      route = textRoute.route;
      compactWritingRequest = textRoute.compactWritingRequest;
      const suppressWebResearch = textRoute.suppressWebResearch;
      const suppressActions = textRoute.suppressActions;
      if (!suppressActions && await handleExplicitMemoryRequest(message, userText, botId, aiResponseLang)) return;
      if (isSendable(message.channel)) await message.channel.sendTyping();
      let alreadyModerated = false;
      if (openai && await hasPlayfulGrudge(message.guildId, message.author.id)) {
        if (await moderateMentionedMessage(message, openai, aiResponseLang)) return;
        alreadyModerated = true;
      }
      const identityAcknowledgement = creatorIdentityAcknowledgementReply(
        userText, getAiHistory(conversationKey(message)), aiResponseLang, isBotOwner(message.author.id),
      );
      if (identityAcknowledgement) {
        addToHistory(conversationKey(message), "assistant", identityAcknowledgement);
        await message.reply(identityAcknowledgement);
        return;
      }
      if (!compactWritingRequest && !suppressActions &&
        await handleAiMessageAnalysis(message, userText, openai, aiResponseLang, botId)) return;
      if (isPornographicSiteListRequest(userText)) {
        await message.reply(PORNOGRAPHIC_SITE_REFUSAL);
        return;
      }
      if (!compactWritingRequest && !suppressActions && !commandSafety(userText) &&
        extractNaturalHelpCommand(userText) === "help") {
        await sendHelpPaginator(message, aiResponseLang);
        return;
      }
      const pokemonQuery = !compactWritingRequest && !suppressActions &&
        !commandSafety(userText) && extractPokemonQuery(userText);
      if (pokemonQuery) {
        await handlePokemon(pokemonQuery, aiResponseLang, (opts) => message.reply(opts as Parameters<typeof message.reply>[0]));
        return;
      }
      if (!compactWritingRequest && !suppressActions &&
        await handleAiActionRequest(message, userText, openai, aiResponseLang)) return;
      if (!compactWritingRequest && await replyIfMarketDataIsUnlicensed(message, userText, aiResponseLang)) return;
      if (!compactWritingRequest && await handleCustomResearchChart(message, userText, aiResponseLang)) return;
      if (!chartContext && isExplicitResearchChartRequest(userText)) {
        await handleOfficialResearchChart(message, userText, aiResponseLang);
        return;
      }
      let multiIntent = chartContext || compactWritingRequest || suppressWebResearch || isExplicitResearchChartRequest(userText)
        ? null : classifyMultiIntentQuestion(userText);
      let transportHandledSeparately = false;
      if (!chartContext && !compactWritingRequest && !suppressWebResearch && openai &&
        !isExplicitResearchChartRequest(userText) && isPotentialMixedRequest(userText)) {
        if (isSendable(message.channel)) await message.channel.sendTyping();
        if (!alreadyModerated && await moderateMentionedMessage(message, openai, aiResponseLang)) return;
        alreadyModerated = true;
        const resolved = await measureAiRequestStage("routing", () =>
          resolveMixedRequestWithGemini(message, userText, aiResponseLang, multiIntent));
        if (resolved.handled) return;
        multiIntent = resolved.plan;
      }
      if (!chartContext && !multiIntent && route.intent === "greeting") {
        await message.reply(directGreeting(message, aiResponseLang));
        return;
      }
      if (!chartContext && !multiIntent && route.intent === "identity") {
        await message.reply(directIdentityAnswer(aiResponseLang));
        return;
      }
      if (!chartContext && !multiIntent && route.intent === "creator") {
        await message.reply(
          creatorClaimAcknowledgementReply(userText, aiResponseLang, isBotOwner(message.author.id))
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
      if (!chartContext && !multiIntent && route.intent === "time" && !route.needsResearch && !isWeatherRequest(userText)) {
        const explicitPlace = requestedTimePlace(userText);
        const timezone = explicitPlace ? resolveTimeZone(explicitPlace) : null;
        if (explicitPlace && timezone) await saveAiTimezone(message.author.id, explicitPlace, timezone);
        const savedTime = await getAiTimezone(message.author.id);
        const answer = currentTimeAnswer(userText, savedTime?.place, aiResponseLang);
        if (!explicitPlace && !savedTime) rememberTimeRequest(message);
        await message.reply(answer);
        return;
      }
      if (route.intent === "discord_action") {
        await message.reply(
          aiResponseLang === "fr"
            ? "⚠️ Je ne peux pas encore exécuter cette action Discord depuis une conversation. Je ne vais pas prétendre l’avoir faite."
            : "⚠️ I can't execute that Discord action from a chat request, and I won't claim that I did.",
        );
        return;
      }
      if (!openai) {
        await message.reply(aiResponseLang === "fr"
          ? "❌ Les fonctions IA ne sont pas configurées. Demande à un modérateur de les activer."
          : "❌ AI features are not configured. Ask a moderator to set them up.");
        return;
      }
      try {
        if (multiIntent?.weatherQuery && !await authorizeTransport(message, aiResponseLang)) return;
        // Normally only AI answers need a moderation check. An active playful
        // memory also checks deterministic routes so an apology or stop request
        // can clear that state immediately.
        if (isSendable(message.channel)) await message.channel.sendTyping();
        if (!alreadyModerated && await moderateMentionedMessage(message, openai, aiResponseLang)) return;
        if (compactWritingRequest) {
          await replyWithCompactWritingHelp(message, userText, openai, aiResponseLang);
          return;
        }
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
        } else if (!chartContext && !multiIntent && await handlePublicTransportRequest(message, userText, aiResponseLang)) return;
        const ownerKnowledge = chartContext
          ? { handled: false, preferenceGuidance: "" }
          : await tryOwnerKnowledgeResponse(message, userText, route, Boolean(multiIntent), aiResponseLang, getBotUserId());
        if (ownerKnowledge.handled) return;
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
        if (multiIntent?.weatherQuery && !await authorizeTransport(message, aiResponseLang)) return;
        const webResults = research.results;
        if (research.immediateReply) {
          addToHistory(conversationKey(message), "assistant", research.immediateReply);
          await message.reply({ content: research.immediateReply, allowedMentions: { parse: [] } });
          return;
        }
        if (!chartContext && !research.correction && await replyWithLatestNews(message, userText, webResults, aiResponseLang)) {
          void offerConversationReminder(message, userText, aiResponseLang);
          rememberConversationTurn(message, userText, openai);
          return;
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
          playfulProvocation: wasPlayfullyProvoked(message),
          reportedBotInsult,
          evidence: webResults, correction: research.correction, responseLanguage: aiResponseLang,
          verifiedFacts: timeContext ? [timeContext] : [],
          messages,
        });
        if (response.intentionallySilent) return;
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
        }, reportedTargetId ?? undefined, chartContext ?? undefined);
        void offerConversationReminder(message, userText, aiResponseLang);
        rememberConversationTurn(message, userText, openai, false, reply);
        void maybeAskMainAssistantCreatorPrivately(message, userText, reply, openai, aiResponseLang);
        rememberCollectiveTurn(message, userText, openai, botId);
        // Also speak in voice if bot is connected
        if (message.guildId && isInVoice(message.guildId)) {
          const botName = client.user?.username;
          speakText(message.guildId, reply, aiResponseLang, botName).catch(() => null);
        }
      } catch (err) {
        logger.error({ err }, "Mention AI error");
        await reportAiQuestionFailure(message, err, aiResponseLang, "groq");
      }
      return;
    }

    // --- Echo processing (runs before prefix check) ---
    await processEchoMessage(message, client.user?.id ?? "").catch(() => null);

    // --- Blindtest hard-mode answer capture ---
    if (message.guildId && !content.startsWith(guildPrefix)) {
      const handled = await handleBlindtestMessage(message).catch(() => false);
      if (handled) return;
    }

    // --- DJ pending "Add Track" listener ---
    if (message.guildId && hasDjPendingAdd(message.guildId, message.author.id)) {
      consumeDjPendingAdd(message.guildId, message.author.id);
      const query = content.trim();
      if (query) {
        await searchAndQueue(message, query);
        // Refresh the DJ console embed if we can find a recent one
      }
      return;
    }

    // --- Prefix commands ---
    if (!content.startsWith(guildPrefix)) return;

    const args = content.slice(guildPrefix.length).trim().split(/\s+/);
    const command = args.shift()?.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

    // ── Full-block gate (levels 3 & 4) ────────────────────────────────────────
    // Admins can always use !unblock (including on themselves)
    {
      const isAdmin =
        message.member?.permissions.has(PermissionFlagsBits.Administrator) ||
        message.member?.permissions.has(PermissionFlagsBits.ManageGuild);

      const blockStatus = checkCommandBlock(message.author.id);

      if (blockStatus.blocked && !(isAdmin && command === "unblock")) {
        await sendBlockedMessage(message, blockStatus, guildPrefix);
        return;
      }
    }

    try {
      if (command === "custom") {
        await handleCustomCommandManagement(message, args);
        return;
      }
      if (command === "admin" || command === "panel") {
        await openOwnerPanel(message, client);
        return;
      }
      if (command === "server" || command === "serveur") {
        await handleServerAdminDmCommand(message, client, args);
        return;
      }
      if (command && isCivicCommand(command)) {
        await handleCivicCommand(message, command, args, responseLang);
        return;
      }
      if (command === "trajet" || command === "itineraire") {
        await handleJourneyCommand(message, args, responseLang);
        return;
      }
      if (command === "favoris" || command === "favorites") {
        await handleTransportFavoritesCommand(message, responseLang, guildPrefix);
        return;
      }
      if (command === "meteo" || command === "weather") {
        await handleWeatherCommand(message, args, responseLang);
        return;
      }
      if (command === "bus" || command === "metro" || command === "transport" || command === "transports" || command === "tram" || command === "train") {
        const mode = command === "metro" ? "metro" : command === "tram" ? "tram" : command === "train" ? "rail" : command === "bus" ? "bus" : null;
        await handleTransportCommand(message, args, responseLang, guildPrefix, mode);
        return;
      }

      if (isTranslationCommand(command)) {
        await handleTranslationCommand(message, command, args, responseLang);
        return;
      }
      if (isMemeCommand(command)) {
        await handleMemeCommand(message, args, responseLang);
        return;
      }

      if (isDataExportCommand(command)) {
        await handleDataExportCommand(message, command, args, responseLang, guildPrefix);
        return;
      }

      if (command === "tech" || command === "technician") {
        await handleAdminMessageCommand(message, command, args, guildPrefix, responseLang);
        return;
      }

      if (isMessageAiCommand(command)) {
        const handled = await runModuleWithFallback(
          message,
          "ai",
          () => handleMessageAiCommand({
            message,
            command,
            args,
            responseLang,
            guildPrefix,
            openai,
            client,
            client2,
            answerAiQuestion,
          }),
          async () => {
            await message.reply(moduleFallbackMessage("ai", responseLang));
            return true;
          },
          moduleDependencyForCommand(command, args),
        );
        if (handled) return;
      }

      if (isGameMessageCommand(command)) {
        const handled = await runModuleWithFallback(
          message,
          "games",
          () => handleGameMessageCommand(message, command, args, openai, responseLang, getPrefix(message.guildId)),
          async () => {
            await message.reply(moduleFallbackMessage("games", responseLang));
            return true;
          },
          moduleDependencyForCommand(command, args),
        );
        if (handled) return;
      }

      if (isAdminMessageCommand(command)) {
        const handled = await runModuleWithFallback(
          message,
          "admin",
          () => handleAdminMessageCommand(message, command, args, guildPrefix, responseLang),
          async () => {
            await message.reply(moduleFallbackMessage("admin", responseLang));
            return true;
          },
        );
        if (handled) return;
      }

      switch (command) {

        // ── General ─────────────────────────────────────────────────────────────
        case "say": {
          const text = args.join(" ");
          if (!text) {
            await message.reply("❓ Tell me what to say! e.g. `!say Hello everyone`");
          } else {
            // Delete silently — bot may lack MANAGE_MESSAGES permission
            await message.delete().catch(() => null);
            if (isSendable(message.channel)) await message.channel.send(text);
          }
          break;
        }

        case "bonjour":
        case "salut":
        case "hello":
        case "hi": {
          await message.reply(directGreeting(message, responseLang));
          break;
        }

        // ── Fun ──────────────────────────────────────────────────────────────────
        case "compliment": {
          const lang = args[0] ? parseLanguage(args[0]) : responseLang;
          const list = lang === "fr" ? COMPLIMENTS_FR : lang === "es" ? COMPLIMENTS_ES : lang === "de" ? COMPLIMENTS_DE : lang === "pt" ? COMPLIMENTS_PT : lang === "it" ? COMPLIMENTS_IT : lang === "ja" ? COMPLIMENTS_JA : lang === "nl" ? COMPLIMENTS_NL : lang === "ru" ? COMPLIMENTS_RU : lang === "pl" ? COMPLIMENTS_PL : lang === "tr" ? COMPLIMENTS_TR : COMPLIMENTS;
          await message.reply(`${message.author.displayName}, ${getRandom(list)}`);
          break;
        }

        case "joke": {
          const lang = args[0] ? parseLanguage(args[0]) : responseLang;
          const list = lang === "fr" ? JOKES_FR : lang === "es" ? JOKES_ES : lang === "de" ? JOKES_DE : lang === "pt" ? JOKES_PT : lang === "it" ? JOKES_IT : lang === "ja" ? JOKES_JA : lang === "nl" ? JOKES_NL : lang === "ru" ? JOKES_RU : lang === "pl" ? JOKES_PL : lang === "tr" ? JOKES_TR : JOKES;
          await message.reply(getRandom(list));
          break;
        }

        case "encouragement":
        case "cheer": {
          const lang = args[0] ? parseLanguage(args[0]) : responseLang;
          const list = lang === "fr" ? ENCOURAGEMENTS_FR : lang === "es" ? ENCOURAGEMENTS_ES : lang === "de" ? ENCOURAGEMENTS_DE : lang === "pt" ? ENCOURAGEMENTS_PT : lang === "it" ? ENCOURAGEMENTS_IT : lang === "ja" ? ENCOURAGEMENTS_JA : lang === "nl" ? ENCOURAGEMENTS_NL : lang === "ru" ? ENCOURAGEMENTS_RU : lang === "pl" ? ENCOURAGEMENTS_PL : lang === "tr" ? ENCOURAGEMENTS_TR : ENCOURAGEMENTS;
          await message.reply(`${message.author.displayName}, ${getRandom(list)}`);
          break;
        }

        case "hug": {
          const lang = args[0] ? parseLanguage(args[0]) : responseLang;
          const list = lang === "fr" ? HUGS_FR : lang === "es" ? HUGS_ES : lang === "de" ? HUGS_DE : lang === "pt" ? HUGS_PT : lang === "it" ? HUGS_IT : lang === "ja" ? HUGS_JA : lang === "nl" ? HUGS_NL : lang === "ru" ? HUGS_RU : lang === "pl" ? HUGS_PL : lang === "tr" ? HUGS_TR : HUGS;
          await message.reply(`${message.author.displayName}, ${getRandom(list)}`);
          break;
        }

        case "8ball": {
          const firstArgIsLanguage = args[0] ? isValidUserLang(args[0].toLowerCase()) : false;
          const lang = firstArgIsLanguage ? parseLanguage(args.shift()) : responseLang;
          const question = args.join(" ");
          if (!question) {
            await message.reply(botText(responseLang, "eightBallPrompt", guildPrefix));
          } else {
            const answers = lang === "fr" ? EIGHT_BALL_RESPONSES_FR : lang === "es" ? EIGHT_BALL_RESPONSES_ES : lang === "de" ? EIGHT_BALL_RESPONSES_DE : lang === "pt" ? EIGHT_BALL_RESPONSES_PT : lang === "it" ? EIGHT_BALL_RESPONSES_IT : lang === "ja" ? EIGHT_BALL_RESPONSES_JA : lang === "nl" ? EIGHT_BALL_RESPONSES_NL : lang === "ru" ? EIGHT_BALL_RESPONSES_RU : lang === "pl" ? EIGHT_BALL_RESPONSES_PL : lang === "tr" ? EIGHT_BALL_RESPONSES_TR : EIGHT_BALL_RESPONSES;
            await message.reply(`${botText(lang, "eightBallQuestion", question)}\n${botText(lang, "eightBallAnswer", getRandom(answers))}`);
          }
          break;
        }

        case "dice":
        case "roll": {
          const faces = parseInt(args[0] ?? "6");
          const nb = isNaN(faces) || faces < 2 ? 6 : Math.min(faces, 1000);
          const result = Math.floor(Math.random() * nb) + 1;
          await message.reply(botText(responseLang, "diceResult", String(nb), String(result)));
          break;
        }

        case "food":
        case "aliment":
        case "produit": {
          await handleFood(message, args, openai);
          break;
        }

        case "rate": {
          // !rate food <product> → food rate
          if (args[0]?.toLowerCase() === "food") {
            args.shift();
            await handleFoodRate(message, args, openai);
          } else {
            await message.reply(`❓ Try \`${guildPrefix}rate food <product>\` to rate a food product!`);
          }
          break;
        }

        case "logo": {
          const logoSub = args[0]?.toLowerCase();
          const logoArg = args[1]?.toLowerCase();

          const requirePerm = () => {
            if (!message.member?.permissions.has(PermissionFlagsBits.ManageGuild)) {
              message.reply("🔒 You need **Manage Server** permission to use this command.").catch(() => null);
              return false;
            }
            return true;
          };

          if (logoSub === "stats") {
            const s = getStoreStats();
            const bar = (n: number, total: number) => {
              const pct = total > 0 ? Math.round((n / total) * 10) : 0;
              return "█".repeat(pct) + "░".repeat(10 - pct);
            };
            const embed = new EmbedBuilder()
              .setTitle("🏷️ Logo Brand Store — Stats")
              .setColor(0x5865f2)
              .addFields(
                { name: "Total brands",  value: `**${s.total}**`, inline: true },
                { name: "Tested",        value: `**${s.tested}** / ${s.total}`, inline: true },
                { name: "Untested",      value: `**${s.untested}**`, inline: true },
                { name: "✅ Approved",   value: `**${s.approved}**\n${bar(s.approved, s.total)}`, inline: true },
                { name: "📝 Text logos", value: `**${s.textLogos}** (excluded by OCR)`, inline: true },
                { name: "❌ Invalid",    value: `**${s.invalid}** (no image on logo.dev)`, inline: true },
              )
              .setFooter({ text: "Use !logo test start to test untested brands • !logo test all to re-test everything" });
            await message.reply({ embeds: [embed] });

          } else if (logoSub === "test") {
            if (!requirePerm()) break;

            if (logoArg === "status") {
              const p = getTestingProgress();
              if (!p.running && p.total === 0) {
                await message.reply("💤 No test job has been run yet. Use `!logo test start` to begin.");
              } else {
                const pct = p.total > 0 ? Math.round((p.done / p.total) * 100) : 0;
                const bar = "█".repeat(Math.round(pct / 10)) + "░".repeat(10 - Math.round(pct / 10));
                await message.reply(
                  `🔬 **Logo test${p.running ? " in progress" : " — last run"}**\n` +
                  `Progress: \`${bar}\` **${pct}%** (${p.done}/${p.total})\n` +
                  `✅ Approved: **${p.approved}**  •  📝 Text logos: **${p.textLogos}**  •  ❌ Invalid: **${p.invalid}**`,
                );
              }

            } else if (logoArg === "start" || logoArg === "all") {
              if (isTestingRunning()) {
                const p = getTestingProgress();
                const pct = p.total > 0 ? Math.round((p.done / p.total) * 100) : 0;
                const bar = "█".repeat(Math.round(pct / 10)) + "░".repeat(10 - Math.round(pct / 10));
                await message.reply(`⏳ A test job is already running — \`${bar}\` **${pct}%** (${p.done}/${p.total})`);
                break;
              }
              const token = process.env["LOGO_DEV_PUBLIC_KEY"] ?? process.env["LOGO_DEV_TOKEN"] ?? "";
              const retestAll = logoArg === "all";
              startLogoTestingJob(token, retestAll);
              const s = getStoreStats();
              const toTest = retestAll ? s.total : s.untested;

              const buildTestContent = (): string => {
                const p = getTestingProgress();
                const pct = p.total > 0 ? Math.round((p.done / p.total) * 100) : 0;
                const filled = Math.round(pct / 10);
                const bar = "█".repeat(filled) + "░".repeat(10 - filled);
                if (!p.running && p.total > 0) {
                  return (
                    `✅ **Logo test complete!**\n` +
                    `\`${bar}\` **100%** (${p.total}/${p.total})\n` +
                    `✅ Approved: **${p.approved}**  •  📝 Text logos: **${p.textLogos}**  •  ❌ Invalid: **${p.invalid}**`
                  );
                }
                return (
                  `🔬 **Logo test in progress…** *(${toTest} brand${toTest !== 1 ? "s" : ""}${retestAll ? " — re-testing all" : ""})*\n` +
                  `\`${bar}\` **${pct}%** (${p.done}/${p.total})\n` +
                  `✅ Approved: **${p.approved}**  •  📝 Text logos: **${p.textLogos}**  •  ❌ Invalid: **${p.invalid}**`
                );
              };

              const liveMsg = await message.reply(buildTestContent());
              const liveInterval = setInterval(async () => {
                try {
                  await liveMsg.edit(buildTestContent());
                  if (!isTestingRunning()) clearInterval(liveInterval);
                } catch {
                  clearInterval(liveInterval);
                }
              }, 5_000);

            } else {
              await message.reply(
                "**!logo test** subcommands:\n" +
                "`!logo test start` — test untested brands\n" +
                "`!logo test all` — re-test ALL brands\n" +
                "`!logo test status` — show progress",
              );
            }

          } else if (logoSub === "approve" && args[1]) {
            if (!requirePerm()) break;
            const domain = args[1];
            const ok = await setBrandApproval(domain, true, false);
            await message.reply(ok ? `✅ **${domain}** marked as approved.` : `❌ Brand \`${domain}\` not found in the store.`);

          } else if ((logoSub === "exclude" || logoSub === "ban") && args[1]) {
            if (!requirePerm()) break;
            const domain = args[1];
            const ok = await setBrandApproval(domain, false, true);
            await message.reply(ok ? `🚫 **${domain}** manually excluded from the game.` : `❌ Brand \`${domain}\` not found in the store.`);

          } else if ((logoSub === "include" || logoSub === "unban") && args[1]) {
            if (!requirePerm()) break;
            const domain = args[1];
            const ok = await setBrandApproval(domain, true, false);
            await message.reply(ok ? `✅ **${domain}** re-included in the game.` : `❌ Brand \`${domain}\` not found in the store.`);

          } else if (logoSub === "add" && args[1] && args[2]) {
            if (!requirePerm()) break;
            // !logo add <domain> <name> [tier:1|2|3] [category] [country] [hint...]
            const domain  = args[1]!;
            const name    = args[2]!;
            const tierRaw = Number(args[3] ?? "2");
            const tier: 1 | 2 | 3 = (tierRaw === 1 || tierRaw === 3) ? tierRaw : 2;
            const category = args[4] ?? "Brand";
            const country  = args[5] ?? "🌍";
            const hints    = args.slice(6);
            const result   = await addBrandToStore({ domain, name, tier, category, country, hints: hints.length ? hints : [] });
            if (result.ok) {
              const s = getStoreStats();
              await message.reply(
                `✅ **${name}** (\`${domain}\`) added to the store — tier **${tier}**, auto-approved.\n` +
                `Store now has **${s.total}** brand${s.total !== 1 ? "s" : ""} (${s.approved} approved).\n` +
                `💡 Run \`!logo test start\` to OCR-test the new brand.`,
              );
            } else {
              await message.reply(`❌ ${result.reason}`);
            }

          } else if ((logoSub === "remove" || logoSub === "delete") && args[1]) {
            if (!requirePerm()) break;
            const domain = args[1]!;
            const ok = await removeBrandFromStore(domain);
            await message.reply(ok
              ? `🗑️ **${domain}** removed from the store.`
              : `❌ Brand \`${domain}\` not found in the store.`);

          } else if (logoSub === "bulkload") {
            if (!requirePerm()) break;
            const { BULK_DOMAINS } = await import("./logo-domains-bulk.js");
            const { bulkSeedFromDomainList } = await import("./logo-brand-store.js");
            const statusMsg = await message.reply(`⏳ Loading **${BULK_DOMAINS.length}** domains into the store…`);
            const result = await bulkSeedFromDomainList(BULK_DOMAINS);
            const s = getStoreStats();
            await statusMsg.edit(
              `✅ Bulk load complete!\n` +
              `**${result.added}** new brands added · **${result.skipped}** already in store\n` +
              `Store now has **${s.total}** brands total.\n` +
              `💡 Run \`!logo test start\` to OCR-validate all untested entries.`,
            );

          } else {
            const embed = new EmbedBuilder()
              .setTitle("🏷️ Logo Brand Store — Admin")
              .setColor(0x5865f2)
              .addFields(
                {
                  name: "📊 Info",
                  value:
                    "`!logo stats` — database statistics",
                },
                {
                  name: "➕ Add / Remove",
                  value:
                    "`!logo add <domain> <name> [tier] [category] [country] [hint…]`\n" +
                    "  → e.g. `!logo add zara.com Zara 2 Fashion 🇪🇸`\n" +
                    "`!logo remove <domain>` — remove a brand",
                },
                {
                  name: "📦 Bulk Load",
                  value:
                    "`!logo bulkload` — import ~1 200 domains from the built-in list",
                },
                {
                  name: "🔬 OCR Testing",
                  value:
                    "`!logo test start` — test untested brands (image + OCR)\n" +
                    "`!logo test all` — re-test all brands\n" +
                    "`!logo test status` — current test progress",
                },
                {
                  name: "✅ Approval",
                  value:
                    "`!logo approve <domain>` — manually approve a brand\n" +
                    "`!logo exclude <domain>` — manually exclude a brand\n" +
                    "`!logo include <domain>` — re-include a brand",
                },
              )
              .setFooter({ text: "Manage Server permission required for all commands" });
            await message.reply({ embeds: [embed] });
          }
          break;
        }

        // ── Music — Suno AI ───────────────────────────────────────────────────────
        case "music": {
          const sub = args.shift()?.toLowerCase();

          if (sub === "generator") {
            const prompt = args.join(" ").trim();
            if (!prompt) { await message.reply("❌ Give me a prompt! e.g. `!music generator lo-fi hip hop beats chill`"); break; }
            if (!process.env["SUNO_API_KEY"]) { await message.reply("❌ Music generation is not configured. Ask a moderator to set it up — use `!mode d'emploi` for instructions."); break; }
            await runModuleWithFallback(
              message,
              "music",
              () => generateMusicTrack(message, prompt),
              async () => {
                await message.reply(moduleFallbackMessage("music", responseLang));
                return false;
              },
              process.env["SUNO_API_KEY"] ? "suno" : undefined,
            );

          } else if (sub === "prompt") {
            const embed = new EmbedBuilder()
              .setColor(0x5865f2)
              .setTitle("💡 Music Prompt Examples")
              .setDescription("Copy a prompt and use it with `!music generator <prompt>`\n\u200b");
            for (const { category, prompt } of MUSIC_PROMPT_EXAMPLES) embed.addFields({ name: category, value: `\`${prompt}\`` });
            embed.setFooter({ text: "💡 Tip: combine multiple styles for unique results!" });
            await message.reply({ embeds: [embed] });

          } else {
            await message.reply(commandSuggestText(
              responseLang,
              "unknownSubcommand",
              `${guildPrefix}music generator <prompt>`,
              `${guildPrefix}music prompt`,
            ));
          }
          break;
        }

        // ── !generator music <prompt> — alias for !music generator ───────────────
        case "generator": {
          const genSub = args.shift()?.toLowerCase();
          if (genSub !== "music") {
            await message.reply(commandSuggestText(responseLang, "generatorHint", `${guildPrefix}generator music <prompt>`));
            break;
          }
          const genPrompt = args.join(" ").trim();
          if (!genPrompt) {
            await message.reply(commandSuggestText(responseLang, "promptRequired", `${guildPrefix}generator music lo-fi hip hop beats chill`));
            break;
          }
          if (!process.env["SUNO_API_KEY"]) {
            await message.reply(commandSuggestText(responseLang, "musicNotConfigured", `${guildPrefix}guide`));
            break;
          }

          await runModuleWithFallback(
            message,
            "music",
            () => generateMusicTrack(message, genPrompt, "generator music"),
            async () => {
              await message.reply(moduleFallbackMessage("music", responseLang));
              return false;
            },
            process.env["SUNO_API_KEY"] ? "suno" : undefined,
          );
          break;
        }

        case "balance": {
          await runModuleWithFallback(
            message,
            "music",
            () => handleSunoBalanceCommand(message),
            async () => {
              await message.reply(moduleFallbackMessage("music", responseLang));
              return false;
            },
            process.env["SUNO_API_KEY"] ? "suno" : undefined,
          );
          break;
        }

        // ── Setup guide (API keys) — multiple command aliases ────────────────────
        case "setup":
        case "instruction":
        case "guide":
        case "guia":
        case "guía": {
          await sendSetupGuide(message, responseLang);
          break;
        }

        case "mode": {
          const modeRest = args.join(" ").toLowerCase().replace(/['\u2019\u02BC]/g, "'");
          const setupWords = ["emploi", "help", "setup", "guide", "ayuda", "hilfe", "ajuda", "aiuto", "ヘルプ", "hulp", "помощь", "pomoc", "yardım"];
          if (!setupWords.some((word) => modeRest.includes(word))) {
            await message.reply(commandSuggestText(responseLang, "modeHint", `${guildPrefix}guide`));
            break;
          }
          await sendSetupGuide(message, responseLang);
          break;
        }

        // ── Status (owner only) ──────────────────────────────────────────────────
        case "status": {
          if (!isBotOwner(message.author.id)) {
            await message.reply("🔒 Owner-only command.");
            break;
          }
          const mongoOk  = isMongoConnected();
          const groqOk   = !!process.env["GROQ_API_KEY"];
          const sunoOk   = !!process.env["SUNO_API_KEY"];
          const imageProviders = configuredImageProviders();
          const token2Ok = !!process.env["DISCORD_TOKEN_2"];
          const guilds   = client.guilds.cache.size;
          const users    = client.guilds.cache.reduce((acc, g) => acc + g.memberCount, 0);
          const uptime   = process.uptime();
          const uh = Math.floor(uptime / 3600);
          const um = Math.floor((uptime % 3600) / 60);
          const us = Math.floor(uptime % 60);
          const uptimeStr = `${uh}h ${um}m ${us}s`;
          const mem    = process.memoryUsage();
          const memMb  = Math.round(mem.rss / 1024 / 1024);
          const memMax = Math.round(os.totalmem() / 1024 / 1024);

          // MongoDB storage stats
          const MONGO_LIMIT_MB = 512;
          const dbSt = await getDbStats();
          let mongoValue: string;
          if (!mongoOk) {
            mongoValue = "⚠️ Fallback JSON";
          } else if (!dbSt) {
            mongoValue = "✅ Connecté";
          } else {
            const usedMb = (dbSt.storageSize / 1024 / 1024).toFixed(1);
            const pct    = Math.min((dbSt.storageSize / (MONGO_LIMIT_MB * 1024 * 1024)) * 100, 100);
            const filled = Math.round(pct / 10);
            const bar    = `\`${"█".repeat(filled)}${"░".repeat(10 - filled)}\``;
            mongoValue   = `✅ ${usedMb} MB / ${MONGO_LIMIT_MB} MB\n${bar} **${pct.toFixed(1)}%**\n${dbSt.objects} docs • ${dbSt.collections} collections`;
          }

          // Groq call count
          const groqCalls = getGroqCallCount();
          const groqValue = groqOk
            ? `✅ Active\n**${groqCalls}** appel${groqCalls !== 1 ? "s" : ""} cette session`
            : "❌ Désactivée";

          // RAM bar
          const ramPct    = Math.min(Math.round((memMb / memMax) * 100), 100);
          const ramFilled = Math.round(ramPct / 10);
          const ramBar    = `\`${"█".repeat(ramFilled)}${"░".repeat(10 - ramFilled)}\``;
          const ramValue  = `${memMb} MB / ${memMax} MB\n${ramBar} **${ramPct}%**`;

          const SP = { name: "\u200b", value: "\u200b", inline: true }; // 2-col spacer

          const embed = new EmbedBuilder()
            .setTitle("🤖 Bot Status")
            .setColor(mongoOk ? 0x57f287 : 0xfee75c)
            .addFields(
              { name: "🗄️ MongoDB",       value: mongoValue,                                  inline: true },
              { name: "🧠 Groq IA",        value: groqValue,                                   inline: true },
              SP,
              { name: "🎵 Suno",           value: sunoOk   ? "✅ Active" : "❌ Désactivée",   inline: true },
              { name: "🖼️ Images", value: imageProviders.length ? `✅ ${imageProviders.join(" → ")}` : "❌ Désactivée", inline: true },
              SP,
              { name: "⚔️ AI Battle",      value: token2Ok ? "✅ Active" : "❌ Désactivée",   inline: true },
              { name: "🏠 Serveurs",        value: `**${guilds}** serveur${guilds !== 1 ? "s" : ""}\n${users} membres`,  inline: true },
              SP,
              { name: "⏱️ Uptime",          value: uptimeStr,                                  inline: true },
              { name: "💾 RAM",             value: ramValue,                                   inline: true },
              SP,
            )
            .setTimestamp();
          await message.reply({ embeds: [embed] });
          break;
        }

        // ── YouTube cookie/stream test (owner only) ──────────────────────────────
        case "artist": {
          const isArtistAdmin =
            isBotOwner(message.author.id) ||
            message.member?.permissions.has(PermissionFlagsBits.ManageGuild);
          if (!isArtistAdmin) {
            await message.reply("🔒 Only admins can manage the artist list.");
            break;
          }
          const subCmd = args[0]?.toLowerCase();
          const artistName = args.slice(1).join(" ").trim();

          if (subCmd === "add") {
            if (!artistName) { await message.reply("❓ Usage: `!artist add <name>`"); break; }
            await saveArtist(artistName);
            await message.reply(`✅ **${artistName}** added to the artist list. \`!${artistName.toLowerCase()}\` now works.`);
          } else if (subCmd === "remove" || subCmd === "delete") {
            if (!artistName) { await message.reply("❓ Usage: `!artist remove <name>`"); break; }
            const removed = await removeArtist(artistName);
            await message.reply(removed
              ? `🗑️ **${artistName}** removed from the artist list.`
              : `❓ **${artistName}** was not in the list.`);
          } else if (subCmd === "list" || !subCmd) {
            const all = listArtists();
            if (all.length === 0) {
              await message.reply("📋 No artists registered yet. Use `!artist add <name>` to add one.");
            } else {
              const chunks: string[] = [];
              let chunk = "";
              for (const name of all) {
                const line = `• ${name}\n`;
                if (chunk.length + line.length > 1800) { chunks.push(chunk); chunk = ""; }
                chunk += line;
              }
              if (chunk) chunks.push(chunk);
              await message.reply(`📋 **Registered artists (${all.length}):**\n${chunks[0]}`);
              if (message.channel.isSendable()) {
                for (let i = 1; i < chunks.length; i++) await message.channel.send(chunks[i]!);
              }
            }
          } else {
            await message.reply("❓ Usage:\n`!artist add <name>` — register an artist\n`!artist remove <name>` — unregister\n`!artist list` — show all");
          }
          break;
        }

        case "yt-test":
        case "yttest": {
          if (!isBotOwner(message.author.id)) {
            await message.reply("🔒 Owner-only command.");
            break;
          }

          const statusMsg = await message.reply("🔍 Testing YouTube…");

          // 1. Cookie file status
          const ytCookiesRaw = process.env["YT_COOKIES"] ?? "";
          const cookieSet = ytCookiesRaw.length > 0;
          let cookieEntries = 0;
          if (cookieSet) {
            try {
              const { readFileSync, existsSync } = await import("fs");
              const cookiePath = "/tmp/yt-cookies.txt";
              if (existsSync(cookiePath)) {
                const content = readFileSync(cookiePath, "utf8");
                cookieEntries = content.split("\n").filter(l => l.trim() && !l.startsWith("#")).length;
              }
            } catch { /* ignore */ }
          }

          // 2. Live yt-dlp test on a short public video (Rick Astley — 3:32)
          const testUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
          let ytResult = "⏳ test…";
          let ytError = "";
          try {
            const { execFile } = await import("child_process");
            const { promisify } = await import("util");
            const exec = promisify(execFile);
            const { existsSync } = await import("fs");
            const homeBin = `${process.env["HOME"] ?? "/home/runner"}/.local/bin/yt-dlp`;
            const bin = existsSync(homeBin) ? homeBin : "yt-dlp";
            const cookieArgs = cookieEntries > 0 ? ["--cookies", "/tmp/yt-cookies.txt"] : [];
            const { stdout } = await exec(
              bin,
              [
                "--print", "%(title)s",
                "--no-playlist",
                "--no-check-formats",
                "--extractor-args=youtube:player_client=android;formats=missing_pot",
                ...cookieArgs,
                testUrl,
              ],
              { timeout: 25_000, maxBuffer: 256 * 1024 },
            );
            ytResult = `✅ \`${stdout.trim().slice(0, 60)}\``;
          } catch (err) {
            const msg = String((err as { stderr?: string })?.stderr ?? err);
            ytResult = "❌ Échec";
            ytError = msg.slice(0, 200);
          }

          const embed = new EmbedBuilder()
            .setTitle("🧪 Diagnostic YouTube")
            .setColor(ytResult.startsWith("✅") ? 0x57f287 : 0xed4245)
            .addFields(
              {
                name: "🍪 Cookies",
                value: cookieSet
                  ? (cookieEntries > 0 ? `✅ ${cookieEntries} entrées chargées` : "⚠️ Secret défini mais 0 entrées — les sauts de ligne sont perdus à la saisie. Encode en base64 avant de coller.")
                  : "❌ `YT_COOKIES` non défini",
                inline: false,
              },
              { name: "▶️ Lecture test", value: ytResult, inline: false },
              ...(ytError ? [{ name: "⚠️ Erreur yt-dlp", value: `\`\`\`${ytError}\`\`\``, inline: false }] : []),
            )
            .setFooter({ text: "Client utilisé : android+formats=missing_pot • Vidéo test : Rick Astley" });

          await statusMsg.edit({ content: "", embeds: [embed] });
          break;
        }

        // ── Animation test ───────────────────────────────────────────────────────
        case "animation": {
          if (args[0]?.toLowerCase() === "test") {
            await handleAnimationTest(message);
          } else {
            await message.reply(`🎩 Unknown sub-command. Usage: \`${guildPrefix}animation test\``);
          }
          break;
        }

        // ── Voice ────────────────────────────────────────────────────────────────
        case "join": {
          await joinVoice(message);
          break;
        }

        case "leave": {
          await leaveVoice(message);
          break;
        }

        case "voice": {
          await handleVoiceCommand(message, args);
          break;
        }

        case "subtitles": {
          await toggleSubtitles(message);
          break;
        }

        // ── DJ Console ──────────────────────────────────────────────────────────
        case "dj": {
          await openDjConsole(message);
          break;
        }

        // ── Soundboard ──────────────────────────────────────────────────────────
        case "soundboard":
        case "sb": {
          const guildId = message.guildId;
          const sbSub = args[0]?.toLowerCase();

          // !sb add <emoji> <name> <search query...>
          if (sbSub === "add") {
            if (!guildId) { await message.reply("❌ Server only."); break; }
            const emoji = args[1];
            const name  = args[2];
            const query = args.slice(3).join(" ");
            if (!emoji || !name || !query) {
              await message.reply(
                "❌ Usage: `!sb add <emoji> <name> <YouTube search>`\n" +
                "Example: `!sb add 🐱 Meow cat meow sound effect`"
              );
              break;
            }
            const padId = name.toLowerCase().replace(/[^a-z0-9]/g, "_");
            const pad: SoundPad = { id: padId, emoji, label: name, query, style: 1 /* Primary/blue */ };
            const added = await addCustomSound(guildId, pad);
            if (!added) {
              const existing = getCustomSounds(guildId);
              await message.reply(
                existing.length >= 5
                  ? `❌ Max 5 custom sounds per server. Remove one with \`!sb remove <name>\` first.`
                  : `❌ A sound with that name already exists.`
              );
              break;
            }
            await message.reply({
              embeds: [buildSoundboardEmbed(guildId, `✅ **${name}** ${emoji} added to your soundboard!`)],
              components: buildSoundboardRows(guildId),
            });
            break;
          }

          // !sb remove <name>
          if (sbSub === "remove" || sbSub === "delete") {
            if (!guildId) { await message.reply("❌ Server only."); break; }
            const name = args.slice(1).join(" ");
            if (!name) { await message.reply("❌ Usage: `!sb remove <name>`"); break; }
            const padId = name.toLowerCase().replace(/[^a-z0-9]/g, "_");
            const removed = await removeCustomSound(guildId, padId);
            if (!removed) {
              await message.reply(`❌ No custom sound named **${name}** found. Use \`!sb list\` to see your sounds.`);
              break;
            }
            await message.reply(`✅ **${name}** removed from your soundboard.`);
            break;
          }

          // !sb list
          if (sbSub === "list") {
            if (!guildId) { await message.reply("❌ Server only."); break; }
            const custom = getCustomSounds(guildId);
            if (custom.length === 0) {
              await message.reply("📭 No custom sounds yet. Add one with `!sb add <emoji> <name> <YouTube search>`.");
            } else {
              const list = custom.map((p, i) => `${i + 1}. ${p.emoji} **${p.label}** — \`${p.query}\``).join("\n");
              await message.reply(`🎵 **Custom sounds (${custom.length}/5):**\n${list}\n\nRemove with \`!sb remove <name>\`.`);
            }
            break;
          }

          // !sb (no sub-command → open soundboard)
          await openSoundboard(message);
          break;
        }

        // ── Radio ────────────────────────────────────────────────────────────────
        case "radio": {
          const sub = args[0]?.toLowerCase();

          if (!sub || sub === "list" || sub === "liste" || sub === "search" || sub === "recherche" || sub === "fr" || sub === "es" || sub === "en") {
            let page = langToPage((sub === "fr" || sub === "es" || sub === "en") ? sub : args[1]?.toLowerCase()) as 1 | 2 | 3;
            const radioMsg = await message.reply({ embeds: [buildRadioListEmbed(page)] });
            await radioMsg.react("⬅️").catch(() => null);
            await radioMsg.react("➡️").catch(() => null);
            const collector = radioMsg.createReactionCollector({
              filter: (r, u) => ["⬅️", "➡️"].includes(r.emoji.name ?? "") && !u.bot && u.id === message.author.id,
              idle: 30 * 60 * 1000,
            });
            collector.on("collect", async (reaction, user) => {
              if (reaction.emoji.name === "➡️") page = (page === 3 ? 1 : page + 1) as 1 | 2 | 3;
              if (reaction.emoji.name === "⬅️") page = (page === 1 ? 3 : page - 1) as 1 | 2 | 3;
              await radioMsg.edit({ embeds: [buildRadioListEmbed(page)] });
              await reaction.users.remove(user.id).catch(() => null);
            });
            break;
          }

          if (sub === "leave" || sub === "stop") {
            await stopRadio(message);
            break;
          }

          // ── !radio custom ──────────────────────────────────────────────────
          if (sub === "custom") {
            if (customStations.size === 0) {
              await message.reply(
                "📭 Aucune station personnalisée pour le moment.\n" +
                "Les admins peuvent en ajouter avec `!radio addurl <Nom> | <URL>`."
              );
              break;
            }
            const lines = Array.from(customStations.entries())
              .map(([k, s]) => `${s.emoji} \`${k}\` — **${s.name}** · *${s.genre}*`)
              .join("\n");
            const customEmbed = new EmbedBuilder()
              .setTitle("📻 Stations personnalisées")
              .setColor(0xf39c12)
              .setDescription(lines)
              .setFooter({ text: "!radio <clé> pour jouer · !radio remove <clé> pour supprimer (admin)" });
            await message.reply({ embeds: [customEmbed] });
            break;
          }

          // ── !radio remove <clé> ───────────────────────────────────────────
          if (sub === "remove") {
            const isAdminRemove = message.member?.permissions.has(PermissionFlagsBits.ManageGuild)
              || message.member?.permissions.has(PermissionFlagsBits.Administrator);
            if (!isAdminRemove) {
              await message.reply("❌ This command requires the **Manage Server** permission.");
              break;
            }
            const removeKey = args[1]?.toLowerCase();
            if (!removeKey) {
              await message.reply("❌ Format: `!radio remove <key>`\nExample: `!radio remove kbs2fm`");
              break;
            }
            if (removeKey in RADIO_STATIONS) {
              await message.reply("❌ Cannot remove a built-in station — only stations added via `!radio addurl` can be removed.");
              break;
            }
            const wasRemoved = await removeCustomRadio(removeKey);
            if (wasRemoved) {
              await message.reply(`✅ Station \`${removeKey}\` removed from custom stations.`);
            } else {
              await message.reply(`❌ Station \`${removeKey}\` not found in custom stations. Check with \`!radio custom\`.`);
            }
            break;
          }

          // ── !radio addurl <Nom> | <URL> ───────────────────────────────────
          if (sub === "addurl") {
            const isAdminAdd = message.member?.permissions.has(PermissionFlagsBits.ManageGuild)
              || message.member?.permissions.has(PermissionFlagsBits.Administrator);
            if (!isAdminAdd) {
              await message.reply(
                "❌ This command requires the **Manage Server** permission.\n" +
                "It allows you to add a custom radio station to `!radio`."
              );
              break;
            }

            // Parse: !radio addurl Nom Station | https://url
            const fullArg = args.slice(1).join(" ");
            const pipeIdx = fullArg.indexOf("|");
            let customName: string;
            let customUrl: string;

            if (pipeIdx > 0) {
              customName = fullArg.slice(0, pipeIdx).trim();
              customUrl  = fullArg.slice(pipeIdx + 1).trim();
            } else {
              // Try to find the URL in the args (starts with http)
              const urlArg = args.slice(1).find(a => a.startsWith("http"));
              if (urlArg) {
                customUrl  = urlArg;
                customName = args.slice(1).filter(a => a !== urlArg).join(" ").trim() || "Custom Radio";
              } else {
                await message.reply(
                  "❌ Format: `!radio addurl <Name> | <URL>`\n" +
                  "Example: `!radio addurl KBS World | https://stream.url.com/kbs`\n\n" +
                  "💡 For Korean radios: find the stream URL in your browser developer tools (Network tab → filter by `audio` or `media`) and paste it here."
                );
                break;
              }
            }

            if (!customUrl.startsWith("http")) {
              await message.reply("❌ L'URL doit commencer par `http://` ou `https://`.");
              break;
            }
            if (!customName) {
              await message.reply("❌ Le nom de la station ne peut pas être vide.");
              break;
            }

            // Generate a slug key from the name
            const customKey = customName.toLowerCase()
              .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
              .replace(/[^a-z0-9]/g, "")
              .slice(0, 20);
            if (!customKey) {
              await message.reply("❌ Le nom ne contient aucun caractère valide. Utilise des lettres ou chiffres.");
              break;
            }

            // Check for key conflict
            if (customKey in RADIO_STATIONS || customStations.has(customKey)) {
              await message.reply(
                `❌ La clé \`${customKey}\` (générée depuis le nom) est déjà utilisée.\n` +
                `Choisis un nom différent.`
              );
              break;
            }

            const testMsg = await message.reply(`⏳ Test de l'URL…`);

            try {
              // Quick connectivity test
              const testRes = await fetch(customUrl, {
                method: "HEAD",
                signal: AbortSignal.timeout(8000),
              }).catch(() =>
                fetch(customUrl, { signal: AbortSignal.timeout(10000) })
              );

              if (!testRes.ok && testRes.status !== 0) {
                await testMsg.edit(
                  `❌ The URL responded with \`HTTP ${testRes.status}\`. Make sure it is correct and accessible.`
                );
                break;
              }

              // Add to in-memory only first (so playRadio can find it)
              customStations.set(customKey, { name: customName, url: customUrl, emoji: "📻", genre: "Custom", lang: "fr" });

              await testMsg.edit(`✅ URL reachable! Connecting…`);

              // Play immediately
              await playRadio(message, customKey);

              // Ask admin whether to save permanently
              if (!message.channel.isSendable()) {
                await message.reply("❌ This channel does not support messages.");
                customStations.delete(customKey);
                break;
              }
              const saveMsg = await message.channel.send(
                `💾 Veux-tu ajouter **${customName}** (\`!radio ${customKey}\`) **en permanence** à la liste radio ?\n` +
                `✅ = Oui, sauvegarder pour tout le monde  ·  ❌ = Non, juste cette session`
              );
              await saveMsg.react("✅").catch(() => null);
              await saveMsg.react("❌").catch(() => null);

              const saveCollector = saveMsg.createReactionCollector({
                filter: (r, u) => ["✅", "❌"].includes(r.emoji.name ?? "") && !u.bot && u.id === message.author.id,
                time: 120_000,
                max: 1,
              });

              saveCollector.on("collect", async (reaction) => {
                if (reaction.emoji.name === "✅") {
                  await addCustomRadio(customKey, customName, customUrl, "📻", "Custom", "fr", message.author.id);
                  await saveMsg.edit(
                    `✅ **${customName}** sauvegardée ! Disponible pour tous avec \`!radio ${customKey}\`.\n` +
                    `Voir toutes les stations custom : \`!radio custom\` · Supprimer : \`!radio remove ${customKey}\``
                  );
                } else {
                  // Remove from in-memory (not saved to DB)
                  customStations.delete(customKey);
                  await saveMsg.edit(`👍 Station non sauvegardée. Elle était jouée pour cette session uniquement.`);
                }
              });

              saveCollector.on("end", (collected, reason) => {
                if (reason === "time" && collected.size === 0) {
                  // Auto-save after timeout? No, remove from memory silently.
                  customStations.delete(customKey);
                  saveMsg.edit(`⏰ Pas de réponse — station non sauvegardée.`).catch(() => null);
                }
              });

            } catch {
              customStations.delete(customKey);
              await testMsg.edit(
                `❌ Could not connect to the URL. Make sure it is accessible from the Internet.\n\n` +
                `💡 **Tip for Korean radios**: open the radio site in your browser, open developer tools (F12) → **Network** tab → filter by **Media** → start playback → copy the audio stream URL.`
              );
            }
            break;
          }

          // !radio <stationKey or multi-word name>
          await playRadio(message, args.join(" "));
          break;
        }

        // ── Radio shortcut !r ────────────────────────────────────────────────────
        case "r": {
          const sub = args[0]?.toLowerCase();
          if (!sub || sub === "list" || sub === "liste" || sub === "search" || sub === "recherche" || sub === "fr" || sub === "es" || sub === "en") {
            let page = langToPage((sub === "fr" || sub === "es" || sub === "en") ? sub : args[1]?.toLowerCase()) as 1 | 2 | 3;
            const radioMsg = await message.reply({ embeds: [buildRadioListEmbed(page)] });
            await radioMsg.react("⬅️").catch(() => null);
            await radioMsg.react("➡️").catch(() => null);
            const collector = radioMsg.createReactionCollector({
              filter: (rx, u) => ["⬅️", "➡️"].includes(rx.emoji.name ?? "") && !u.bot && u.id === message.author.id,
              idle: 30 * 60 * 1000,
            });
            collector.on("collect", async (reaction, user) => {
              if (reaction.emoji.name === "➡️") page = (page === 3 ? 1 : page + 1) as 1 | 2 | 3;
              if (reaction.emoji.name === "⬅️") page = (page === 1 ? 3 : page - 1) as 1 | 2 | 3;
              await radioMsg.edit({ embeds: [buildRadioListEmbed(page)] });
              await reaction.users.remove(user.id).catch(() => null);
            });
          } else if (sub === "leave" || sub === "stop") {
            await stopRadio(message);
          } else {
            await playRadio(message, args.join(" "));
          }
          break;
        }

        case "classic": {
          await playRadio(message, "classicfm");
          break;
        }

        // ── YouTube ──────────────────────────────────────────────────────────────
        case "youtube":
        case "yt":
        case "y":
        case "yb": {
          const sub = args[0]?.toLowerCase();
          if (sub === "search" || sub === "s") {
            // explicit search: !y search <keywords>
            const query = args.slice(1).join(" ");
            await searchAndQueue(message, query);
          } else if (!args[0]) {
            const ytEmbed = new EmbedBuilder()
              .setColor(0xed4245)
              .setTitle("▶️ YouTube — How to use")
              .addFields(
                { name: "`!y <song title>`",   value: "Search YouTube and pick from results *(no URL needed!)*", inline: false },
                { name: "`!y <url>`",          value: "Play a YouTube link directly",                           inline: false },
                { name: "`!skip`",             value: "Skip the current track",                                 inline: false },
                { name: "`!queue`",            value: "See what's coming up in the queue",                      inline: false },
                { name: "`!np`",               value: "Show the currently playing track",                       inline: false },
              )
              .setFooter({ text: "Tip: !y stromae papaoutai • !y https://youtu.be/… • !radio list" });
            await message.reply({ embeds: [ytEmbed] });
          } else {
            // URL → play directly; anything else (multi-word) → search
            const query = args.join(" ");
            await playYoutube(message, query);
          }
          break;
        }

        // ── Live Streams ──────────────────────────────────────────────────────────
        case "live": {
          const liveQuery = args.join(" ");
          if (!liveQuery) {
            await message.reply("❓ Provide a URL or search query.\nExamples: `!live https://www.twitch.tv/channel`  •  `!live lofi girl`");
            break;
          }
          await playLive(message, liveQuery);
          break;
        }

        // ── Skip ─────────────────────────────────────────────────────────────────
        case "skip": {
          await skipYoutube(message);
          break;
        }

        // ── Vote skip ─────────────────────────────────────────────────────────────
        case "voteskip":
        case "vs": {
          await startVoteSkip(message);
          break;
        }

        // ── Queue ─────────────────────────────────────────────────────────────────
        case "queue":
        case "q": {
          if (!message.guildId) break;
          const qEmbed = getQueueEmbed(message.guildId);
          if (!qEmbed) {
            await message.reply("🔇 The queue is empty. Use `!youtube <url>` or `!youtube search <keywords>` to add tracks.");
          } else {
            await message.reply({ embeds: [qEmbed] });
          }
          break;
        }

        // ── Now Playing ──────────────────────────────────────────────────────────
        case "np": {
          if (!message.guildId) break;
          const npEmbed = nowPlaying(message.guildId);
          if (!npEmbed) {
            await message.reply("🔇 Nothing is currently playing. Start with `!radio <station>` or `!youtube <url>`.");
          } else {
            await message.reply({ embeds: [npEmbed] });
          }
          break;
        }

        // ── Likes ────────────────────────────────────────────────────────────────
        case "likes":
        case "liked": {
          const userId = message.author.id;
          const sub = args[0]?.toLowerCase();

          if (sub === "play") {
            const liked = getLikes(userId);
            if (liked.length === 0) {
              await message.reply("💔 You have no liked tracks yet. Use the **💚 Like** button on a Now Playing embed to save a song.");
              break;
            }
            await message.reply(`🎵 Queuing **${liked.length} liked track${liked.length !== 1 ? "s" : ""}**…`);
            for (const track of liked) {
              await playYoutube(message, track.url);
            }
            break;
          }

          const liked = getLikes(userId);
          if (liked.length === 0) {
            const emptyEmbed = new EmbedBuilder()
              .setColor(0x57f287)
              .setTitle("💚 Your Liked Tracks")
              .setDescription("You haven't liked any tracks yet!\n\nWhen a YouTube video is playing, click the **💚 Like** button on the **🎵 Now Playing** embed to save it here.")
              .setFooter({ text: "!likes play — play your entire likes list" });
            await message.reply({ embeds: [emptyEmbed] });
            break;
          }

          const PAGE_SIZE = 10;
          const recentFirst = [...liked].reverse();
          const page = recentFirst.slice(0, PAGE_SIZE);
          const totalPages = Math.ceil(liked.length / PAGE_SIZE);

          const lines = page.map((t, i) => {
            const daysAgo = Math.floor((Date.now() - new Date(t.likedAt).getTime()) / 86_400_000);
            const when = daysAgo === 0 ? "today" : daysAgo === 1 ? "yesterday" : `${daysAgo}d ago`;
            return `**${i + 1}.** [${t.title}](${t.url}) — *${when}*`;
          });

          const likesEmbed = new EmbedBuilder()
            .setColor(0x57f287)
            .setTitle(`💚 Your Liked Tracks (${liked.length})`)
            .setDescription(lines.join("\n"))
            .setFooter({ text: `!likes play — queue all  •  Page 1/${totalPages}` });
          await message.reply({ embeds: [likesEmbed] });
          break;
        }

        // ── Karaoke ──────────────────────────────────────────────────────────────
        case "k":
        case "karaoke": {
          if (!message.guildId) break;
          const sub = args[0]?.toLowerCase();

          if (sub === "stop") {
            await stopKaraoke(message);
            break;
          }

          // Admin: !karaoke source youtube|soundcloud
          if (sub === "source") {
            const srcArg = args[1]?.toLowerCase();
            if (srcArg === "youtube" || srcArg === "soundcloud") {
              const member = message.member as GuildMember | null;
              if (!member?.permissions.has(PermissionFlagsBits.ManageGuild)) {
                await message.reply("❌ You need **Manage Server** permission to change karaoke settings.");
                break;
              }
              setGuildKaraokeSource(message.guildId, srcArg);
              await message.reply(`✅ Karaoke audio source set to **${srcArg === "youtube" ? "YouTube" : "SoundCloud"}** for this server.`);
            } else {
              const current = getGuildKaraokeSource(message.guildId);
              await message.reply(`❓ Usage: \`!karaoke source youtube\` or \`!karaoke source soundcloud\`\nCurrent source: **${current === "youtube" ? "YouTube" : "SoundCloud"}**`);
            }
            break;
          }

          // !karaoke offset <seconds> — adjust lyrics sync (e.g. 2 = lyrics 2 s behind audio)
          if (sub === "offset") {
            const secArg = parseFloat(args[1] ?? "");
            if (isNaN(secArg) || secArg < 0 || secArg > 10) {
              await message.reply("❓ Usage: `!karaoke offset <seconds>`\nExample: `!karaoke offset 2` (lyrics start 2 s after audio)\nRange: 0–10 s · Default: 2 s");
              break;
            }
            setKaraokeOffset(message.guildId, Math.round(secArg * 1000));
            await message.reply(`✅ Karaoke sync offset set to **${secArg} s** — takes effect on the next song.`);
            break;
          }

          const karaokeQuery = args.join(" ").trim();
          await startKaraoke(message, karaokeQuery);
          break;
        }

        // ── Shazam ───────────────────────────────────────────────────────────────
        case "shazam": {
          await shazam(message);
          break;
        }

        // ── Playlist ─────────────────────────────────────────────────────────────
        case "playlist": {
          if (!message.guildId) break;
          const guildId = message.guildId;
          const sub = args[0]?.toLowerCase();

          if (!sub || sub === "list") {
            await message.reply({ embeds: [await listPlaylists(guildId)] });
            break;
          }

          if (sub === "add") {
            const name = args[1];
            const url = args[2];
            if (!name || !url) {
              await message.reply("❓ Usage: `!playlist add <name> <youtube-url>`\nExample: `!playlist add chill https://www.youtube.com/watch?v=...`");
              break;
            }
            if (!url.includes("youtube.com/") && !url.includes("youtu.be/")) {
              await message.reply("❌ Please provide a valid YouTube URL.");
              break;
            }
            const { index } = await addToPlaylist(guildId, name, url);
            await message.reply(`✅ Added to playlist **${name}** (${index} video${index !== 1 ? "s" : ""} total).`);
            break;
          }

          if (sub === "show") {
            const name = args[1];
            if (!name) { await message.reply("❓ Usage: `!playlist show <name>`"); break; }
            const embed = await showPlaylist(guildId, name);
            if (!embed) { await message.reply(`❌ Playlist **${name}** not found. Use \`!playlist list\` to see all playlists.`); break; }
            await message.reply({ embeds: [embed] });
            break;
          }

          if (sub === "play") {
            const name = args[1];
            if (!name) { await message.reply("❓ Usage: `!playlist play <name>`"); break; }
            await playPlaylist(message, name);
            break;
          }

          if (sub === "delete" || sub === "remove") {
            const name = args[1];
            if (!name) { await message.reply(`❓ Usage: \`!playlist ${sub} <name>\``); break; }
            const deleted = await removePlaylist(guildId, name);
            if (!deleted) { await message.reply(`❌ Playlist **${name}** not found.`); break; }
            await message.reply(`🗑️ Playlist **${name}** deleted.`);
            break;
          }

          await message.reply(
            "❓ Unknown subcommand.\n" +
            "`!playlist list` — see all playlists\n" +
            "`!playlist add <name> <url>` — add a video\n" +
            "`!playlist show <name>` — list videos in a playlist\n" +
            "`!playlist play <name>` — play a playlist in voice\n" +
            "`!playlist delete <name>` — remove a playlist"
          );
          break;
        }

        // ── Credits ──────────────────────────────────────────────────────────────
        case "credits": {
          const embed = new EmbedBuilder()
            .setTitle("✨ Project Credits")
            .setColor(0x5865f2)
            .setDescription("This bot wouldn't exist without these technologies and people. Thank you all! 🙏")
            .addFields(
              { name: "👨‍💻 Creator", value: "**Maxime** — Design, development & ideas", inline: false },
              { name: "🧠 AI Assistants", value: "**Claude** — Suggestions & problem-solving\n**ChatGPT** — Creative vision", inline: false },
              { name: "🤖 Artificial Intelligence", value: "**Meta LLaMA** — AI model (via Groq)\n**Suno AI** — Music generation", inline: false },
              { name: "🔊 Voice & Images", value: "**Google Translate** — Text-to-speech (free TTS)\n**HuggingFace / FLUX** — Image generation", inline: false },
              { name: "🚀 Infrastructure", value: "**Railway** — Hosting & deployment\n**Replit** — Development environment\n**GitHub** — Version control & collaboration", inline: false },
              { name: "🛠️ Technologies", value: "**discord.js** — Discord API\n**Node.js + TypeScript** — Runtime & language\n**Express** — API server", inline: false },
            )
            .setFooter({ text: "Made with ❤️ by Maxime • www.maximeGPT.com" });
          await message.reply({ embeds: [embed] });
          break;
        }

        // ── Website viewer ────────────────────────────────────────────────────────
        case "website":
        case "site": {
          await message.reply(buildWebsiteMessage(0));
          break;
        }

        // ── Birthday ──────────────────────────────────────────────────────────────
        case "anniversaire":
        case "b":
        case "birthday": {
          await handleBirthday(message, args);
          break;
        }

        // ── Sondage ───────────────────────────────────────────────────────────────
        case "sondage":
        case "poll": {
          await handlePollCommand(message, args, responseLang);
          break;
        }

        // ── Quest tracker ─────────────────────────────────────────────────────────
        case "quests":
        case "quest": {
          const sub = args[0]?.toLowerCase();
          if (!sub || sub === "start") {
            await startQuestSetup(message, openai);
          } else if (sub === "list") {
            await showQuestList(message);
          } else if (sub === "done") {
            if (args[1]?.toLowerCase() === "all") await markAllQuestsDone(message);
            else await markQuestDone(message, args[1] ?? "");
          } else if (sub === "profile" || sub === "profil") {
            await showQuestProfile(message);
          } else if (sub === "reset") {
            await resetQuests(message);
          } else if (sub === "remind") {
            await setReminderChannel(message);
          } else if (sub === "schedule") {
            await setSchedule(message, args.slice(1).join(" "));
          } else if (sub === "stats") {
            await showQuestStats(message);
          } else if (sub === "add") {
            const objective = args.slice(1).join(" ");
            await addQuestWithCoach(message, objective, openai);
          } else if (sub === "edit" || sub === "change" || sub === "modify") {
            await negotiateQuests(message, openai, args.slice(1).join(" "));
          } else if (sub === "improve" || sub === "ameliore" || sub === "améliore") {
            await improveActiveQuests(message, openai);
          } else if (sub === "bully") {
            const toggle = args[1]?.toLowerCase();
            if (toggle === "on") await setBullyMode(message, true);
            else if (toggle === "off") await setBullyMode(message, false);
            else await message.reply("❓ Usage: `!quest bully on` or `!quest bully off`");
          } else if (sub === "negotiate") {
            await negotiateQuests(message, openai);
          } else {
            await message.reply(buildQuestCommandHelp(responseLang, getPrefix(message.guildId)));
          }
          break;
        }

        // ── Profile ───────────────────────────────────────────────────────────────
        case "profile":
        case "profil": {
          if (await handleProfilePrefixSubcommand(message, args, () => loadPlayerProfileCardData(
            message.author,
            message.member,
            message.guildId,
            message.guild?.name ?? null,
          ))) break;
          const targetMember = message.mentions.members?.first() ?? null;
          const target = targetMember?.user ?? message.mentions.users.first() ?? message.author;
          const isSelf = target.id === message.author.id;
          const lang = getEffectiveLanguage(message.guildId, isSelf ? message.author.id : target.id);
          const questData = getUserQuestData(target.id);
          let profileVisibility: { quests: boolean; games: boolean } = { quests: false, games: false };
          try {
            profileVisibility = await getUserProfileVisibility(target.id);
          } catch (err) {
            logger.warn({ err, guildId: message.guildId }, "Could not load player profile visibility preferences");
          }
          let style = null;
          let bannerAttachment = null;
          try {
            const cosmeticSnapshot = await casinoWallet.profileCosmetics(target.id);
            style = resolveProfileStyle(cosmeticSnapshot);
            if (style.banner) {
              try {
                bannerAttachment = await loadProfileBannerAttachment(style.banner);
              } catch {
                style = { ...style, banner: null };
              }
            }
          } catch (err) {
            logger.warn({ err, guildId: message.guildId }, "Could not load player profile cosmetics");
          }
          let casinoStats = null;
          let casinoStatsState: "available" | "unavailable" | "no-server" = "no-server";
          if (message.guildId) {
            try {
              casinoStats = await getCasinoUserStats(message.guildId, target.id);
              casinoStatsState = "available";
            } catch (err) {
              logger.warn({ err, guildId: message.guildId }, "Could not load public profile game statistics");
              casinoStatsState = "unavailable";
            }
          }

          const embed = buildPlayerProfileEmbed({
            displayName: target.displayName ?? target.username,
            avatarUrl: target.displayAvatarURL({ size: 512 }),
            language: lang,
            languageLabel: USER_LANG_LABELS[lang] ?? "🇬🇧 English",
            isSelf,
            accountCreatedAt: target.createdAt,
            guildJoinedAt: targetMember?.joinedAt ?? null,
            guildName: message.guild?.name ?? null,
            roleColor: targetMember?.displayColor,
            quests: questData,
            casino: casinoStats,
            casinoStatsState,
            profileVisibility,
            style: style ?? undefined,
          });

          await message.reply({
            embeds: [embed],
            ...(bannerAttachment ? { files: [bannerAttachment] } : {}),
            allowedMentions: { parse: [] },
          });
          break;
        }

        // ── User language ─────────────────────────────────────────────────────────
        case "language":
        case "langue":
        case "lang":
        case "langage": {
          const input = args[0]?.toLowerCase();
          const currentLang = getEffectiveLanguage(message.guildId, message.author.id);
          const personalOverride = getUserLangOverride(message.author.id);
          if (!input) {
            await message.reply(
              `${botText(currentLang, "languageCurrent", USER_LANG_LABELS[currentLang])}\n` +
              `${botText(currentLang, "languageOptions")}\n` +
              `\`${guildPrefix}language en\` — 🇬🇧 English\n` +
              `\`${guildPrefix}language fr\` — 🇫🇷 Français\n` +
              `\`${guildPrefix}language es\` — 🇪🇸 Español\n` +
              `\`${guildPrefix}language de\` — 🇩🇪 Deutsch\n` +
              `\`${guildPrefix}language pt\` — 🇧🇷 Português\n` +
              `\`${guildPrefix}language it\` — 🇮🇹 Italiano\n` +
              `\`${guildPrefix}language ja\` — 🇯🇵 日本語\n` +
              `\`${guildPrefix}language nl\` — 🇳🇱 Nederlands\n` +
              `\`${guildPrefix}language ru\` — 🇷🇺 Русский\n` +
              `\`${guildPrefix}language pl\` — 🇵🇱 Polski\n` +
              `\`${guildPrefix}language tr\` — 🇹🇷 Türkçe\n` +
              `${botText(currentLang, "languageResetOption", guildPrefix)}`,
            );
            break;
          }
          if (input === "reset" || input === "server" || input === "default") {
            const cleared = await clearUserLang(message.author.id);
            if (!cleared) {
              await message.reply(languageStoreErrorText(responseLang, "personal-reset"));
              break;
            }
            const inheritedLang = getEffectiveLanguage(message.guildId, message.author.id);
            await message.reply(botText(inheritedLang, "languageReset", USER_LANG_LABELS[inheritedLang]));
            break;
          }
          if (!isValidUserLang(input)) {
            await message.reply(botText(currentLang, "languageInvalid", guildPrefix));
            break;
          }
          if (input === personalOverride) {
            await message.reply(botText(input, "languageAlready", USER_LANG_LABELS[input]));
            break;
          }
          const saved = await setUserLang(message.author.id, input);
          await message.reply(saved
            ? botText(input, "languageChanged", USER_LANG_LABELS[input])
            : languageStoreErrorText(responseLang, "personal-save"));
          break;
        }

        // ── Explicit server language shortcut ───────────────────────────────────
        case "set": {
          await handleSetLanguageCommand(message, args, guildPrefix, responseLang);
          break;
        }

        // ── Server settings ───────────────────────────────────────────────────────
        case "server": {
          const sub = args[0]?.toLowerCase();
          if (sub === "language" || sub === "langue" || sub === "lang" || sub === "langage") {
            const guildId = message.guildId;
            if (!guildId) { await message.reply("❌ This command can only be used in a server."); break; }
            const langArg = args[1]?.toLowerCase();
            const currentGuildLang = getLang(guildId);
            const GUILD_LANG_LABELS = USER_LANG_LABELS;
            if (!langArg) {
              await message.reply(
                `${botText(responseLang, "serverLanguageCurrent", GUILD_LANG_LABELS[currentGuildLang] ?? currentGuildLang)}\n` +
                `${botText(responseLang, "serverLanguageOptions")}\n` +
                `\`${guildPrefix}server language en\` — 🇬🇧 English\n` +
                `\`${guildPrefix}server language fr\` — 🇫🇷 Français\n` +
                `\`${guildPrefix}server language es\` — 🇪🇸 Español\n` +
                `\`${guildPrefix}server language de\` — 🇩🇪 Deutsch\n` +
                `\`${guildPrefix}server language pt\` — 🇧🇷 Português\n` +
                `\`${guildPrefix}server language it\` — 🇮🇹 Italiano\n` +
                `\`${guildPrefix}server language ja\` — 🇯🇵 日本語\n` +
                `\`${guildPrefix}server language nl\` — 🇳🇱 Nederlands\n` +
                `\`${guildPrefix}server language ru\` — 🇷🇺 Русский\n` +
                `\`${guildPrefix}server language pl\` — 🇵🇱 Polski\n` +
                `\`${guildPrefix}server language tr\` — 🇹🇷 Türkçe`,
              );
              break;
            }
            const isAdmin =
              message.member?.permissions.has(PermissionFlagsBits.Administrator) ||
              message.member?.permissions.has(PermissionFlagsBits.ManageGuild);
            if (!isAdmin) { await message.reply(botText(responseLang, "serverLanguageAdminOnly")); break; }
            if (!isValidUserLang(langArg)) {
              await message.reply(botText(responseLang, "serverLanguageInvalid", guildPrefix));
              break;
            }
            if (langArg === currentGuildLang) {
              await message.reply(botText(responseLang, "serverLanguageAlready", GUILD_LANG_LABELS[langArg]));
              break;
            }
            const saved = await setLang(guildId, langArg);
            if (!saved) {
              await message.reply("⚠️ The server language could not be saved. No change is confirmed.");
              break;
            }
            await message.reply(botText(responseLang, "serverLanguageChanged", GUILD_LANG_LABELS[langArg]));
          } else {
            await message.reply(`❓ Unknown server command. Try \`${guildPrefix}server language [en|fr|es|de|pt|it|ja|nl|ru|pl|tr]\`.`);
          }
          break;
        }

        // ── Help ─────────────────────────────────────────────────────────────────
        case "help":
        case "aide": {
          const arg0 = (args[0] ?? "").toLowerCase();
          const arg1 = (args[1] ?? "").toLowerCase();

          // Owner-only guide — !help Maxim3kun
          if (arg0 === "maxim3kun") {
            if (!isBotOwner(message.author.id)) {
              await message.reply("🔒 Owner-only command.");
              break;
            }
            const ownerEmbed = new EmbedBuilder()
              .setTitle("👑 Owner Commands — Maxim3kun")
              .setColor(0xf1c40f)
              .setDescription("Owner-only commands, visible only to you.")
              .addFields(
                {
                  name: "🔧 Diagnostics & Status",
                  value:
                    `\`${guildPrefix}status\` — Full bot status (RAM, MongoDB, Groq, Suno…)\n` +
                    `\`${guildPrefix}yt-test\` — Test YouTube cookies & yt-dlp live`,
                  inline: false,
                },
                {
                  name: "🛡️ Moderation",
                  value:
                    `\`${guildPrefix}unblock @user\` — Unblock a user\n` +
                    `\`${guildPrefix}banlist\` — List blocked users\n` +
                    `\`${guildPrefix}admin channel #channel\` — Set the admin notification channel`,
                  inline: false,
                },
                {
                  name: "📻 Radios custom",
                  value:
                    `\`${guildPrefix}radio add <clé> <nom> <url>\` — Ajoute une station\n` +
                    `\`${guildPrefix}radio remove <clé>\` — Supprime une station custom`,
                  inline: false,
                },
                {
                  name: "🎨 Logo Brands (admin)",
                  value:
                    `\`${guildPrefix}logo test\` — Lance les tests OCR sur les logos\n` +
                    `\`${guildPrefix}logo approve <domain>\` — Approuve manuellement un logo\n` +
                    `\`${guildPrefix}logo exclude <domain>\` — Exclut manuellement un logo`,
                  inline: false,
                },
                {
                  name: "⚙️ Serveur",
                  value:
                    `\`${guildPrefix}prefix <nouveau>\` — Change le préfixe\n` +
                    `\`${guildPrefix}server language [en|fr|es|de|pt|it|ja|nl|ru|pl|tr]\` — Langue par défaut\n` +
                    `\`${guildPrefix}voicechannels <id1> <id2>\` — Salons vocaux du picker`,
                  inline: false,
                },
              )
              .setFooter({ text: "Ces commandes ne sont pas listées dans !help public." });
            await message.reply({ embeds: [ownerEmbed] });
            break;
          }

          // Admin commands guide — !help admin
          if (arg0 === "admin") {
            await sendAdminGuide(message, guildPrefix, responseLang);
            break;
          }

          // Setup guide (API keys) — !help setup
          if (arg0 === "setup") {
            await sendSetupGuide(message, responseLang);
            break;
          }

          // Plain `!help`, `!help fr`, `!help es`, `!help de`, `!help pt`, `!help it` → paginated help
          if (!arg0 || arg0 === "fr" || arg0 === "es" || arg0 === "en" || arg0 === "de" || arg0 === "pt" || arg0 === "it" || arg0 === "ja" || arg0 === "nl" || arg0 === "ru" || arg0 === "pl" || arg0 === "tr") {
            const helpLang: HelpLanguage = arg0 ? parseLanguage(arg0) : responseLang;
            await sendHelpPaginator(message, helpLang);
            break;
          }

          // Topic-specific help
          const detected = resolveTopicKey(arg0, isValidUserLang(arg1) ? parseLanguage(arg1) : responseLang);
          if (detected) {
            if (detected.topic === "guesslogo" && !message.member?.permissions.has(PermissionFlagsBits.ManageGuild)) {
              await message.reply({ content: "🔒 The `!help guesslogo` page is restricted to moderators (requires **Manage Server** permission).", ephemeral: true } as Parameters<typeof message.reply>[0]);
              break;
            }
            await sendHelpTopic(message, detected.topic, detected.lang, guildPrefix);
          } else {
            await sendHelpPaginator(message, responseLang);
          }
          break;
        }

        default: {
          // Direct radio station shortcut — e.g. !nrj, !heart, !kexp
          if (command && command in RADIO_STATIONS) {
            await playRadio(message, command);
            break;
          }

          // Compound station shortcut — e.g. !rock es → rock_es, !cadena 100 → cadena100
          if (command && args[0]) {
            const compound = `${command}_${args[0].toLowerCase()}`;
            if (compound in RADIO_STATIONS) {
              await playRadio(message, compound);
              break;
            }
          }

          // If command matches a known artist in the cache, treat as a music search
          if (command && isKnownArtist(command)) {
            await searchAndQueue(message, args.length > 0 ? `${command} ${args.join(" ")}` : command);
            break;
          }

          // Fuzzy command suggestion (with opt-in preference per user)
          if (!command) break;

          if (await runCustomCommand(message, command, client.user?.id ?? "", openai, responseLang)) break;

          await handleUnknownCommand(message, command, guildPrefix, async (match) => {
            switch (match.cmd) {
              case "hello":
                await message.reply(directGreeting(message, responseLang));
                break;
              case "say": {
                const text = args.join(" ");
                if (!text) { await message.reply(botText(responseLang, "sayPrompt", guildPrefix)); break; }
                await message.delete().catch(() => null);
                if (isSendable(message.channel)) await message.channel.send(text);
                break;
              }
              case "compliment": {
                const lang = args[0] ? parseLanguage(args[0]) : responseLang;
                const list = lang === "fr" ? COMPLIMENTS_FR : lang === "es" ? COMPLIMENTS_ES : lang === "de" ? COMPLIMENTS_DE : lang === "pt" ? COMPLIMENTS_PT : lang === "it" ? COMPLIMENTS_IT : lang === "ja" ? COMPLIMENTS_JA : lang === "nl" ? COMPLIMENTS_NL : lang === "ru" ? COMPLIMENTS_RU : lang === "pl" ? COMPLIMENTS_PL : lang === "tr" ? COMPLIMENTS_TR : COMPLIMENTS;
                await message.reply(`${message.author.displayName}, ${getRandom(list)}`);
                break;
              }
              case "joke": {
                const lang = args[0] ? parseLanguage(args[0]) : responseLang;
                const list = lang === "fr" ? JOKES_FR : lang === "es" ? JOKES_ES : lang === "de" ? JOKES_DE : lang === "pt" ? JOKES_PT : lang === "it" ? JOKES_IT : lang === "ja" ? JOKES_JA : lang === "nl" ? JOKES_NL : lang === "ru" ? JOKES_RU : lang === "pl" ? JOKES_PL : lang === "tr" ? JOKES_TR : JOKES;
                await message.reply(getRandom(list));
                break;
              }
              case "encouragement": {
                const lang = args[0] ? parseLanguage(args[0]) : responseLang;
                const list = lang === "fr" ? ENCOURAGEMENTS_FR : lang === "es" ? ENCOURAGEMENTS_ES : lang === "de" ? ENCOURAGEMENTS_DE : lang === "pt" ? ENCOURAGEMENTS_PT : lang === "it" ? ENCOURAGEMENTS_IT : lang === "ja" ? ENCOURAGEMENTS_JA : lang === "nl" ? ENCOURAGEMENTS_NL : lang === "ru" ? ENCOURAGEMENTS_RU : lang === "pl" ? ENCOURAGEMENTS_PL : lang === "tr" ? ENCOURAGEMENTS_TR : ENCOURAGEMENTS;
                await message.reply(`${message.author.displayName}, ${getRandom(list)}`);
                break;
              }
              case "hug": {
                const lang = args[0] ? parseLanguage(args[0]) : responseLang;
                const list = lang === "fr" ? HUGS_FR : lang === "es" ? HUGS_ES : lang === "de" ? HUGS_DE : lang === "pt" ? HUGS_PT : lang === "it" ? HUGS_IT : lang === "ja" ? HUGS_JA : lang === "nl" ? HUGS_NL : lang === "ru" ? HUGS_RU : lang === "pl" ? HUGS_PL : lang === "tr" ? HUGS_TR : HUGS;
                await message.reply(`${message.author.displayName}, ${getRandom(list)}`);
                break;
              }
              case "8ball": {
                const question = args.join(" ");
                if (!question) { await message.reply(botText(responseLang, "eightBallPrompt", guildPrefix)); break; }
                const answers = responseLang === "fr" ? EIGHT_BALL_RESPONSES_FR : responseLang === "es" ? EIGHT_BALL_RESPONSES_ES : responseLang === "de" ? EIGHT_BALL_RESPONSES_DE : responseLang === "pt" ? EIGHT_BALL_RESPONSES_PT : responseLang === "it" ? EIGHT_BALL_RESPONSES_IT : responseLang === "ja" ? EIGHT_BALL_RESPONSES_JA : responseLang === "nl" ? EIGHT_BALL_RESPONSES_NL : responseLang === "ru" ? EIGHT_BALL_RESPONSES_RU : responseLang === "pl" ? EIGHT_BALL_RESPONSES_PL : responseLang === "tr" ? EIGHT_BALL_RESPONSES_TR : EIGHT_BALL_RESPONSES;
                await message.reply(`${botText(responseLang, "eightBallQuestion", question)}\n${botText(responseLang, "eightBallAnswer", getRandom(answers))}`);
                break;
              }
              case "dice": {
                const faces = parseInt(args[0] ?? "6");
                const nb = isNaN(faces) || faces < 2 ? 6 : Math.min(faces, 1000);
                await message.reply(botText(responseLang, "diceResult", String(nb), String(Math.floor(Math.random() * nb) + 1)));
                break;
              }
              case "conspiracy":
                await message.reply(`🕵️ Type \`${guildPrefix}conspiracy ${args.join(" ")}\` to generate a theory!`);
                break;
              case "minesweeper": {
                const board = playMinesweeper(message, args[0]?.toLowerCase());
                if (board) await message.reply(board);
                break;
              }
              case "geo":
                playGeoguessr(message, (["easy","medium","hard"].includes(args[0] ?? "") ? args[0] : "easy") as "easy" | "medium" | "hard")
                  .catch(() => null);
                break;
              case "trivia":
                if (!openai) { await message.reply("❌ AI features not configured. Use `!mode d'emploi` for instructions."); break; }
                playTrivia(message, openai).catch(() => null);
                break;
              case "guessnumber":
                playGuessNumber(message).catch(() => null);
                break;
              case "connect4":
                await playConnect4(message, args);
                break;
              case "guessthelogo":
              case "guesslogo":
              case "devinelelogo": {
                const logoSub = args[0]?.toLowerCase();
                if (logoSub === "stop") {
                  if (isLogoActive(message.channelId)) { stopGuessLogo(message.channelId); await message.reply("🏳️ Logo game abandoned!"); }
                  else { await message.reply("🤷 No logo game in progress."); }
                } else {
                  const ld = logoSub && ["easy","medium","hard"].includes(logoSub) ? logoSub : "easy";
                  playGuessLogo(message, ld).catch(() => null);
                }
                break;
              }
              case "logo": {
                const lSub = args[0]?.toLowerCase();
                const lArg = args[1]?.toLowerCase();
                if (lSub === "stats") {
                  const s = getStoreStats();
                  const embed = new EmbedBuilder()
                    .setTitle("🏷️ Logo Brand Store — Stats")
                    .setColor(0x5865f2)
                    .addFields(
                      { name: "Total", value: `**${s.total}**`, inline: true },
                      { name: "Tested", value: `**${s.tested}** / ${s.total}`, inline: true },
                      { name: "Untested", value: `**${s.untested}**`, inline: true },
                      { name: "✅ Approved", value: `**${s.approved}**`, inline: true },
                      { name: "📝 Text logos", value: `**${s.textLogos}**`, inline: true },
                      { name: "❌ Invalid", value: `**${s.invalid}**`, inline: true },
                    );
                  await message.reply({ embeds: [embed] });
                } else if (lSub === "test" && (lArg === "start" || lArg === "all")) {
                  if (!message.member?.permissions.has(PermissionFlagsBits.ManageGuild)) { await message.reply("🔒 Manage Server required."); break; }
                  if (isTestingRunning()) { await message.reply("⏳ Test already running. Use `!logo test status`."); break; }
                  const token = process.env["LOGO_DEV_PUBLIC_KEY"] ?? process.env["LOGO_DEV_TOKEN"] ?? "";
                  startLogoTestingJob(token, lArg === "all");
                  const s2 = getStoreStats();
                  const n = lArg === "all" ? s2.total : s2.untested;
                  await message.reply(`🔬 Testing **${n}** brands in background. Use \`!logo test status\` to follow progress.`);
                } else if (lSub === "test" && lArg === "status") {
                  const p = getTestingProgress();
                  const pct = p.total > 0 ? Math.round((p.done / p.total) * 100) : 0;
                  await message.reply(p.total === 0
                    ? "💤 No test job run yet."
                    : `🔬 ${p.running ? "Running" : "Last run"}: **${pct}%** (${p.done}/${p.total}) — ✅ ${p.approved} approved, 📝 ${p.textLogos} text, ❌ ${p.invalid} invalid`);
                } else if (lSub === "fetch") {
                  if (!message.member?.permissions.has(PermissionFlagsBits.ManageGuild)) { await message.reply("🔒 Manage Server required."); break; }
                  const token = process.env["LOGO_DEV_PUBLIC_KEY"] ?? process.env["LOGO_DEV_TOKEN"] ?? "";
                  if (!token) { await message.reply("❌ `LOGO_DEV_PUBLIC_KEY` is not set. Ask a moderator to configure it."); break; }
                  const statusMsg = await message.reply(
                    `🔍 Searching logos across **36 categories** on logo.dev...\n` +
                    `This fetches all discoverable brands and saves them to the database. Please wait (~30s).`,
                  );
                  // Run in background — uses the existing loadDynamicBrands pipeline
                  (async () => {
                    try {
                      const before = getStoreStats();
                      // Fetch all brands from logo.dev across 36 search terms
                      const discovered = await loadDynamicBrands(token);
                      let added = 0;
                      let skipped = 0;
                      for (const brand of discovered) {
                        const result = await addBrandToStore({
                          domain: brand.domain,
                          name: brand.name,
                          tier: brand.tier,
                          aliases: brand.aliases,
                          category: brand.category,
                          country: brand.country,
                          hints: brand.hints,
                        });
                        if (result.ok) added++;
                        else skipped++;
                      }
                      const after = getStoreStats();
                      // Kick off OCR validation for newly added logos
                      if (added > 0 && !isTestingRunning()) {
                        startLogoTestingJob(token, false);
                      }
                      await statusMsg.edit(
                        `✅ **Logo fetch complete!**\n` +
                        `• **${discovered.length}** brands discovered from logo.dev\n` +
                        `• **${added}** new brands added to the store\n` +
                        `• **${skipped}** already existed (skipped)\n` +
                        `• Store: **${after.total}** total (was ${before.total}) — **${after.approved}** approved\n` +
                        (added > 0 ? `• 🔬 OCR validation started automatically — use \`!logo test status\` to track.` : ""),
                      );
                    } catch (err) {
                      logger.error({ err }, "Logo fetch job failed");
                      await statusMsg.edit("❌ Logo fetch failed. Check that `LOGO_DEV_PUBLIC_KEY` is valid and try again.").catch(() => null);
                    }
                  })().catch(() => null);
                } else {
                  await message.reply("`!logo stats` • `!logo fetch` • `!logo test start` • `!logo test all` • `!logo test status`");
                }
                break;
              }
              case "music":
                await message.reply(`🎵 Usage: \`${guildPrefix}music generator <description>\`\nExample: \`${guildPrefix}music generator lo-fi chill beats\``);
                break;
              case "credits": {
                const credEmbed = new EmbedBuilder()
                  .setTitle("✨ Project Credits")
                  .setColor(0x5865f2)
                  .setDescription("This bot wouldn't exist without these technologies and people. Thank you all! 🙏")
                  .addFields(
                    { name: "👨‍💻 Creator", value: "**Maxime** — Design, development & ideas", inline: false },
                    { name: "🧠 AI Assistants", value: "**Claude** — Suggestions & problem-solving\n**ChatGPT** — Creative vision", inline: false },
                    { name: "🤖 Artificial Intelligence", value: "**Meta LLaMA** — AI model (via Groq)\n**Suno AI** — Music generation", inline: false },
                    { name: "🔊 Voice & Images", value: "**Google Translate** — Text-to-speech (free TTS)\n**HuggingFace / FLUX** — Image generation", inline: false },
                    { name: "🚀 Infrastructure", value: "**Railway** — Hosting & deployment\n**Replit** — Development environment", inline: false },
                    { name: "🛠️ Technologies", value: "**discord.js** — Discord API\n**Node.js + TypeScript** — Runtime & language", inline: false },
                  )
                  .setFooter({ text: "Made with ❤️ by Maxime • www.maximeGPT.com" });
                await message.reply({ embeds: [credEmbed] });
                break;
              }
              case "balance":
                await handleSunoBalanceCommand(message);
                break;
              case "radio":
                await playRadio(message, args.join(" ") || "list");
                break;
              case "youtube": {
                if (args[0]?.toLowerCase() === "search") {
                  await searchAndQueue(message, args.slice(1).join(" "));
                } else {
                  await playYoutube(message, args.join(" "));
                }
                break;
              }
              case "live": {
                await playLive(message, args.join(" "));
                break;
              }
              case "skip":
                await skipYoutube(message);
                break;
              case "voteskip":
                await startVoteSkip(message);
                break;
              case "queue": {
                if (!message.guildId) break;
                const qEmbed = getQueueEmbed(message.guildId);
                if (!qEmbed) await message.reply("🔇 The queue is empty. Use `!youtube <url>` to add tracks.");
                else await message.reply({ embeds: [qEmbed] });
                break;
              }
              case "np": {
                if (!message.guildId) break;
                const npEmbed = nowPlaying(message.guildId);
                if (!npEmbed) await message.reply("🔇 Nothing is currently playing.");
                else await message.reply({ embeds: [npEmbed] });
                break;
              }
              case "join":
                await joinVoice(message);
                break;
              case "leave":
                await leaveVoice(message);
                break;
              case "voice":
                await handleVoiceCommand(message, args);
                break;
              case "subtitles":
                await toggleSubtitles(message);
                break;
              case "karaoke":
                if (!message.guildId) break;
                await startKaraoke(message, args.join(" ").trim());
                break;
              case "shazam":
                await shazam(message);
                break;
              case "playlist":
                await message.reply(`📁 Usage: \`${guildPrefix}playlist add <nom> <url>\` · \`${guildPrefix}playlist play <nom>\` · \`${guildPrefix}playlist list\``);
                break;
              case "ask":
                await answerAiQuestion(message, args.join(" "), responseLang, guildPrefix);
                break;
              case "ai":
                await message.reply(`🤖 Usage: \`${guildPrefix}ai battle <sujet>\` · \`${guildPrefix}ai stop\``);
                break;
              case "image":
                await message.reply("🖼️ Use the slash command `/image <description>` to generate an image.");
                break;
              case "help":
                await sendHelpPaginator(message, responseLang);
                break;
              case "guide":
                await sendSetupGuide(message, responseLang);
                break;
              case "birthday":
                await handleBirthday(message, args);
                break;
              case "poll":
                await message.reply(`📊 Usage: \`${guildPrefix}poll Question | Option 1 | Option 2 | ...\``);
                break;
              case "quest":
                await message.reply(`⚔️ Usage: \`${guildPrefix}quest\` · \`${guildPrefix}quest list\` · \`${guildPrefix}quest done <n>\` · \`${guildPrefix}quest profile\``);
                break;
              case "prefix":
                await message.reply(`⚙️ Current prefix: \`${guildPrefix}\` · Change: \`${guildPrefix}prefix <new>\` (admin only)`);
                break;
              case "suggest":
              case "suggestion":
              case "sugerencia": {
                const current = getSuggestPref(message.author.id);
                const status  = current === true ? "**on** ✅" : current === false ? "**off** 🔕" : "**not set yet**";
                await message.reply(
                  `💡 Command suggestions are currently ${status}.\n` +
                  `➤ \`${guildPrefix}suggest on\` — enable\n` +
                  `➤ \`${guildPrefix}suggest off\` — disable`,
                );
                break;
              }
              default:
                await message.reply(`❓ Use \`${guildPrefix}help\` to see all available commands.`);
            }
          });
          break;
        }

        // ── New commands (beta) ───────────────────────────────────────────────
        case "new": {
          await handleNewCommand(message, args, guildPrefix);
          break;
        }

        // ── Dictionary ────────────────────────────────────────────────────────
        case "define":
        case "dict":
        case "dictionary": {
          const word = args.join(" ");
          const locale = message.guild?.preferredLocale ?? "en-US";
          await handleDefine(word, locale, (opts) => message.reply(opts as Parameters<typeof message.reply>[0]));
          break;
        }

        // ── QR Code ───────────────────────────────────────────────────────────
        case "qr": {
          const locale = message.guild?.preferredLocale ?? "en-US";
          const attachment = message.attachments.first();
          if (attachment) {
            await handleQrRead(message, locale);
          } else {
            const text = args.join(" ");
            await handleQrCreate(text, locale, (opts) => message.reply(opts as Parameters<typeof message.reply>[0]));
          }
          break;
        }

        // ── Echo ──────────────────────────────────────────────────────────────
        case "echo":
        case "écho": {
          if (!message.guildId) break;
          if (args[0]?.toLowerCase() === "stop") {
            await message.reply(stopEcho(message.guildId, message.channelId));
          } else {
            await message.reply(startEcho(message.guildId, message.channelId));
          }
          break;
        }

        // ── Pokédex ───────────────────────────────────────────────────────────
        case "pokemon":
        case "pokedex":
        case "dex": {
          const pokeName = args.join(" ");
          await handlePokemon(pokeName, responseLang, (opts) => message.reply(opts as Parameters<typeof message.reply>[0]));
          break;
        }

        // ── Welcome ───────────────────────────────────────────────────────────
        case "welcome": {
          await handleWelcomeCommand(message, args);
          break;
        }

        // ── Schedule ──────────────────────────────────────────────────────────
        case "schedule":
        case "sched": {
          await handleScheduleCommand(message, args);
          break;
        }

        // ── Private agenda and timers ──────────────────────────────────────────
        case "agenda":
        case "calendar": {
          await handlePrivateAgendaCommand(message, args, guildPrefix);
          break;
        }
        case "timer": {
          await handlePrivateTimerCommand(message, args, guildPrefix);
          break;
        }

      }
    } catch (err) {
      logger.error({ err, command }, "Command error");
      await reportModuleFailure(
        message,
        moduleForMessageCommand(command),
        err,
        moduleDependencyForCommand(command, args),
      );
      await message.reply({
        content: moduleFallbackMessage(moduleForMessageCommand(command), responseLang, command),
        allowedMentions: { parse: [], repliedUser: false },
      }).catch(() => null);
    }
  };

  const handleMessageCreate = async (message: Message): Promise<void> => {
    if (currentAiRequestTraceId() || message.author.bot) {
      await handleMessageCreateInner(message);
      return;
    }
    const prefix = getPrefix(message.guildId);
    const request = describeAiMessageRequest(message, client.user?.id ?? "", prefix);
    if (!request) {
      await handleMessageCreateInner(message);
      return;
    }

    const personaId = request.personaAware
      ? await getPersonaRequestScope(message.author.id, message.guildId)
      : null;
    await runInFlightAiRequest(message, {
      guildId: message.guildId,
      channelId: message.channelId,
      userId: message.author.id,
      personaId,
      surface: request.surface,
      text: request.text,
      replyToMessageId: message.reference?.messageId ?? null,
      attachmentIds: [...message.attachments.keys()],
    }, () => withAiRequestTrace(request.traceMode, () => handleMessageCreateInner(message)),
    getAiResponseLanguage(message.author.id, request.text, getEffectiveLanguage(message.guildId, message.author.id)));
  };

  setFavoriteCommandRunner(async (source, command) => {
    const prefix = await getPrefix(source.guildId ?? "");
    let invocation: string;
    if (command.startsWith("!")) {
      invocation = `${prefix}${command.slice(1)}`;
    } else if (command === "/poll") {
      invocation = `${prefix}poll`;
    } else if (command === "/play") {
      invocation = `${prefix}y`;
    } else if (command.startsWith("@bot ")) {
      const botId = client.user?.id;
      if (!botId) throw new Error("The bot user is not available");
      invocation = `<@${botId}> ${command.slice("@bot ".length)}`;
    } else {
      throw new Error("This favorite cannot be run as a message command");
    }

    let executableMessage: Message;
    if ("author" in source) {
      executableMessage = new Proxy(source, {
        get(target, property) {
          if (property === "content") return invocation;
          const value = Reflect.get(target, property, target) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    } else {
      const member = source.member instanceof GuildMember
        ? source.member
        : source.guild
          ? await source.guild.members.fetch(source.user.id).catch(() => null)
          : null;
      executableMessage = {
        ...createSlashMessageAdapter(source, member),
        content: invocation,
      } as Message;
    }
    await handleMessageCreate(executableMessage);
  });
  client.on("messageCreate", message => {
    if (!messageEventDeduper.claim(message.id)) {
      logger.warn({ messageId: message.id, guildId: message.guildId }, "Duplicate Discord message event ignored");
      return;
    }
    void handleMessageCreate(message).catch(err => logger.error({ err, messageId: message.id }, "Message handler failed"));
  });
}
