import type { Message } from "discord.js";
import { getAiTimezone, saveAiTimezone } from "../lib/db";
import { extractNaturalHelpCommand, extractPokemonQuery } from "../lib/ai-functions.js";
import { isExplicitResearchChartRequest } from "../lib/research-chart-intent.js";
import { botText } from "./bot-i18n.js";
import { sendHelpPaginator } from "./help-builders.js";
import { handlePokemon } from "./pokemon.js";
import { moderateMentionedMessage } from "./ai-moderation.js";
import { handleAiActionRequest } from "./ai-actions.js";
import { measureAiRequestStage } from "./ai-request-tracing.js";
import { commandSafety } from "./ai-command-intent.js";
import type { CommandOptions } from "./ai-command-dispatch.js";
import { shouldSkipConversation } from "./ai-conversation-policy.js";
import { clarifyMentionedRecipient, currentUserTurn } from "./ai-speaker-context.js";
import { hasPlayfulGrudge } from "./ai-banter-memory.js";
import { multiplicationTableReply, simpleArithmeticReply } from "./ai-calculator.js";
import { getRandomFrenchVoiceGreeting } from "./voice-greeting-cache.js";
import {
  classifyAiMessage, creatorClaimAcknowledgementReply, currentTimeAnswer, directCapabilitiesAnswer,
  directCreatorAnswer, directCreatorPreferenceAnswer, directGreeting, directIdentityAnswer,
  isWeatherRequest, isWritingHelpRequest, requestedTimePlace, resolveTimeZone,
} from "./ai-router.js";
import { classifyMultiIntentQuestion } from "./ai-multi-intent.js";
import { isPotentialMixedRequest, resolveMixedRequestWithGemini } from "./ai-gemini-multi-intent.js";
import { handleTransportDialogue } from "./transport-dialogue.js";
import { handleWeatherDialogue } from "./weather-dialogue.js";
import { isBotOwner } from "./owner.js";
import {
  addToHistory, conversationKey, getAiResponseLanguage, rememberTimeRequest,
} from "./ai-conversation-history.js";
import { isPornographicSiteListRequest, PORNOGRAPHIC_SITE_REFUSAL } from "./ai-system-prompt.js";
import { replyIfMarketDataIsUnlicensed, resolveAmbiguousTextRoute } from "./ai-reply-helpers.js";
import { getChartContextFromReply, getRecentChartFollowUpContext } from "./ai-chart-context.js";
import {
  sendTypingQuietly, type AiQuestionAnswererDeps, type AiQuestionContext,
  type CustomResearchChartHandler, type OfficialResearchChartHandler,
} from "./ai-question-answerer-core.js";

// ── AI question answerer: routing ───────────────────────────────────────────
// First phase of the prefixed AI question pipeline: moderation gates,
// deterministic/direct replies (help, Pokémon, calculator, charts, weather,
// transport, greetings, identity, time…) in their original order. Returns
// { handled: true } when a reply was already sent, otherwise the explicit
// context the model phase needs. Body moved verbatim from
// answerAiQuestionInner; only `return;` became `return { handled: true };`.

export type AiQuestionRoutingOutcome =
  | { handled: true }
  | { handled: false; context: AiQuestionContext };

export async function routeAiQuestion(
  deps: Pick<AiQuestionAnswererDeps, "openai" | "stripMentions">,
  chartHandlers: {
    handleCustomResearchChart: CustomResearchChartHandler;
    handleOfficialResearchChart: OfficialResearchChartHandler;
  },
  message: Message,
  userText: string,
  responseLang: Parameters<typeof botText>[0],
  prefix: string,
  commandOptions: CommandOptions = {},
): Promise<AiQuestionRoutingOutcome> {
  const { openai, stripMentions } = deps;
  const { handleCustomResearchChart, handleOfficialResearchChart } = chartHandlers;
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
    return { handled: true };
  }

  let alreadyModerated = false;
  if (openai && await hasPlayfulGrudge(message.guildId, message.author.id)) {
    if (await moderateMentionedMessage(message, openai, aiResponseLang)) return { handled: true };
    alreadyModerated = true;
  }
  if (shouldSkipConversation(stripMentions(prompt))) return { handled: true };
  let route = await measureAiRequestStage("routing", () => classifyAiMessage(prompt));
  const textRoute = await resolveAmbiguousTextRoute(openai, prompt, aiResponseLang, route, compactWritingRequest);
  route = textRoute.route;
  compactWritingRequest = textRoute.compactWritingRequest;
  const suppressWebResearch = textRoute.suppressWebResearch;
  const suppressActions = textRoute.suppressActions;
  if (!compactWritingRequest && !suppressActions && await clarifyMentionedRecipient(message, prompt, aiResponseLang)) return { handled: true };
  if (isPornographicSiteListRequest(prompt)) {
    await message.reply(PORNOGRAPHIC_SITE_REFUSAL);
    return { handled: true };
  }
  if (!compactWritingRequest && !suppressActions && commandSafety(prompt) === "multiple" &&
    await handleAiActionRequest(message, prompt, openai, aiResponseLang, commandOptions)) return { handled: true };
  if (!compactWritingRequest && !suppressActions && !commandSafety(prompt) && extractNaturalHelpCommand(prompt) === "help") {
    await sendHelpPaginator(message, aiResponseLang);
    return { handled: true };
  }
  const pokemonQuery = !compactWritingRequest && !suppressActions && !commandSafety(prompt) && extractPokemonQuery(prompt);
  if (pokemonQuery) {
    await handlePokemon(pokemonQuery, aiResponseLang, (opts) => message.reply(opts as Parameters<typeof message.reply>[0]));
    return { handled: true };
  }

  const tableReply = compactWritingRequest ? null : multiplicationTableReply(prompt, aiResponseLang);
  if (tableReply) {
    addToHistory(conversationKey(message), "user", currentUserTurn(message, prompt));
    addToHistory(conversationKey(message), "assistant", tableReply);
    await message.reply(tableReply);
    return { handled: true };
  }

  const arithmeticReply = compactWritingRequest ? null : simpleArithmeticReply(prompt, aiResponseLang);
  if (arithmeticReply) {
    addToHistory(conversationKey(message), "user", currentUserTurn(message, prompt));
    addToHistory(conversationKey(message), "assistant", arithmeticReply);
    await message.reply(arithmeticReply);
    return { handled: true };
  }

  if (!compactWritingRequest && await handleCustomResearchChart(message, prompt, aiResponseLang)) return { handled: true };
  if (!compactWritingRequest && await replyIfMarketDataIsUnlicensed(message, prompt, aiResponseLang)) return { handled: true };
  if (!chartContext && isExplicitResearchChartRequest(prompt)) {
    await handleOfficialResearchChart(message, prompt, aiResponseLang);
    return { handled: true };
  }
  let multiIntent = chartContext || compactWritingRequest || suppressWebResearch || isExplicitResearchChartRequest(prompt)
    ? null : classifyMultiIntentQuestion(prompt);
  let transportHandledSeparately = false;
  if (!chartContext && !compactWritingRequest && !suppressWebResearch && openai &&
    !isExplicitResearchChartRequest(prompt) && isPotentialMixedRequest(prompt)) {
    sendTypingQuietly(message);
    if (!alreadyModerated && await moderateMentionedMessage(message, openai, aiResponseLang)) return { handled: true };
    alreadyModerated = true;
    const resolved = await measureAiRequestStage("routing", () =>
      resolveMixedRequestWithGemini(message, prompt, aiResponseLang, multiIntent));
    if (resolved.handled) return { handled: true };
    multiIntent = resolved.plan;
  }
  if (!compactWritingRequest && !chartContext && !multiIntent && await handleWeatherDialogue(message, prompt, aiResponseLang)) return { handled: true };
  if (multiIntent?.transportQuery) {
    transportHandledSeparately = await handleTransportDialogue(message, multiIntent.transportQuery, aiResponseLang);
  } else if (!compactWritingRequest && !chartContext && await handleTransportDialogue(message, prompt, aiResponseLang)) return { handled: true };
  if (!compactWritingRequest && !suppressActions &&
    await handleAiActionRequest(message, prompt, openai, aiResponseLang, commandOptions)) return { handled: true };
  if (!chartContext && !multiIntent && route.intent === "greeting") {
    const greeting = commandOptions.voiceInput && aiResponseLang === "fr"
      ? getRandomFrenchVoiceGreeting().text
      : directGreeting(message, aiResponseLang);
    await message.reply(greeting);
    return { handled: true };
  }
  if (!chartContext && !multiIntent && route.intent === "identity") {
    await message.reply(directIdentityAnswer(aiResponseLang));
    return { handled: true };
  }
  if (!chartContext && !multiIntent && route.intent === "creator") {
    await message.reply(
      creatorClaimAcknowledgementReply(prompt, aiResponseLang, isBotOwner(message.author.id))
        ?? directCreatorAnswer(aiResponseLang, isBotOwner(message.author.id)),
    );
    return { handled: true };
  }
  if (!chartContext && !multiIntent && route.intent === "creator_preference") {
    await message.reply(directCreatorPreferenceAnswer(aiResponseLang));
    return { handled: true };
  }
  if (!chartContext && !multiIntent && route.intent === "capabilities") {
    await message.reply(directCapabilitiesAnswer(aiResponseLang));
    return { handled: true };
  }
  if (!chartContext && !multiIntent && route.intent === "time" && !route.needsResearch && !isWeatherRequest(prompt)) {
    const explicitPlace = requestedTimePlace(prompt);
    const timezone = explicitPlace ? resolveTimeZone(explicitPlace) : null;
    if (explicitPlace && timezone) await saveAiTimezone(message.author.id, explicitPlace, timezone);
    const savedTime = await getAiTimezone(message.author.id);
    if (!explicitPlace && !savedTime) rememberTimeRequest(message);
    await message.reply(currentTimeAnswer(prompt, savedTime?.place, aiResponseLang));
    return { handled: true };
  }
  if (route.intent === "discord_action") {
    await message.reply("⚠️ I can't execute that Discord action from a chat request, and I won't claim that I did.");
    return { handled: true };
  }
  if (!openai) {
    await message.reply(botText(aiResponseLang, "aiDisabled", prefix));
    return { handled: true };
  }
  return {
    handled: false,
    context: {
      openai,
      prompt,
      aiResponseLang,
      chartContext,
      compactWritingRequest,
      alreadyModerated,
      route,
      suppressWebResearch,
      multiIntent,
      transportHandledSeparately,
    },
  };
}
