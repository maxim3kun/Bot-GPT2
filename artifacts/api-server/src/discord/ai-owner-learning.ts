import { randomUUID } from "node:crypto";
import {
  decrypt,
  encrypt,
  getAiOwnerLearningQuestionsCollection,
  hashUserId,
  isDbReady,
} from "../lib/db.js";
import { DISCORD_OWNER_ID, isBotOwner } from "./owner.js";

export type OwnerLearningSource = "general" | "uncertainty";
export type OwnerLearningStatus = "pending" | "answered" | "dismissed";
export type OwnerLearningTopic =
  | "research"
  | "statistics"
  | "transport"
  | "weather"
  | "time"
  | "mixed"
  | "general";

export interface OwnerLearningQuestion {
  id: string;
  templateKey: string;
  question: string;
  source: OwnerLearningSource;
  status: OwnerLearningStatus;
  createdAt: string;
  updatedAt: string;
}

interface LearningQuestionsDocument {
  _id: string;
  encryptedData: string;
  updatedAt: Date;
}

export type OwnerLearningLoadResult =
  | { available: true; questions: OwnerLearningQuestion[] }
  | { available: false; reason: "not-owner" | "unavailable" | "invalid-data" };

const MAX_QUESTIONS = 100;
const MAX_QUESTION_LENGTH = 220;

const GENERAL_QUESTIONS = [
  {
    key: "general:profile",
    question: "Quelle information importante sur MaximeGPT devrait-il mieux expliquer ?",
  },
  {
    key: "general:faq",
    question: "Quelle question fréquente mérite une réponse préparée et vérifiée ?",
  },
  {
    key: "general:server",
    question: "Quelle particularité d’un serveur le bot devrait-il mieux prendre en compte ?",
  },
  {
    key: "general:features",
    question: "Quelle fonctionnalité du bot devrait-il mieux expliquer aux membres ?",
  },
  {
    key: "general:correction",
    question: "Quelle erreur fréquente le bot devrait-il apprendre à éviter ?",
  },
] as const;

const UNCERTAINTY_QUESTIONS: Record<OwnerLearningTopic, { key: string; question: string }> = {
  research: {
    key: "uncertainty:research",
    question: "Quelle source fiable ou quel critère manque aux recherches que le bot ne peut pas vérifier ?",
  },
  statistics: {
    key: "uncertainty:statistics",
    question: "Quel périmètre et quelles sources le bot doit-il préciser pour les demandes de statistiques ?",
  },
  transport: {
    key: "uncertainty:transport",
    question: "Quelle couverture ou source officielle de transport manque au bot ?",
  },
  weather: {
    key: "uncertainty:weather",
    question: "Quelle information vérifiée manque aux réponses météo du bot ?",
  },
  time: {
    key: "uncertainty:time",
    question: "Quel réglage ou quelle précision aiderait le bot pour les demandes d’heure locale ?",
  },
  mixed: {
    key: "uncertainty:mixed",
    question: "Comment le bot devrait-il mieux organiser une demande qui mélange plusieurs sujets ?",
  },
  general: {
    key: "uncertainty:general",
    question: "Quelle précision aiderait le bot à mieux répondre aux questions générales restées incertaines ?",
  },
};

function ownerKey(ownerId: string): string {
  return hashUserId(ownerId);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function sanitizeOwnerLearningQuestions(value: unknown): OwnerLearningQuestion[] | null {
  if (!Array.isArray(value) || value.length > MAX_QUESTIONS) return null;
  const result: OwnerLearningQuestion[] = [];
  const ids = new Set<string>();
  const templateKeys = new Set<string>();
  const allowedQuestions = new Map<string, string>([
    ...GENERAL_QUESTIONS.map((item) => [item.key, item.question] as const),
    ...Object.values(UNCERTAINTY_QUESTIONS).map((item) => [item.key, item.question] as const),
  ]);

  for (const candidate of value) {
    if (!isPlainObject(candidate)) return null;
    const { id, templateKey, question, source, status, createdAt, updatedAt } = candidate;
    if (
      typeof id !== "string" || !/^[\da-f-]{8,80}$/iu.test(id) || ids.has(id)
      || typeof templateKey !== "string" || !allowedQuestions.has(templateKey) || templateKeys.has(templateKey)
      || typeof question !== "string" || question.trim().length < 8 || question.length > MAX_QUESTION_LENGTH
      || question.trim() !== allowedQuestions.get(templateKey)
      || /[\u0000-\u001f\u007f]/u.test(question)
      || (source !== "general" && source !== "uncertainty")
      || !templateKey.startsWith(source === "general" ? "general:" : "uncertainty:")
      || (status !== "pending" && status !== "answered" && status !== "dismissed")
      || typeof createdAt !== "string" || !Number.isFinite(Date.parse(createdAt))
      || typeof updatedAt !== "string" || !Number.isFinite(Date.parse(updatedAt))
    ) return null;
    ids.add(id);
    templateKeys.add(templateKey);
    result.push({
      id,
      templateKey,
      question: question.trim(),
      source,
      status,
      createdAt,
      updatedAt,
    });
  }
  return result;
}

export function classifyUnansweredTopic(prompt: string, mixed = false): OwnerLearningTopic {
  if (mixed) return "mixed";
  const text = prompt.normalize("NFKD").replace(/[\u0300-\u036f]/gu, "").toLowerCase();
  if (/\b(?:deces|morts|victimes|statistiques|statistics|casualties|fatalities)\b/u.test(text)) return "statistics";
  if (/\b(?:transport|train|metro|tram|bus|itineraire|route|station|gare)\b/u.test(text)) return "transport";
  if (/\b(?:meteo|weather|temperature|prevision)\b/u.test(text)) return "weather";
  if (/\b(?:heure|time|timezone|fuseau)\b/u.test(text)) return "time";
  if (/\b(?:cherche|recherche|source|actualite|news|internet|web|recent|latest)\b/u.test(text)) return "research";
  return "general";
}

async function withOwnerQueueLock<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const prior = queueLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  const queued = prior.then(() => current);
  queueLocks.set(key, queued);
  await prior;
  try {
    return await operation();
  } finally {
    release();
    if (queueLocks.get(key) === queued) queueLocks.delete(key);
  }
}

const queueLocks = new Map<string, Promise<void>>();

async function loadQuestions(ownerId: string): Promise<OwnerLearningLoadResult> {
  if (!isBotOwner(ownerId)) return { available: false, reason: "not-owner" };
  const collection = getAiOwnerLearningQuestionsCollection<LearningQuestionsDocument>();
  if (!isDbReady() || !collection) return { available: false, reason: "unavailable" };
  try {
    const document = await collection.findOne({ _id: ownerKey(ownerId) });
    if (!document) return { available: true, questions: [] };
    const parsed: unknown = JSON.parse(decrypt(document.encryptedData));
    const questions = sanitizeOwnerLearningQuestions(parsed);
    return questions
      ? { available: true, questions }
      : { available: false, reason: "invalid-data" };
  } catch {
    return { available: false, reason: "unavailable" };
  }
}

async function saveQuestions(ownerId: string, questions: OwnerLearningQuestion[]): Promise<boolean> {
  if (!isBotOwner(ownerId) || !isDbReady()) return false;
  const collection = getAiOwnerLearningQuestionsCollection<LearningQuestionsDocument>();
  const sanitized = sanitizeOwnerLearningQuestions(questions);
  if (!collection || !sanitized) return false;
  try {
    await collection.updateOne(
      { _id: ownerKey(ownerId) },
      { $set: { encryptedData: encrypt(JSON.stringify(sanitized)), updatedAt: new Date() } },
      { upsert: true },
    );
    return true;
  } catch {
    return false;
  }
}

function newQuestion(templateKey: string, question: string, source: OwnerLearningSource, now: string): OwnerLearningQuestion {
  return {
    id: randomUUID(),
    templateKey,
    question,
    source,
    status: "pending",
    createdAt: now,
    updatedAt: now,
  };
}

async function addIfMissing(
  ownerId: string,
  entries: readonly { key: string; question: string }[],
  source: OwnerLearningSource,
): Promise<boolean> {
  return withOwnerQueueLock(ownerKey(ownerId), async () => {
    const stored = await loadQuestions(ownerId);
    if (!stored.available) return false;
    const seen = new Set(stored.questions.map((item) => item.templateKey));
    const now = new Date().toISOString();
    const additions = entries
      .filter((entry) => !seen.has(entry.key))
      .map((entry) => newQuestion(entry.key, entry.question, source, now));
    if (!additions.length) return true;
    return saveQuestions(ownerId, [...stored.questions, ...additions].slice(-MAX_QUESTIONS));
  });
}

export async function ensureGeneralOwnerLearningQuestions(ownerId: string): Promise<boolean> {
  return addIfMissing(ownerId, GENERAL_QUESTIONS, "general");
}

export async function recordOwnerLearningGap(topic: OwnerLearningTopic): Promise<void> {
  if (!Object.hasOwn(UNCERTAINTY_QUESTIONS, topic)) return;
  const suggestion = UNCERTAINTY_QUESTIONS[topic];
  await addIfMissing(DISCORD_OWNER_ID, [suggestion], "uncertainty");
}

export async function listOwnerLearningQuestions(ownerId: string): Promise<OwnerLearningLoadResult> {
  const loaded = await loadQuestions(ownerId);
  if (!loaded.available) return loaded;
  return { available: true, questions: loaded.questions.filter((item) => item.status === "pending") };
}

export async function setOwnerLearningQuestionStatus(
  ownerId: string,
  id: string,
  status: Extract<OwnerLearningStatus, "answered" | "dismissed">,
): Promise<boolean> {
  return withOwnerQueueLock(ownerKey(ownerId), async () => {
    const stored = await loadQuestions(ownerId);
    if (!stored.available) return false;
    const target = stored.questions.find((item) => item.id === id && item.status === "pending");
    if (!target) return false;
    const next = stored.questions.map((item) =>
      item.id === id ? { ...item, status, updatedAt: new Date().toISOString() } : item,
    );
    return saveQuestions(ownerId, next);
  });
}

export function ownerLearningQuestionSourceLabel(source: OwnerLearningSource): string {
  return source === "general" ? "Question générale" : "Réponse incertaine";
}
