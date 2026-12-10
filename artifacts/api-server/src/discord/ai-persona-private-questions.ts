import {
  type Message,
} from "discord.js";
import {
  type OpenAI,
} from "openai";
import {
  getAiPersona,
  isDbReady,
  listAiPersonasOwnedBy,
  saveAiPersona,
  type AiPersonaRecord,
} from "../lib/db.js";
import {
  logger,
} from "../lib/logger.js";
import {
  isBotOwner,
} from "./owner.js";
import {
  rememberConversationTurn,
} from "./ai-conversation-memory.js";
import {
  safeSummaryInput,
} from "./ai-conversation-memory-policy.js";
import {
  requireConsent,
} from "./ai-consent.js";
import {
  type UserLang,
} from "./user-lang-store.js";
import {
  canConsiderMaximePrivateQuestion,
  canSendMaximePrivateQuestion,
  disableMaximePrivateQuestions,
  MAXIME_PRIVATE_QUESTION_EXPIRY_MS,
  hasMaximeCreatorContributionConsent,
  MAXIME_CREATOR_CONTRIBUTION_CONSENT_VERSION,
  privateQuestionReplyAction,
} from "./ai-persona-memory-policy.js";
import {
  getPersonaUserLearning,
  hasPersonaLearningConsent,
  localized,
  migrateMaximeCreatorLegacyLearning,
  resolvePersona,
  safeReply,
  withPersonaMemoryLock,
} from "./ai-persona-core.js";
import {
  saveRankedPersonaMemories,
  scorePersonaMemories,
} from "./ai-persona-memory.js";

export async function claimMaximePrivateQuestionCheck(personaId: string, userId: string): Promise<boolean> {
  return withPersonaMemoryLock(personaId, async () => {
    const current = await getAiPersona(personaId);
    const learning = current?.userLearning?.find((item) => item.userId === userId);
    if (!current || !learning || !canConsiderMaximePrivateQuestion(current, userId, Date.now())) return false;
    learning.lastPrivateQuestionCheckAt = new Date().toISOString();
    learning.updatedAt = learning.lastPrivateQuestionCheckAt;
    await saveAiPersona(current);
    return true;
  });
}

export async function askMaximeCreatorPrivately(
  message: Message,
  persona: AiPersonaRecord,
  question: string,
  language: UserLang,
): Promise<void> {
  const safeQuestion = question.trim().slice(0, 250);
  if (
    persona.name.trim().toLowerCase() !== "maxime"
    || message.author.id !== persona.ownerId
    || !/[?？]$/u.test(safeQuestion)
  ) return;

  const now = new Date();
  const nowMs = now.getTime();
  const claimed = await withPersonaMemoryLock(persona.id, async () => {
    const current = await getAiPersona(persona.id);
    const learning = current?.userLearning?.find((item) => item.userId === message.author.id);
    if (!current || !learning || !canSendMaximePrivateQuestion(current, message.author.id, nowMs)) return null;

    learning.pendingPrivateQuestion = safeQuestion;
    learning.pendingPrivateQuestionAt = now.toISOString();
    learning.pendingPrivateQuestionMessageId = undefined;
    learning.lastPrivateQuestionAt = now.toISOString();
    learning.updatedAt = now.toISOString();
    await saveAiPersona(current);
    return { personaId: current.id, question: safeQuestion };
  });
  if (!claimed) return;

  const body = localized(
    language,
    `🤫 **Question privée de MaximeGPT**\n\n${claimed.question}\n\nRéponds à ce message; seuls les éléments utiles et non sensibles pourront enrichir ta mémoire privée de Maxime. Réponds « passer » pour ignorer cette question, ou « stop » pour désactiver les prochaines.`,
    `🤫 **A private question from MaximeGPT**\n\n${claimed.question}\n\nReply to this message; only useful, non-sensitive details may be added to your private Maxime memory. Reply “skip” to ignore this question, or “stop” to turn off future questions.`,
  );
  try {
    const sent = await message.author.send({ content: body, allowedMentions: { parse: [] } });
    await withPersonaMemoryLock(claimed.personaId, async () => {
      const current = await getAiPersona(claimed.personaId);
      const learning = current?.userLearning?.find((item) => item.userId === message.author.id);
      if (!current || current.ownerId !== message.author.id || !learning || learning.pendingPrivateQuestion !== claimed.question) return;
      learning.pendingPrivateQuestionMessageId = sent.id;
      learning.updatedAt = new Date().toISOString();
      await saveAiPersona(current);
    });
  } catch {
    logger.info({ personaId: claimed.personaId }, "Maxime's private clarification question could not be delivered");
    await withPersonaMemoryLock(claimed.personaId, async () => {
      const current = await getAiPersona(claimed.personaId);
      const learning = current?.userLearning?.find((item) => item.userId === message.author.id);
      if (!current || current.ownerId !== message.author.id || !learning || learning.pendingPrivateQuestion !== claimed.question) return;
      disableMaximePrivateQuestions(learning);
      learning.updatedAt = new Date().toISOString();
      await saveAiPersona(current);
    });
  }
}

export async function rememberPersonaTurn(
  message: Message,
  persona: AiPersonaRecord,
  prompt: string,
  openai: OpenAI | null,
  language: UserLang,
): Promise<void> {
  if (!openai || !isDbReady()) return;
  if (message.author.id === persona.ownerId && migrateMaximeCreatorLegacyLearning(persona)) {
    await saveAiPersona(persona);
  }
  if (!hasPersonaLearningConsent(persona, message.author.id)) return;
  const messageId = message.id;
  const userLearning = getPersonaUserLearning(persona, message.author.id);
  const processedIds = new Set([
    ...(userLearning?.processedMessageIds ?? []),
    ...(message.author.id === persona.ownerId
      ? persona.processedMessageIds ?? persona.learnedMessageIds
      : []),
  ]);
  if (processedIds.has(messageId)) return;
  const text = prompt.trim()
    .replace(/<@!?(\d+)>/g, "[mention]")
    .replace(/<@&\d+>/g, "[role]")
    .replace(/<#\d+>/g, "[channel]")
    .replace(/@everyone|@here/gi, "@[group]")
    .slice(0, 500);
  if (!text) return;
  try {
    const sample = [{ messageId, text }];
    const isMaximePersona = persona.name.trim().toLowerCase() === "maxime";
    const isCreator = message.author.id === persona.ownerId;
    const ownerLearning = isCreator ? getPersonaUserLearning(persona, message.author.id) : undefined;
    const privateQuestionEnabled = Boolean(ownerLearning?.privateQuestionsEnabled);
    const mayCheckPrivateQuestion = isMaximePersona && isCreator && privateQuestionEnabled
      ? await claimMaximePrivateQuestionCheck(persona.id, message.author.id)
      : false;
    const knownCreatorMemories = isCreator
      ? [
          ...(ownerLearning?.knowledgeMemories ?? []),
          ...(persona.userLearning ?? [])
            .filter((learning) => learning.userId !== persona.ownerId
              && learning.learningConsent
              && learning.creatorContributionConsentVersion === MAXIME_CREATOR_CONTRIBUTION_CONSENT_VERSION)
            .flatMap((learning) => learning.creatorObservations ?? []),
        ].map((memory) => memory.summary)
      : [];
    const scoring = await scorePersonaMemories(openai, sample, {
      allowNonSensitiveFriendContext: isMaximePersona && isCreator,
      captureCreatorObservations: isMaximePersona
        && !isCreator
        && hasMaximeCreatorContributionConsent(persona, message.author.id),
      privateQuestionEnabled: mayCheckPrivateQuestion,
      privateQuestionLanguage: language,
      existingOwnerMemories: knownCreatorMemories,
    });
    if (!scoring) {
      logger.warn({ personaId: persona.id, messageId }, "Persona conversation memory scoring returned invalid output");
      return;
    }
    await saveRankedPersonaMemories(persona, message.author.id, sample, scoring);
    if (mayCheckPrivateQuestion && scoring.privateQuestion) {
      await askMaximeCreatorPrivately(message, persona, scoring.privateQuestion, language);
    }
  } catch (error) {
    logger.warn({ error, personaId: persona.id, messageId }, "Could not store a persona conversation memory");
  }
}

export async function maybeAskMainAssistantCreatorPrivately(
  message: Message,
  request: string,
  answer: string,
  openai: OpenAI | null,
  language: UserLang,
): Promise<void> {
  if (!openai || !isDbReady() || !isBotOwner(message.author.id)) return;
  const safeRequest = safeSummaryInput(request)?.slice(0, 1_500);
  const safeAnswer = safeSummaryInput(answer)?.slice(0, 1_500);
  if (!safeRequest || !safeAnswer) return;

  try {
    const persona = resolvePersona(await listAiPersonasOwnedBy(message.author.id), "Maxime");
    if (!persona || persona.name.trim().toLowerCase() !== "maxime") return;
    const ownerLearning = getPersonaUserLearning(persona, message.author.id);
    if (!ownerLearning?.learningConsent || !ownerLearning.privateQuestionsEnabled) return;
    if (!await claimMaximePrivateQuestionCheck(persona.id, message.author.id)) return;

    const scoring = await scorePersonaMemories(openai, [{
      messageId: message.id,
      text: safeRequest.slice(0, 500),
    }], {
      allowNonSensitiveFriendContext: false,
      privateQuestionEnabled: true,
      privateQuestionLanguage: language,
      existingOwnerMemories: (ownerLearning.knowledgeMemories ?? []).map((memory) => memory.summary),
      privateQuestionContext: { request: safeRequest, answer: safeAnswer },
    });
    if (scoring?.privateQuestion) {
      await askMaximeCreatorPrivately(message, persona, scoring.privateQuestion, language);
    }
  } catch (error) {
    logger.warn({ error }, "Could not consider a private main-assistant clarification");
  }
}

export async function clearMaximePrivateQuestion(personaId: string, ownerId: string): Promise<void> {
  await withPersonaMemoryLock(personaId, async () => {
    const current = await getAiPersona(personaId);
    const learning = current?.userLearning?.find((item) => item.userId === ownerId);
    if (!current || !learning) return;
    learning.pendingPrivateQuestion = undefined;
    learning.pendingPrivateQuestionMessageId = undefined;
    learning.pendingPrivateQuestionAt = undefined;
    learning.updatedAt = new Date().toISOString();
    await saveAiPersona(current);
  });
}

export async function handleMaximePrivateQuestionAnswer(
  message: Message,
  text: string,
  openai: OpenAI | null,
  language: UserLang,
): Promise<boolean> {
  if (!message.channel.isDMBased() || !message.reference?.messageId || !text.trim()) return false;
  const persona = resolvePersona(await listAiPersonasOwnedBy(message.author.id), "Maxime");
  if (!persona || persona.name.trim().toLowerCase() !== "maxime") return false;
  const learning = getPersonaUserLearning(persona, message.author.id);
  if (!learning?.pendingPrivateQuestionMessageId
    || learning.pendingPrivateQuestionMessageId !== message.reference.messageId) return false;

  const pendingAt = Date.parse(learning.pendingPrivateQuestionAt ?? "");
  if (!Number.isFinite(pendingAt) || Date.now() - pendingAt >= MAXIME_PRIVATE_QUESTION_EXPIRY_MS) {
    await clearMaximePrivateQuestion(persona.id, message.author.id);
    await safeReply(message, localized(language, "Cette question privée a expiré; elle n’a pas été enregistrée.", "That private question expired; no answer was saved."));
    return true;
  }
  const replyAction = privateQuestionReplyAction(text);
  if (replyAction === "stop") {
    const disabled = await withPersonaMemoryLock(persona.id, async () => {
      const current = await getAiPersona(persona.id);
      const currentLearning = current?.userLearning?.find((item) => item.userId === message.author.id);
      if (!current || !currentLearning) return false;
      disableMaximePrivateQuestions(currentLearning);
      currentLearning.updatedAt = new Date().toISOString();
      await saveAiPersona(current);
      return true;
    });
    await safeReply(message, localized(
      language,
      disabled
        ? "✅ D’accord, je désactive les prochaines questions privées. Aucune réponse n’a été enregistrée."
        : "Cette question n’est plus active; aucune réponse n’a été enregistrée.",
      disabled
        ? "✅ Okay, I’ve turned off future private questions. No answer was saved."
        : "This question is no longer active; no answer was saved.",
    ));
    return true;
  }
  if (replyAction === "skip") {
    await clearMaximePrivateQuestion(persona.id, message.author.id);
    await safeReply(message, localized(language, "D’accord, je passe cette question sans rien enregistrer.", "Okay, I’ll skip this question without saving anything."));
    return true;
  }
  if (!await requireConsent(message, language)) return true;
  if (!openai) {
    await safeReply(message, localized(language, "Je ne peux pas traiter cette réponse maintenant; rien n’a été enregistré.", "I can't process this answer right now; nothing was saved."));
    return true;
  }

  const sample = [{ messageId: `maxime-answer-${message.id}`.slice(0, 64), text: text.trim().slice(0, 500) }];
  const scoring = await scorePersonaMemories(openai, sample, {
    allowNonSensitiveFriendContext: true,
    privateQuestionEnabled: false,
  });
  if (!scoring) {
    await safeReply(message, localized(language, "L’analyse a échoué; ta réponse n’a pas été enregistrée. Réessaie en répondant au même message.", "Analysis failed; your answer was not saved. Reply to the same question again to retry."));
    return true;
  }
  await saveRankedPersonaMemories(persona, message.author.id, sample, scoring);
  rememberConversationTurn(message, text, openai, false);
  await clearMaximePrivateQuestion(persona.id, message.author.id);
  await safeReply(message, localized(
    language,
    "✅ Merci, j’ai traité ta réponse. Seuls les éléments utiles et non sensibles sont conservés dans ta mémoire privée.",
    "✅ Thanks, I processed your answer. Only useful, non-sensitive details are kept in your private memory.",
  ));
  return true;
}
