import type { Message } from "discord.js";
import type { botText } from "./bot-i18n.js";
import { currentAiRequestTraceId, withAiRequestTrace } from "./ai-request-tracing.js";
import type { AiRequestTraceMode } from "./ai-observability-policy.js";
import type { CommandOptions } from "./ai-command-dispatch.js";
import type { AiQuestionAnswererDeps } from "./ai-question-answerer-core.js";
import { createRunInFlightAiRequest } from "./ai-question-answerer-inflight.js";
import { handleCustomResearchChart } from "./ai-question-answerer-custom-chart.js";
import { createHandleOfficialResearchChart } from "./ai-question-answerer-official-chart.js";
import { routeAiQuestion } from "./ai-question-answerer-routing.js";
import { answerAiQuestionWithModel } from "./ai-question-answerer-model.js";

// ── AI question answerer ─────────────────────────────────────────────────────
// In-flight AI request registry, custom/official research-chart handling and
// the prefixed AI question pipeline (routing, research, memory, delivery).
// Extracted from bot.ts without behaviour changes; the shared runtime
// dependencies are injected by the bot entry point. The implementation lives
// in the ai-question-answerer-*.ts modules; this file only assembles them
// and re-exports the public API.

export type { AiQuestionAnswererDeps };
export { sendTypingQuietly } from "./ai-question-answerer-core.js";

export function createAiQuestionAnswerer(deps: AiQuestionAnswererDeps) {
  const { openai, researchRetryPlanner, stripMentions, getBotUserId } = deps;

  const runInFlightAiRequest = createRunInFlightAiRequest();
  const handleOfficialResearchChart = createHandleOfficialResearchChart(researchRetryPlanner);

  const answerAiQuestionInner = async (
    message: Message,
    userText: string,
    responseLang: Parameters<typeof botText>[0],
    prefix: string,
    commandOptions: CommandOptions = {},
  ): Promise<void> => {
    const routed = await routeAiQuestion(
      { openai, stripMentions },
      { handleCustomResearchChart, handleOfficialResearchChart },
      message,
      userText,
      responseLang,
      prefix,
      commandOptions,
    );
    if (routed.handled) return;
    await answerAiQuestionWithModel(
      { researchRetryPlanner, stripMentions, getBotUserId },
      message,
      userText,
      commandOptions,
      routed.context,
    );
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
