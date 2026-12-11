import type { Message } from "discord.js";
import { logger } from "../lib/logger";
import { getEffectiveLanguage } from "./effective-language.js";
import { AiInFlightRequestRegistry, aiInFlightNotice, type AiInFlightRequestIdentity } from "./ai-inflight-requests.js";

// ── AI question answerer: in-flight requests ────────────────────────────────
// One registry per answerer instance, exactly as when this closure lived
// inside createAiQuestionAnswerer.

export function createRunInFlightAiRequest() {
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
  return runInFlightAiRequest;
}
