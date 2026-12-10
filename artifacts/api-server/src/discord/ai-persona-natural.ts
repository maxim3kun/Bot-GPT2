import {
  type Message,
} from "discord.js";
import {
  type OpenAI,
} from "openai";
import {
  getOrCreateGuildBullyPersona,
  isDbReady,
  listVisibleAiPersonas,
  type AiPersonaRecord,
  type AiPersonaSessionRecord,
} from "../lib/db.js";
import {
  logger,
} from "../lib/logger.js";
import {
  reportModuleFailure,
} from "./module-technician.js";
import {
  type ResearchRetryPlanner,
} from "./ai-research-retry.js";
import {
  requireConsent,
} from "./ai-consent.js";
import {
  type UserLang,
} from "./user-lang-store.js";
import {
  isPersonaCreationRequest,
  isPersonaPickerRequest,
} from "./ai-persona-intent-policy.js";
import {
  shouldHandlePersonaNaturalMessage,
  shouldPersonaHandleActiveSessionMessage,
} from "./ai-persona-session-policy.js";
import {
  hasMaximeCreatorContributionConsent,
} from "./ai-persona-memory-policy.js";
import {
  canEngageGuildBully,
  isBullyToneStopRequest,
} from "./ai-bully-policy.js";
import {
  escapeMarkdown,
  findVisiblePersona,
  hasPersonaLearningConsent,
  hasUsefulPersonaDescription,
  isPersonaDraftCancel,
  isPersonaStopRequest,
  loadPersonaSession,
  localized,
  parseGuidedPersonaDraft,
  parsePersonaStartRequest,
  persistPersonaSession,
  personaDraftQuestion,
  safeName,
  safeReply,
} from "./ai-persona-core.js";
import {
  createPersona,
  listPersonas,
} from "./ai-persona-management.js";
import {
  setPersonaAvatarFromAttachment,
} from "./ai-persona-avatar.js";
import {
  respondWithPersona,
} from "./ai-persona-respond.js";
import {
  handleMaximePrivateQuestionAnswer,
} from "./ai-persona-private-questions.js";

export async function startGuidedPersona(
  message: Message,
  text: string,
  openai: OpenAI | null,
  language: UserLang,
): Promise<void> {
  if (!openai) {
    await safeReply(message, localized(language, "Les fonctions IA ne sont pas configurées.", "AI features are not configured."));
    return;
  }
  if (!await requireConsent(message, language)) return;

  const draft = parseGuidedPersonaDraft(text);
  if (draft.name.length >= 2 && hasUsefulPersonaDescription(draft.description)) {
    await createPersona(message, [`${draft.name} | ${draft.description}`], openai, language, {
      allowPrivateInServer: true,
      autoActivate: true,
    });
    return;
  }
  const pendingDraft = {
    name: draft.name.length >= 2 ? draft.name : "",
    description: draft.description,
    waitingFor: draft.name.length >= 2 ? "description" as const : "name" as const,
  };
  await persistPersonaSession({
    userId: message.author.id,
    guildId: message.guildId,
    activePersonaId: null,
    pendingDraft,
  });
  await safeReply(message, personaDraftQuestion(pendingDraft, language));
}

export async function continueGuidedPersona(
  message: Message,
  session: AiPersonaSessionRecord,
  text: string,
  openai: OpenAI | null,
  language: UserLang,
): Promise<void> {
  const draft = session.pendingDraft!;
  if (isPersonaDraftCancel(text)) {
    await persistPersonaSession({ ...session, activePersonaId: null, pendingDraft: undefined });
    await safeReply(message, localized(language, "Création du persona annulée.", "Persona creation cancelled."));
    return;
  }

  if (draft.waitingFor === "name") {
    const parts = text.split("|");
    draft.name = safeName(parts[0] ?? "");
    if (parts.length > 1) draft.description = [draft.description, parts.slice(1).join(" | ")].filter(Boolean).join(" ").slice(0, 2_000);
  } else {
    draft.description = [draft.description, text].filter(Boolean).join(" ").slice(0, 2_000);
  }
  draft.waitingFor = draft.name.length >= 2 ? "description" : "name";

  if (draft.name.length < 2 || !hasUsefulPersonaDescription(draft.description)) {
    await persistPersonaSession({ ...session, activePersonaId: null, pendingDraft: draft });
    await safeReply(message, personaDraftQuestion(draft, language));
    return;
  }
  if (!openai) {
    await safeReply(message, localized(language, "Les fonctions IA ne sont pas configurées.", "AI features are not configured."));
    return;
  }
  await createPersona(message, [`${draft.name} | ${draft.description}`], openai, language, {
    allowPrivateInServer: true,
    autoActivate: true,
  });
}

export async function activatePersona(
  message: Message,
  selector: string,
  language: UserLang,
): Promise<void> {
  let target = selector.trim();
  if (target.toLowerCase() === "bully") {
    if (!message.guildId) {
      await safeReply(message, localized(
        language,
        "Bully est disponible uniquement dans un serveur. Utilise `!persona bully` dans le serveur voulu.",
        "Bully is only available in a server. Use `!persona bully` in the server you want.",
      ));
      return;
    }
    const bully = await getOrCreateGuildBullyPersona(message.guildId);
    await persistPersonaSession({
      userId: message.author.id,
      guildId: message.guildId,
      activePersonaId: bully.id,
      lastPersonaId: bully.id,
    });
    await safeReply(message, localized(
      language,
      "✅ Bully est activé uniquement pour toi dans ce serveur. Ses piques te visent uniquement et s’arrêtent avec `!persona stop` ou si tu lui demandes d’arrêter. Cela ne change pas les rappels de quêtes.",
      "✅ Bully is active only for you in this server. Its jabs are directed only at you and stop with `!persona stop` or when you ask it to stop. This does not change quest reminders.",
    ));
    return;
  }
  if (!target) {
    const session = await loadPersonaSession(message.author.id, message.guildId);
    target = session?.lastPersonaId ?? "";
  }
  if (!target) {
    await safeReply(message, localized(
      language,
      "Indique le nom du persona à démarrer : `!persona start <nom>`. Le dernier persona utilisé peut aussi être repris avec `!persona start`.",
      "Name the persona to start with `!persona start <name>`. You can also resume your last persona with `!persona start`.",
    ));
    return;
  }
  const persona = await findVisiblePersona(message, target);
  if (!persona) {
    await safeReply(message, localized(language, "Persona introuvable ou non accessible dans ce contexte.", "Persona not found or not accessible in this context."));
    return;
  }
  await persistPersonaSession({
    userId: message.author.id,
    guildId: message.guildId,
    activePersonaId: persona.id,
    lastPersonaId: persona.id,
  });
  const isMaximePersona = persona.name.trim().toLowerCase() === "maxime";
  const needsLearningConsent = !hasPersonaLearningConsent(persona, message.author.id)
    || (isMaximePersona
      && message.author.id !== persona.ownerId
      && !hasMaximeCreatorContributionConsent(persona, message.author.id));
  await safeReply(message, localized(
    language,
    `✅ **${escapeMarkdown(persona.name)}** est actif pour toi dans ce contexte. Envoie \`!persona stop\` pour revenir à MaximeGPT, puis \`!persona start\` pour reprendre ce persona.${needsLearningConsent ? ` ${isMaximePersona && message.author.id !== persona.ownerId ? `Tu peux lui parler sans mémoire. Lance \`!persona learn Maxime\` pour recevoir les détails en privé; confirme ensuite dans ce serveur si tu acceptes.` : `Pour qu’il retienne tes réponses, lance \`!persona learn ${persona.name}\`.`}` : ""}`,
    `✅ **${escapeMarkdown(persona.name)}** is active for you in this context. Use \`!persona stop\` to return to MaximeGPT, then \`!persona start\` to resume it.${needsLearningConsent ? ` ${isMaximePersona && message.author.id !== persona.ownerId ? `You can chat without memory. Run \`!persona learn Maxime\` to get the details privately; then confirm in this server if you agree.` : `To let it remember your replies, run \`!persona learn ${persona.name}\`.`}` : ""}`,
  ));
}

export async function findPersonaForReply(
  message: Message,
  activePersonaId: string | null | undefined,
): Promise<AiPersonaRecord | null> {
  if (!message.reference?.messageId) return null;
  const referenced = await message.fetchReference().catch(() => null);
  const botId = message.client.user?.id;
  if (!referenced || !botId || referenced.author.id !== botId) return null;
  const visiblePersonas = await listVisibleAiPersonas(message.guildId, message.author.id);
  return visiblePersonas.find((persona) =>
    persona.recentReplyMessageIds?.includes(referenced.id)
    && canEngageGuildBully(persona, activePersonaId),
  ) ?? null;
}

export async function handleAiPersonaNaturalMessage(
  message: Message,
  text: string,
  openai: OpenAI | null,
  language: UserLang,
  addressedToBot: boolean,
  retryPlanner?: ResearchRetryPlanner,
): Promise<boolean> {
  if (!shouldHandlePersonaNaturalMessage(message.channel.isDMBased(), addressedToBot)) return false;
  const cleaned = text.trim().slice(0, 1_500);
  const startRequest = parsePersonaStartRequest(cleaned);
  const wantsCreation = addressedToBot && isPersonaCreationRequest(cleaned);
  const wantsStart = addressedToBot && startRequest !== null;
  const wantsPicker = addressedToBot && isPersonaPickerRequest(cleaned);
  let hasPendingOrActiveSession = false;
  if (!isDbReady()) {
    if (wantsCreation || wantsStart || wantsPicker) {
      await safeReply(message, localized(
        language,
        "Les personas nécessitent MongoDB et ENCRYPTION_KEY. Rien n’a été modifié.",
        "Personas require MongoDB and ENCRYPTION_KEY. Nothing was changed.",
      ));
      return true;
    }
    return false;
  }

  try {
    if (await handleMaximePrivateQuestionAnswer(message, cleaned, openai, language)) return true;
    const session = await loadPersonaSession(message.author.id, message.guildId);
    hasPendingOrActiveSession = Boolean(session?.pendingDraft || session?.activePersonaId || session?.lastPersonaId);
    if (startRequest !== null && (addressedToBot || session?.activePersonaId)) {
      await activatePersona(message, startRequest, language);
      return true;
    }
    if (
      session?.activePersonaId
      && isBullyToneStopRequest(cleaned)
      && session.activePersonaId.startsWith("guild-bully:")
    ) {
      await persistPersonaSession({
        userId: message.author.id,
        guildId: message.guildId,
        activePersonaId: null,
        lastPersonaId: session.activePersonaId,
      });
      await safeReply(message, localized(
        language,
        "✅ J’arrête les piques et désactive Bully pour toi. MaximeGPT reprend.",
        "✅ I’m stopping the jabs and deactivating Bully for you. MaximeGPT is back.",
      ));
      return true;
    }
    if (addressedToBot && isPersonaStopRequest(cleaned)) {
      if (session?.activePersonaId) {
        await persistPersonaSession({
          userId: message.author.id,
          guildId: message.guildId,
          activePersonaId: null,
          lastPersonaId: session.activePersonaId,
        });
      }
      await safeReply(message, localized(
        language,
        session?.activePersonaId
          ? "✅ Persona arrêté. MaximeGPT reprend ; envoie `!persona start` pour reprendre ce persona."
          : "Aucun persona n’est actif. Utilise `!persona start <nom>` pour en démarrer un.",
        session?.activePersonaId
          ? "✅ Persona stopped. MaximeGPT is back; use `!persona start` to resume it."
          : "No persona is active. Use `!persona start <name>` to start one.",
      ));
      return true;
    }
    if (wantsCreation) {
      await startGuidedPersona(message, cleaned, openai, language);
      return true;
    }
    if (session?.pendingDraft) {
      await continueGuidedPersona(message, session, cleaned, openai, language);
      return true;
    }
    if (wantsPicker) {
      await listPersonas(message, language);
      return true;
    }

    if (session?.activePersonaId && isPersonaStopRequest(cleaned)) {
      await persistPersonaSession({
        userId: message.author.id,
        guildId: message.guildId,
        activePersonaId: null,
        lastPersonaId: session.activePersonaId,
      });
      if (addressedToBot || message.channel.isDMBased()) return false;
      await safeReply(message, localized(
        language,
        "✅ Persona arrêté. MaximeGPT reprend ; mentionne-moi si tu veux continuer la conversation.",
        "✅ Persona stopped. MaximeGPT is back; mention me to continue the conversation.",
      ));
      return true;
    }

    const repliedPersona = await findPersonaForReply(message, session?.activePersonaId);
    if (addressedToBot && message.attachments.size > 0) {
      const selectedPersona = session?.activePersonaId
        ? await findVisiblePersona(message, session.activePersonaId)
        : repliedPersona;
      if (!selectedPersona) {
        await safeReply(message, localized(
          language,
          "Active d’abord le persona à modifier, ou joins l’image à `!persona avatar <nom>`.",
          "Activate the persona you want to change, or attach the image to `!persona avatar <name>`.",
        ));
        return true;
      }
      if (repliedPersona) {
        await persistPersonaSession({
          userId: message.author.id,
          guildId: message.guildId,
          activePersonaId: selectedPersona.id,
        });
      }
      await setPersonaAvatarFromAttachment(message, selectedPersona, language);
      return true;
    }
    if (repliedPersona) {
      if (isPersonaStopRequest(cleaned)) {
        await persistPersonaSession({
          userId: message.author.id,
          guildId: message.guildId,
          activePersonaId: null,
        });
        if (addressedToBot || message.channel.isDMBased()) return false;
        await safeReply(message, localized(
          language,
          "✅ Persona arrêté. MaximeGPT reprend ; mentionne-moi si tu veux continuer la conversation.",
          "✅ Persona stopped. MaximeGPT is back; mention me to continue the conversation.",
        ));
        return true;
      }
      if (!cleaned) return false;
      await persistPersonaSession({
        userId: message.author.id,
        guildId: message.guildId,
        activePersonaId: repliedPersona.id,
      });
      await respondWithPersona(message, repliedPersona, cleaned, openai, language, true, retryPlanner);
      return true;
    }
    if (
      !session?.activePersonaId
      || !cleaned
      || !shouldPersonaHandleActiveSessionMessage(
        message.channel.isDMBased(),
        addressedToBot,
        Boolean(repliedPersona),
      )
    ) return false;

    const persona = await findVisiblePersona(message, session.activePersonaId);
    if (!persona) {
      await persistPersonaSession({
        userId: message.author.id,
        guildId: message.guildId,
        activePersonaId: null,
      });
      return false;
    }
    await respondWithPersona(message, persona, cleaned, openai, language, true, retryPlanner);
    return true;
  } catch (error) {
    logger.error({ err: error, userId: message.author.id }, "AI persona natural message failed");
    await reportModuleFailure(message, "ai", error);
    if (wantsCreation || wantsStart || wantsPicker || hasPendingOrActiveSession) {
      await safeReply(message, localized(
        language,
        wantsCreation
          ? "Une erreur a empêché la création du persona. Réessaie dans un instant."
          : "Une erreur a empêché la réponse de ton persona. Réessaie dans un instant.",
        wantsCreation
          ? "An error prevented persona creation. Please try again shortly."
          : "An error prevented your persona from responding. Please try again shortly.",
      ));
      return true;
    }
    return false;
  }
}
