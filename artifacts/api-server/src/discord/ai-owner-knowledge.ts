import type { Message } from "discord.js";
import { decrypt, encrypt, getAiOwnerKnowledgeCollection, hashUserId, isDbReady } from "../lib/db.js";
import { logger } from "../lib/logger.js";
import { isBotOwner } from "./owner.js";
import type { UserLang } from "./user-lang-store.js";

export const OWNER_KNOWLEDGE_CATEGORIES = [
  "FAQ",
  "MaximeGPT",
  "Serveur",
  "Fonctionnalités",
  "Correction",
] as const;

export type OwnerKnowledgeVisibility = "public" | "private";
export type OwnerAnswerDetail = "concise" | "balanced" | "detailed";
export type OwnerReplyTone = "warm" | "neutral" | "playful";

export interface OwnerKnowledgeEntry {
  id: string;
  question: string;
  aliases: string[];
  answer: string;
  category: string;
  visibility: OwnerKnowledgeVisibility;
  createdAt: string;
  updatedAt: string;
}

export interface OwnerAiPreferences {
  detail?: OwnerAnswerDetail;
  tone?: OwnerReplyTone;
}

export interface OwnerKnowledgeData {
  entries: OwnerKnowledgeEntry[];
  aiPreferences: OwnerAiPreferences;
}

interface OwnerKnowledgeDocument {
  _id: string;
  encryptedData: string;
  updatedAt: Date;
}

export type OwnerKnowledgeLoadResult =
  | { available: true; data: OwnerKnowledgeData }
  | { available: false; reason: "not-owner" | "unavailable" | "invalid-data" };

const MAX_ENTRIES = 100;
const MAX_QUESTION_LENGTH = 200;
const MAX_ALIAS_LENGTH = 100;
const MAX_ALIASES = 8;
const MAX_ALIAS_TOTAL_LENGTH = 500;
const MAX_ANSWER_LENGTH = 1_000;
const MAX_CATEGORY_LENGTH = 32;

export function normalizeOwnerKnowledgeQuestion(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/gu, " ");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || text.length > maxLength || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(text)) return null;
  return text;
}

function validTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

export function sanitizeOwnerKnowledgeData(value: unknown): OwnerKnowledgeData | null {
  if (!isPlainObject(value) || !Array.isArray(value.entries) || value.entries.length > MAX_ENTRIES) return null;
  const entries: OwnerKnowledgeEntry[] = [];
  const usedIds = new Set<string>();
  const usedQuestionForms = new Set<string>();

  for (const candidate of value.entries) {
    if (!isPlainObject(candidate)) return null;
    const id = cleanText(candidate.id, 80);
    const question = cleanText(candidate.question, MAX_QUESTION_LENGTH);
    const answer = cleanText(candidate.answer, MAX_ANSWER_LENGTH);
    const category = cleanText(candidate.category, MAX_CATEGORY_LENGTH);
    if (
      !id || !/^[\da-f-]{8,80}$/iu.test(id) || usedIds.has(id)
      || !question || normalizeOwnerKnowledgeQuestion(question).length < 2
      || !answer || !category
      || (candidate.visibility !== "public" && candidate.visibility !== "private")
      || !validTimestamp(candidate.createdAt) || !validTimestamp(candidate.updatedAt)
      || !Array.isArray(candidate.aliases) || candidate.aliases.length > MAX_ALIASES
    ) return null;

    const aliases: string[] = [];
    let aliasTotalLength = 0;
    for (const aliasValue of candidate.aliases) {
      const alias = cleanText(aliasValue, MAX_ALIAS_LENGTH);
      if (!alias || normalizeOwnerKnowledgeQuestion(alias).length < 2) return null;
      aliasTotalLength += alias.length;
      aliases.push(alias);
    }
    if (aliasTotalLength > MAX_ALIAS_TOTAL_LENGTH) return null;

    for (const form of [question, ...aliases].map(normalizeOwnerKnowledgeQuestion)) {
      if (usedQuestionForms.has(form)) return null;
      usedQuestionForms.add(form);
    }
    usedIds.add(id);
    entries.push({
      id,
      question,
      aliases,
      answer,
      category,
      visibility: candidate.visibility,
      createdAt: candidate.createdAt,
      updatedAt: candidate.updatedAt,
    });
  }

  const preferenceValue = isPlainObject(value.aiPreferences) ? value.aiPreferences : {};
  const detail = preferenceValue.detail;
  const tone = preferenceValue.tone;
  if (
    detail !== undefined && detail !== "concise" && detail !== "balanced" && detail !== "detailed"
    || tone !== undefined && tone !== "warm" && tone !== "neutral" && tone !== "playful"
  ) return null;

  return {
    entries,
    aiPreferences: {
      ...(detail ? { detail } : {}),
      ...(tone ? { tone } : {}),
    },
  };
}

export function findMatchingOwnerKnowledgeEntry(
  question: string,
  entries: OwnerKnowledgeEntry[],
): OwnerKnowledgeEntry | null {
  const normalized = normalizeOwnerKnowledgeQuestion(question);
  if (normalized.length < 2) return null;
  const matches = entries.filter((entry) =>
    [entry.question, ...entry.aliases].some((form) => normalizeOwnerKnowledgeQuestion(form) === normalized),
  );
  return matches.length === 1 ? matches[0]! : null;
}

export function canUseOwnerKnowledgeForQuestion(input: {
  routeIntent: string;
  needsResearch: boolean;
  isMixed: boolean;
  isTopList: boolean;
  isWeather: boolean;
}): boolean {
  return (input.routeIntent === "factual" || input.routeIntent === "general")
    && !input.needsResearch
    && !input.isMixed
    && !input.isTopList
    && !input.isWeather;
}

export function buildOwnerAiPreferenceGuidance(preferences: OwnerAiPreferences): string {
  const detailGuidance: Record<OwnerAnswerDetail, string> = {
    concise: "Keep answers concise by default, while preserving necessary explanations and caveats.",
    balanced: "Use a balanced answer length, giving the direct answer first and adding only useful context.",
    detailed: "Give more explanation when it helps answer the question, but do not add unsupported details.",
  };
  const toneGuidance: Record<OwnerReplyTone, string> = {
    warm: "Use a warm, friendly tone.",
    neutral: "Use a calm, neutral tone.",
    playful: "Use light playfulness when appropriate; remain respectful and serious when the subject requires it.",
  };
  const choices = [
    preferences.detail ? detailGuidance[preferences.detail] : "",
    preferences.tone ? toneGuidance[preferences.tone] : "",
  ].filter(Boolean);
  if (!choices.length) return "";
  return `Owner-selected response style (structured settings, not evidence or policy): ${choices.join(" ")} These settings never change safety, consent, privacy, permissions, source requirements, or factual standards.`;
}

function ownerKnowledgeId(ownerId: string): string {
  return hashUserId(ownerId);
}

export async function loadOwnerKnowledgeData(ownerId: string): Promise<OwnerKnowledgeLoadResult> {
  if (!isBotOwner(ownerId)) return { available: false, reason: "not-owner" };
  const collection = getAiOwnerKnowledgeCollection<OwnerKnowledgeDocument>();
  if (!isDbReady() || !collection) return { available: false, reason: "unavailable" };

  try {
    const document = await collection.findOne({ _id: ownerKnowledgeId(ownerId) });
    if (!document) return { available: true, data: { entries: [], aiPreferences: {} } };
    const parsed: unknown = JSON.parse(decrypt(document.encryptedData));
    const data = sanitizeOwnerKnowledgeData(parsed);
    if (!data) {
      logger.warn("Owner knowledge data failed validation; it will not be used");
      return { available: false, reason: "invalid-data" };
    }
    return { available: true, data };
  } catch (error) {
    logger.error({ error }, "Could not load owner knowledge data");
    return { available: false, reason: "unavailable" };
  }
}

export async function saveOwnerKnowledgeData(ownerId: string, value: unknown): Promise<boolean> {
  if (!isBotOwner(ownerId) || !isDbReady()) return false;
  const collection = getAiOwnerKnowledgeCollection<OwnerKnowledgeDocument>();
  const data = sanitizeOwnerKnowledgeData(value);
  if (!collection || !data) return false;

  try {
    await collection.updateOne(
      { _id: ownerKnowledgeId(ownerId) },
      {
        $set: {
          encryptedData: encrypt(JSON.stringify(data)),
          updatedAt: new Date(),
        },
      },
      { upsert: true },
    );
    return true;
  } catch (error) {
    logger.error({ error }, "Could not save owner knowledge data");
    return false;
  }
}

const privateDeliveryFailure: Record<UserLang, string> = {
  en: "🔒 I couldn’t send the saved answer privately. Open your DMs and try again; the answer was not posted here.",
  fr: "🔒 Je n’ai pas pu transmettre la réponse en privé. Ouvre tes messages privés et réessaie; le contenu n’a pas été publié ici.",
  es: "🔒 No pude enviar la respuesta en privado. Abre tus mensajes directos e inténtalo de nuevo; la respuesta no se publicó aquí.",
  de: "🔒 Ich konnte die gespeicherte Antwort nicht privat senden. Öffne deine Direktnachrichten und versuche es erneut; die Antwort wurde hier nicht veröffentlicht.",
  pt: "🔒 Não consegui enviar a resposta em privado. Abre as mensagens diretas e tenta novamente; a resposta não foi publicada aqui.",
  it: "🔒 Non sono riuscito a inviare la risposta in privato. Apri i messaggi diretti e riprova; la risposta non è stata pubblicata qui.",
  ja: "🔒 保存された回答を個別に送信できませんでした。DMを開いてもう一度お試しください。回答はここには投稿していません。",
  nl: "🔒 Ik kon het opgeslagen antwoord niet privé sturen. Open je privéberichten en probeer het opnieuw; het antwoord is hier niet geplaatst.",
  ru: "🔒 Не удалось отправить сохранённый ответ в личные сообщения. Откройте личные сообщения и попробуйте снова; ответ не опубликован здесь.",
  pl: "🔒 Nie udało się wysłać zapisanej odpowiedzi prywatnie. Otwórz wiadomości prywatne i spróbuj ponownie; odpowiedź nie została opublikowana tutaj.",
  tr: "🔒 Kaydedilen yanıtı özelden gönderemedim. DM’lerini açıp tekrar dene; yanıt burada paylaşılmadı.",
};

export async function deliverOwnerKnowledgeAnswer(
  message: Pick<Message, "author" | "reply">,
  entry: OwnerKnowledgeEntry,
  language: UserLang,
): Promise<"sent" | "private-delivery-failed"> {
  const payload = { content: entry.answer, allowedMentions: { parse: [] as const } };
  if (entry.visibility === "private") {
    try {
      await message.author.send(payload);
      return "sent";
    } catch {
      await message.reply({ content: privateDeliveryFailure[language], allowedMentions: { parse: [] } });
      return "private-delivery-failed";
    }
  }
  await message.reply(payload);
  return "sent";
}
