import { Client, Message } from "discord.js";
import OpenAI from "openai";
import { type ResearchRetryPlanner } from "./ai-research-retry.js";
import {
  type AnswerAiQuestion, type HandleCustomResearchChart, type HandleOfficialResearchChart, type RunInFlightAiRequest,
} from "./ai-question-answerer.js";
import { getChartContextFromReply } from "./ai-chart-context.js";
import { getEffectiveLanguage } from "./effective-language.js";

// Shared dependencies and per-message values for the messageCreate pipeline.
// The pipeline in message-create-handler.ts builds one context per message and
// passes it to each sub-handler in the original evaluation order; every
// sub-handler returns true when it handled the message (the pipeline stops)
// and false to let the next stage run.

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

export interface MessageHandlerContext extends MessageCreateHandlerDeps {
  message: Message;
  botId: string;
  content: string;
  guildPrefix: string;
  responseLang: ReturnType<typeof getEffectiveLanguage>;
  chartReplyContext: ReturnType<typeof getChartContextFromReply>;
  isDm: boolean;
}

export interface PrefixCommandContext extends MessageHandlerContext {
  command: string | undefined;
  args: string[];
}
