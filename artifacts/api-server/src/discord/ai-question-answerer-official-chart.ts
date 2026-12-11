import type { Message } from "discord.js";
import { logger } from "../lib/logger";
import type { WebSearchResult } from "../lib/web-search.js";
import { measureAiRequestStage } from "./ai-request-tracing.js";
import { researchForTurn } from "./ai-research-service.js";
import type { ResearchRetryPlanner } from "./ai-research-retry.js";
import { replyWithDeterministicResearchChart } from "./ai-reply-helpers.js";
import type { UserLang } from "./user-lang-store.js";
import { sendTypingQuietly } from "./ai-question-answerer-core.js";

// ── AI question answerer: official research charts ──────────────────────────
// Explicit chart requests answered from researched evidence only, without AI
// estimates when the source research fails.

export function createHandleOfficialResearchChart(
  researchRetryPlanner: ResearchRetryPlanner | undefined,
) {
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
  return handleOfficialResearchChart;
}
