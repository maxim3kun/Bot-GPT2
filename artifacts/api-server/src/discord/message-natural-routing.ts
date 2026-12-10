import { handleNaturalQuestRequest } from "./quests";
import { sendGeneratedImage } from "./image-command.js";
import { isSelfPhotoRequest, sendFictionalAssistantPhoto } from "./persona-images.js";
import { handleExplicitConversationReminder } from "./ai-conversation-reminders.js";
import { handleExplicitMemberMention } from "./ai-member-mention.js";
import { handleAiPersonaNaturalMessage } from "./ai-personas.js";
import { isExplicitResearchChartRequest } from "../lib/research-chart-intent.js";
import { getRecentChartFollowUpContext } from "./ai-chart-context.js";
import { handleAiActionRequest } from "./ai-actions.js";
import { handleAiActionPlanRequest } from "./ai-action-plan.js";
import { clarifyAmbiguousTransportRequest } from "./ai-intent-triage.js";
import { commandSafety } from "./ai-command-intent.js";
import { hasAiCommandParameterReply } from "./ai-command-dispatch.js";
import { shouldSkipConversation } from "./ai-conversation-policy.js";
import { clarifyMentionedRecipient } from "./ai-speaker-context.js";
import { isWritingHelpRequest } from "./ai-router.js";
import { classifyMultiIntentQuestion } from "./ai-multi-intent.js";
import { isPotentialMixedRequest } from "./ai-gemini-multi-intent.js";
import { handleTransportDialogue } from "./transport-dialogue.js";
import { handleWeatherDialogue } from "./weather-dialogue.js";
import { handleMessageLookupRequest } from "./ai-message-retrieval.js";
import { handleChannelRecallRequest } from "./ai-channel-recall.js";
import { consumeTimeFollowUp, getAiResponseLanguage } from "./ai-conversation-history.js";
import { isBotMentioned } from "./ai-message-request.js";
import { type MessageHandlerContext } from "./message-handler-context.js";

// Image generation shortcut and natural-language AI routing for messages
// that do not start with the guild prefix or "/": explicit member mentions,
// quests, AI action plans, reminders, channel recall, personas, weather and
// transport dialogues, time follow-ups and self-photo requests. Extracted
// from the messageCreate pipeline without behaviour changes.

export async function handleNaturalMessageRouting(ctx: MessageHandlerContext): Promise<boolean> {
  const { openai, researchRetryPlanner, stripMentions, message, botId, content, guildPrefix, responseLang, chartReplyContext, isDm } = ctx;
  // --- Image generation ---
  if (content === "/image" || content.startsWith("/image ") || content === `${guildPrefix}image` || content.startsWith(`${guildPrefix}image `)) {
    const prompt = content.includes(" ") ? content.slice(content.indexOf(" ") + 1).trim() : "";
    const imageLanguage = getAiResponseLanguage(message.author.id, prompt, responseLang);
    await sendGeneratedImage(message, prompt, imageLanguage);
    return true;
  }


  if (!content.startsWith(guildPrefix) && !content.startsWith("/")) {
    const addressedToBot = isDm || Boolean(chartReplyContext) || (botId.length > 0 && isBotMentioned(message, botId));
    const cleanedContent = stripMentions(content);
    const chartRelatedContext = chartReplyContext
      ?? (addressedToBot ? getRecentChartFollowUpContext(message.channelId, message.author.id, cleanedContent) : null);
    const compactWritingRequest = addressedToBot && !chartRelatedContext && isWritingHelpRequest(cleanedContent)
      && !isExplicitResearchChartRequest(cleanedContent);
    if (addressedToBot && shouldSkipConversation(cleanedContent)) return true;
    if (addressedToBot && !compactWritingRequest && await handleExplicitMemberMention(message, botId, responseLang)) return true;
    if (addressedToBot && !compactWritingRequest && !commandSafety(cleanedContent) &&
      await handleNaturalQuestRequest(message, cleanedContent, openai)) return true;
    if (addressedToBot && !compactWritingRequest && await handleAiActionPlanRequest(
      message,
      cleanedContent,
      openai,
      getAiResponseLanguage(message.author.id, cleanedContent, responseLang),
    )) return true;
    if (addressedToBot && !compactWritingRequest && await handleExplicitConversationReminder(
      message,
      cleanedContent,
      getAiResponseLanguage(message.author.id, cleanedContent, responseLang),
    )) return true;
    if (addressedToBot && !compactWritingRequest && await clarifyMentionedRecipient(message, cleanedContent,
      getAiResponseLanguage(message.author.id, cleanedContent, responseLang))) return true;
    if (addressedToBot && !compactWritingRequest && await handleChannelRecallRequest(
      message,
      cleanedContent,
      getAiResponseLanguage(message.author.id, cleanedContent, responseLang),
    )) return true;
    if (addressedToBot && !compactWritingRequest && await handleMessageLookupRequest(
      message,
      cleanedContent,
      getAiResponseLanguage(message.author.id, cleanedContent, responseLang),
      botId,
    )) return true;
    if (!compactWritingRequest && !chartRelatedContext && await handleAiPersonaNaturalMessage(
      message,
      cleanedContent,
      openai,
      responseLang,
      addressedToBot,
      researchRetryPlanner,
    )) return true;
    const mixedCandidate = isPotentialMixedRequest(cleanedContent);
    // In servers, weather and transport follow-ups are still explicit bot
    // interactions: ambient messages must not trigger consent checks or
    // Discord's "typing" indicator.
    if (addressedToBot && !compactWritingRequest && !chartRelatedContext && !mixedCandidate && !classifyMultiIntentQuestion(cleanedContent) && await handleWeatherDialogue(message, cleanedContent,
      getAiResponseLanguage(message.author.id, cleanedContent, responseLang))) return true;
    if (addressedToBot && !compactWritingRequest && !mixedCandidate && await clarifyAmbiguousTransportRequest(message, cleanedContent, openai,
      getAiResponseLanguage(message.author.id, cleanedContent, responseLang))) return true;
    if (addressedToBot && !compactWritingRequest && !chartRelatedContext && !mixedCandidate && await handleTransportDialogue(message, cleanedContent,
      getAiResponseLanguage(message.author.id, cleanedContent, responseLang))) return true;
    // Route follow-ups have their own isolated context and must not become
    // city answers to a previous clock/time-zone question.
    const timeFollowUp = chartRelatedContext || compactWritingRequest ? null : await consumeTimeFollowUp(message, cleanedContent);
    if (timeFollowUp) { await message.reply(timeFollowUp); return true; }
    if (!compactWritingRequest && (addressedToBot || hasAiCommandParameterReply(message)) && await handleAiActionRequest(
      message, cleanedContent, openai,
      getAiResponseLanguage(message.author.id, cleanedContent, responseLang),
    )) return true;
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
      return true;
    }
  }
  return false;
}
