import type { Message } from "discord.js";
import type OpenAI from "openai";
import type { botText } from "./bot-i18n.js";
import type { getAiResponseLanguage } from "./ai-conversation-history.js";
import type { ActiveChartContext } from "./ai-chart-context.js";
import type { MultiIntentPlan } from "./ai-multi-intent.js";
import type { AiRoute } from "./ai-router.js";
import type { ResearchRetryPlanner } from "./ai-research-retry.js";
import type { UserLang } from "./user-lang-store.js";
import { isSendable } from "./message-utils.js";

// ── AI question answerer: shared types ──────────────────────────────────────
// Dependencies injected by the bot entry point, the typing helper and the
// explicit context handed from routing (ai-question-answerer-routing.ts) to
// the model phase (ai-question-answerer-model.ts). Split out of
// ai-question-answerer.ts without behaviour changes.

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

export type CustomResearchChartHandler = (
  message: Message,
  prompt: string,
  language: Parameters<typeof botText>[0],
) => Promise<boolean>;

export type OfficialResearchChartHandler = (
  message: Message,
  prompt: string,
  language: UserLang,
) => Promise<void>;

/**
 * State produced by routing once no direct/deterministic reply handled the
 * question. `openai` is non-null here: routing replies with the disabled
 * notice and stops before building this context when no client is configured.
 */
export interface AiQuestionContext {
  openai: OpenAI;
  prompt: string;
  aiResponseLang: ReturnType<typeof getAiResponseLanguage>;
  chartContext: ActiveChartContext | null;
  compactWritingRequest: boolean;
  alreadyModerated: boolean;
  route: AiRoute;
  suppressWebResearch: boolean;
  multiIntent: MultiIntentPlan | null;
  transportHandledSeparately: boolean;
}
