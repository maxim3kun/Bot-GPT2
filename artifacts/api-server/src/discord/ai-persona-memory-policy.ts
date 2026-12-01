import type {
  AiPersonaMemory,
  AiPersonaRecord,
  AiPersonaStyleCategory,
  AiPersonaStylePreferences,
  AiPersonaStyleValue,
  AiPersonaUserLearning,
} from "../lib/db.js";

export const MAXIME_CREATOR_CONTRIBUTION_CONSENT_VERSION = 1;
export const MAXIME_PRIVATE_QUESTION_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1_000;
export const MAXIME_PRIVATE_QUESTION_EXPIRY_MS = 30 * 24 * 60 * 60 * 1_000;

function ownerLearning(persona: AiPersonaRecord, userId: string): AiPersonaUserLearning | undefined {
  if (persona.name.trim().toLowerCase() !== "maxime" || userId !== persona.ownerId) return undefined;
  return persona.userLearning?.find((learning) => learning.userId === userId);
}

function hasUnexpiredPrivateQuestion(learning: AiPersonaUserLearning, nowMs: number): boolean {
  if (!learning.pendingPrivateQuestion) return false;
  const pendingAt = Date.parse(learning.pendingPrivateQuestionAt ?? "");
  return Number.isFinite(pendingAt) && nowMs - pendingAt < MAXIME_PRIVATE_QUESTION_EXPIRY_MS;
}

export function canConsiderMaximePrivateQuestion(
  persona: AiPersonaRecord,
  userId: string,
  nowMs: number,
): boolean {
  const learning = ownerLearning(persona, userId);
  if (!learning?.learningConsent || !learning.privateQuestionsEnabled || hasUnexpiredPrivateQuestion(learning, nowMs)) {
    return false;
  }
  const lastCheckAt = Date.parse(learning.lastPrivateQuestionCheckAt ?? "");
  const lastAskedAt = Date.parse(learning.lastPrivateQuestionAt ?? "");
  const lastAttemptAt = Math.max(
    Number.isFinite(lastCheckAt) ? lastCheckAt : Number.NEGATIVE_INFINITY,
    Number.isFinite(lastAskedAt) ? lastAskedAt : Number.NEGATIVE_INFINITY,
  );
  return !Number.isFinite(lastAttemptAt) || nowMs - lastAttemptAt >= MAXIME_PRIVATE_QUESTION_COOLDOWN_MS;
}

export function canSendMaximePrivateQuestion(
  persona: AiPersonaRecord,
  userId: string,
  nowMs: number,
): boolean {
  const learning = ownerLearning(persona, userId);
  if (!learning?.learningConsent || !learning.privateQuestionsEnabled || hasUnexpiredPrivateQuestion(learning, nowMs)) {
    return false;
  }
  const lastAskedAt = Date.parse(learning.lastPrivateQuestionAt ?? "");
  return !Number.isFinite(lastAskedAt) || nowMs - lastAskedAt >= MAXIME_PRIVATE_QUESTION_COOLDOWN_MS;
}

export type PrivateQuestionReplyAction = "answer" | "skip" | "stop";

export function privateQuestionReplyAction(text: string): PrivateQuestionReplyAction {
  const normalized = text.trim()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[’']/g, " ")
    .replace(/[.!?]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const stopRequests = new Set([
    "stop",
    "stop asking",
    "stop asking me",
    "stop asking me questions",
    "stop sending me questions",
    "dont ask again",
    "dont ask me again",
    "don t ask again",
    "don t ask me again",
    "ne m envoie plus de questions",
    "n envoie plus de questions",
    "arrete de m envoyer des questions",
    "ne me pose plus de questions",
    "arrete de me demander",
    "arrete les questions privees",
    "desactive les questions privees",
    "no me preguntes mas",
    "deja de preguntarme",
    "nao me perguntes mais",
  ]);
  if (stopRequests.has(normalized)) return "stop";
  if ([
    "passer",
    "skip",
    "ignorer",
    "annuler",
    "pas maintenant",
    "non merci",
    "je prefere ne pas repondre",
    "je ne souhaite pas repondre",
    "je ne veux pas repondre",
    "pas envie de repondre",
    "not now",
    "no thanks",
    "prefer not to answer",
    "prefer not to say",
  ].includes(normalized)) return "skip";
  return "answer";
}

export function disableMaximePrivateQuestions(learning: AiPersonaUserLearning): void {
  learning.privateQuestionsEnabled = false;
  learning.pendingPrivateQuestion = undefined;
  learning.pendingPrivateQuestionMessageId = undefined;
  learning.pendingPrivateQuestionAt = undefined;
}

export function parsePersonaLearnArguments(args: string[]): { selector: string; mode?: string } {
  const last = args.at(-1)?.toLowerCase();
  const penultimate = args.at(-2)?.toLowerCase();
  if (penultimate === "dm" && ["on", "off"].includes(last ?? "")) {
    return { selector: args.slice(0, -2).join(" ").trim(), mode: `dm_${last}` };
  }
  if (penultimate === "contribute" && last === "off") {
    return { selector: args.slice(0, -2).join(" ").trim(), mode: "contribute_off" };
  }
  if (last && ["confirm", "confirmer", "revoke", "retirer"].includes(last)) {
    return { selector: args.slice(0, -1).join(" ").trim(), mode: last };
  }
  return { selector: args.join(" ").trim() };
}

export function hasMaximeCreatorContributionConsent(persona: AiPersonaRecord, userId: string): boolean {
  if (persona.name.trim().toLowerCase() !== "maxime" || userId === persona.ownerId) return false;
  const learning = persona.userLearning?.find((item) => item.userId === userId);
  return Boolean(
    learning?.learningConsent
    && learning.creatorContributionConsentVersion === MAXIME_CREATOR_CONTRIBUTION_CONSENT_VERSION,
  );
}

export function getMaximeCreatorObservationsForViewer(
  persona: AiPersonaRecord,
  viewerId: string,
): AiPersonaMemory[] {
  if (persona.name.trim().toLowerCase() !== "maxime" || viewerId !== persona.ownerId) return [];
  return (persona.userLearning ?? [])
    .filter((learning) =>
      learning.userId !== persona.ownerId
      && learning.learningConsent
      && learning.creatorContributionConsentVersion === MAXIME_CREATOR_CONTRIBUTION_CONSENT_VERSION)
    .flatMap((learning) => learning.creatorObservations ?? [])
    .sort((a, b) => b.interestScore - a.interestScore || b.createdAt.localeCompare(a.createdAt))
    .slice(0, 20);
}

export function parseScoredMemories(
  content: string,
  sample: Array<{ messageId: string; text: string }>,
): {
  memories: AiPersonaMemory[];
  creatorObservations: AiPersonaMemory[];
  styleUpdates: Array<{ messageId: string; preferences: AiPersonaStylePreferences }>;
  privateQuestion?: string;
} | null {
  const start = content.indexOf("{");
  const end = content.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(content.slice(start, end + 1)) as {
      items?: Array<{ index?: unknown; score?: unknown; summary?: unknown; creatorObservation?: unknown; style?: unknown }>;
      privateQuestion?: unknown;
    };
    if (!Array.isArray(parsed.items)) return null;
    const now = new Date().toISOString();
    const seen = new Set<number>();
    const memories: AiPersonaMemory[] = [];
    const creatorObservations: AiPersonaMemory[] = [];
    const styleUpdates: Array<{ messageId: string; preferences: AiPersonaStylePreferences }> = [];
    const validStyles: Record<AiPersonaStyleCategory, AiPersonaStyleValue[]> = {
      brevity: ["concise", "detailed"],
      warmth: ["warm", "neutral"],
      humor: ["playful", "serious"],
      questions: ["more", "fewer"],
      formality: ["informal", "formal"],
    };
    for (const item of parsed.items) {
      const index = Number(item.index);
      const score = Number(item.score);
      const summary = typeof item.summary === "string" ? item.summary.trim().slice(0, 300) : "";
      if (!Number.isInteger(index) || index < 0 || index >= sample.length || seen.has(index)) continue;
      seen.add(index);
      if (Number.isFinite(score) && score >= 0 && score <= 10 && summary) {
        memories.push({
          messageId: sample[index]!.messageId,
          summary,
          interestScore: Math.floor(score),
          createdAt: now,
        });
      }
      const creatorObservation = typeof item.creatorObservation === "string"
        ? item.creatorObservation.trim().slice(0, 300)
        : "";
      if (Number.isFinite(score) && score >= 6 && score <= 10 && creatorObservation) {
        creatorObservations.push({
          messageId: sample[index]!.messageId,
          summary: creatorObservation,
          interestScore: Math.floor(score),
          createdAt: now,
        });
      }
      const rawStyle = item.style && typeof item.style === "object"
        ? item.style as Record<string, unknown>
        : {};
      const preferences: AiPersonaStylePreferences = {};
      for (const category of Object.keys(validStyles) as AiPersonaStyleCategory[]) {
        const value = rawStyle[category];
        if (typeof value === "string" && validStyles[category].includes(value as AiPersonaStyleValue)) {
          preferences[category] = value as AiPersonaStyleValue;
        }
      }
      if (Object.keys(preferences).length > 0) {
        styleUpdates.push({ messageId: sample[index]!.messageId, preferences });
      }
    }
    const rawQuestion = typeof parsed.privateQuestion === "string"
      ? parsed.privateQuestion.trim().slice(0, 250)
      : "";
    const normalizedQuestion = rawQuestion.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
    const unsafeQuestionPatterns = [
      /\b(address|adresse|phone|telephone|email|where do you live|where are you|where are you from|what country (?:do you live in|are you from)|precise location|exact location|location exacte|quel pays (?:habites|vis)|ou habites|donde vives|que edad|how old|quel age|age|health\w*|sant\w*|salud\w*|diagnos\w*|medical\w*|relig\w*|politic\w*|politique\w*|sexual\w*|sexuel\w*|orientation sexuelle|race|racial|ethni\w*|salary|salaire|revenu|financial|financier|sueldo|salario|ingreso|direccion|morada|endereco|indirizzo|anschrift)\b/i,
      /\b(pregnan\w*|gender identity|identite de genre|identidad de genero|geschlechtsidentitat|identita di genere|disabil\w*|discapac\w*|handicap|behinder\w*|invalidita\w*)\b/i,
      /\b(wo wohnst|wie alt|gesund\w*|gehalt|einkommen|finanz\w*|rasse|ethnisch|waar woon|leeftijd|salaris|dove vivi|eta|salute|sessual\w*|stipendio|reddito|onde mora|idade|renda|financeir\w*|raca|raza|gdzie mieszkasz|ile masz lat|wiek|zdrow\w*|pensj\w*|zarobk\w*|rasa|etnic\w*|gde zhivesh|vozrast|zdorov\w*|zarplat\w*|dohod)\b/i,
      /住所|電話|メール|どこに住ん|年齢|健康|診断|宗教|政治|性的|給料|金融|人種|民族/,
      /адрес|телефон|почт|где (?:ты )?жив|возраст|здоров|диагноз|религи|полит|сексуал|зарплат|финанс|этнич|доход/i,
    ];
    const unsafeQuestion = unsafeQuestionPatterns.some((pattern) =>
      pattern.test(normalizedQuestion) || pattern.test(rawQuestion));
    const privateQuestion = /[?？]$/u.test(rawQuestion)
      && !unsafeQuestion
      && !/<@|@everyone|@here|https?:\/\//i.test(rawQuestion)
      ? rawQuestion
      : undefined;
    return {
      memories,
      creatorObservations,
      styleUpdates,
      ...(privateQuestion ? { privateQuestion } : {}),
    };
  } catch {
    return null;
  }
}
