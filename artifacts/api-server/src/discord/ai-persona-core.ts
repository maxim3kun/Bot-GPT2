import {
  type Message,
  type MessageCreateOptions,
} from "discord.js";
import {
  getAiTimezone,
  getAiPersonaSession as getAiPersonaSessionFromDb,
  isDbReady,
  listAiPersonasOwnedBy,
  listVisibleAiPersonas,
  saveAiPersonaSession as saveAiPersonaSessionToDb,
  type AiPersonaMemory,
  type AiPersonaRecord,
  type AiPersonaSessionRecord,
  type AiPersonaStyleCategory,
  type AiPersonaStyleValue,
  type AiPersonaUserLearning,
} from "../lib/db.js";
import {
  currentTimeAnswer,
} from "./ai-router.js";
import {
  type UserLang,
} from "./user-lang-store.js";
import {
  getMaximeCreatorObservationsForViewer,
} from "./ai-persona-memory-policy.js";

export const MAX_PERSONAS_PER_USER = 10;
export const MAX_LEARN_MESSAGES_PER_RUN = 100;
export const MAX_PERSONA_MEMORY_MESSAGES = 2_000;
export const MAX_PROCESSED_MESSAGE_IDS = 5_000;
export const MAX_PERSONA_USER_MEMORIES = 40;
export const MAX_PROCESSED_USER_MESSAGE_IDS = 300;
export const MAX_PERSONA_CREATOR_OBSERVATIONS = 40;
export const MAX_AVATAR_SOURCE_BYTES = 8 * 1024 * 1024;
export const MAX_STORED_AVATAR_BYTES = 250 * 1024;
export const MAX_RECENT_PERSONA_REPLIES = 300;
export const PERSONA_AVATAR_CDN_TTL_MS = 12 * 60 * 60 * 1_000;
export const PERSONA_SESSION_CACHE_TTL_MS = 30_000;
export const PERSONA_CONVERSATION_HISTORY_TTL_MS = 30 * 60 * 1_000;
export const MAX_PERSONA_CONVERSATION_MESSAGES = 8;
export const MAX_PERSONA_CONVERSATION_CHARS = 8_000;
export const MAX_PERSONA_CONVERSATION_SESSIONS = 2_000;
export const PERSONA_RECALL_COOLDOWN_MS = 60 * 1_000;
export const MAX_PUBLIC_CREATOR_PROFILE_LENGTH = 1_000;
export const personaRecallCooldowns = new Map<string, number>();
export type PersonaConversationMessage = { role: "user" | "assistant"; content: string };
export const personaConversationHistory = new Map<string, {
  messages: PersonaConversationMessage[];
  updatedAt: number;
}>();
export const personaSessionCache = new Map<string, {
  session: AiPersonaSessionRecord | null;
  expiresAt: number;
}>();
export const personaMemoryQueues = new Map<string, Promise<void>>();

export async function withPersonaMemoryLock<T>(
  personaId: string,
  operation: () => Promise<T>,
): Promise<T> {
  const previous = personaMemoryQueues.get(personaId) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const queued = previous.catch(() => {}).then(() => gate);
  personaMemoryQueues.set(personaId, queued);
  await previous.catch(() => {});
  try {
    return await operation();
  } finally {
    release();
    if (personaMemoryQueues.get(personaId) === queued) personaMemoryQueues.delete(personaId);
  }
}

export function personaSessionCacheKey(userId: string, guildId: string | null): string {
  return `${guildId ?? "dm"}:${userId}`;
}

export async function loadPersonaSession(
  userId: string,
  guildId: string | null,
): Promise<AiPersonaSessionRecord | null> {
  const key = personaSessionCacheKey(userId, guildId);
  const cached = personaSessionCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.session;
  const session = await getAiPersonaSessionFromDb(userId, guildId);
  personaSessionCache.set(key, { session, expiresAt: Date.now() + PERSONA_SESSION_CACHE_TTL_MS });
  if (personaSessionCache.size > 5_000) {
    const firstKey = personaSessionCache.keys().next().value;
    if (firstKey) personaSessionCache.delete(firstKey);
  }
  return session;
}

export async function getPersonaRequestScope(userId: string, guildId: string | null): Promise<string | null> {
  if (!isDbReady()) return null;
  try {
    const session = await loadPersonaSession(userId, guildId);
    return session?.activePersonaId ?? session?.lastPersonaId ?? null;
  } catch {
    return null;
  }
}

export async function persistPersonaSession(session: AiPersonaSessionRecord): Promise<void> {
  const previous = !session.activePersonaId && !session.lastPersonaId
    ? await getAiPersonaSessionFromDb(session.userId, session.guildId)
    : null;
  const lastPersonaId = session.activePersonaId
    ?? session.lastPersonaId
    ?? previous?.activePersonaId
    ?? previous?.lastPersonaId;
  const savedSession: AiPersonaSessionRecord = {
    ...session,
    ...(lastPersonaId ? { lastPersonaId } : {}),
  };
  await saveAiPersonaSessionToDb(savedSession);
  personaSessionCache.set(personaSessionCacheKey(savedSession.userId, savedSession.guildId), {
    session: savedSession.activePersonaId || savedSession.pendingDraft || savedSession.lastPersonaId ? savedSession : null,
    expiresAt: Date.now() + PERSONA_SESSION_CACHE_TTL_MS,
  });
}

export function localized(language: UserLang, french: string, english: string): string {
  return language === "fr" ? french : english;
}

export function personaConversationKey(message: Message, personaId: string): string {
  return `${message.guildId ?? "dm"}:${message.channelId}:${message.author.id}:${personaId}`;
}

export function expirePersonaConversationHistory(now: number): void {
  for (const [key, entry] of personaConversationHistory) {
    if (now - entry.updatedAt > PERSONA_CONVERSATION_HISTORY_TTL_MS) {
      personaConversationHistory.delete(key);
    }
  }
}

export function getPersonaConversationHistory(key: string): PersonaConversationMessage[] {
  const now = Date.now();
  expirePersonaConversationHistory(now);
  const entry = personaConversationHistory.get(key);
  if (!entry) return [];

  entry.updatedAt = now;
  personaConversationHistory.delete(key);
  personaConversationHistory.set(key, entry);

  let usedChars = 0;
  const bounded: PersonaConversationMessage[] = [];
  for (let index = entry.messages.length - 1; index >= 0; index -= 1) {
    const item = entry.messages[index]!;
    const remaining = MAX_PERSONA_CONVERSATION_CHARS - usedChars;
    if (remaining <= 0) break;
    const content = item.content.slice(-remaining);
    bounded.unshift({ role: item.role, content });
    usedChars += content.length;
    if (content.length < item.content.length) break;
  }
  return bounded;
}

export function rememberPersonaConversationTurn(key: string, prompt: string, answer: string): void {
  const now = Date.now();
  expirePersonaConversationHistory(now);
  const messages = personaConversationHistory.get(key)?.messages ?? [];
  messages.push(
    { role: "user", content: prompt.trim().slice(-2_000) },
    { role: "assistant", content: answer.trim().slice(-4_000) },
  );
  if (messages.length > MAX_PERSONA_CONVERSATION_MESSAGES) {
    messages.splice(0, messages.length - MAX_PERSONA_CONVERSATION_MESSAGES);
  }
  personaConversationHistory.delete(key);
  personaConversationHistory.set(key, { messages, updatedAt: now });
  while (personaConversationHistory.size > MAX_PERSONA_CONVERSATION_SESSIONS) {
    const oldestKey = personaConversationHistory.keys().next().value;
    if (!oldestKey) break;
    personaConversationHistory.delete(oldestKey);
  }
}

export async function currentPersonaTimeContext(userId: string, language: UserLang, timeQuery?: string): Promise<string> {
  const savedTimezone = await getAiTimezone(userId);
  const timezone = savedTimezone?.timezone ?? "Europe/Paris";
  const currentTime = new Intl.DateTimeFormat(language, {
    timeZone: timezone,
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date());
  const explicitTime = timeQuery
    ? currentTimeAnswer(timeQuery, savedTimezone?.place, language)
    : "";
  return `Authoritative current local date and time: ${currentTime}. Use it when referring to morning, afternoon, evening, today, or the user's day; do not guess from the conversation or server clock. This is internal context: do not mention any city, country, or time zone unless the user asks. When asked how the day went while it is still morning, do not describe a completed day; say the day is just starting and ask how theirs is going. Do not invent real-world activities.${explicitTime ? `\n\nExact answer for the user's explicit time question: ${explicitTime}. Use this value; do not recalculate or replace it.` : ""}`;
}

export function safeName(name: string): string {
  return name
    .replace(/[\r\n@`<>|\\]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 50);
}

export function escapeMarkdown(text: string): string {
  return text.replace(/([\\`*_{}[\]()#+\-.!|>])/g, "\\$1").slice(0, 100);
}

export function shortId(id: string): string {
  return id.slice(0, 8);
}

export async function safeReply(message: Message, content: string): Promise<void> {
  await message.reply({ content, allowedMentions: { parse: [] } });
}

export async function sendPrivately(
  message: Message,
  payload: string | MessageCreateOptions,
  language: UserLang,
): Promise<Message | null> {
  if (message.channel.isDMBased()) {
    return await message.reply(payload);
  }
  try {
    const sent = await message.author.send(payload);
    await safeReply(message, localized(
      language,
      "✅ Je t’ai envoyé le résultat en message privé.",
      "✅ I sent the result by DM.",
    ));
    return sent;
  } catch {
    await safeReply(message, localized(
      language,
      "⚠️ Je ne peux pas t’envoyer de DM. Active tes messages privés puis réessaie ; aucune donnée privée n’a été affichée ici.",
      "⚠️ I couldn't DM you. Enable DMs and try again; no private persona data was posted here.",
    ));
    return null;
  }
}

export function resolvePersona(
  personas: AiPersonaRecord[],
  selector: string,
): AiPersonaRecord | null {
  const normalized = selector.trim().toLowerCase();
  if (!normalized) return null;
  const exactId = personas.find((persona) => persona.id.toLowerCase() === normalized);
  if (exactId) return exactId;
  const exactNames = personas.filter((persona) => persona.name.toLowerCase() === normalized);
  if (exactNames.length === 1) return exactNames[0]!;
  if (exactNames.length > 1) return null;
  const idMatches = personas.filter((persona) => persona.id.toLowerCase().startsWith(normalized));
  return idMatches.length === 1 ? idMatches[0]! : null;
}

export function splitSelectorAndMode(
  args: string[],
  modes: string[],
): { selector: string; mode?: string } {
  const last = args.at(-1)?.toLowerCase();
  if (last && modes.includes(last)) {
    return { selector: args.slice(0, -1).join(" ").trim(), mode: last };
  }
  return { selector: args.join(" ").trim() };
}

export async function findOwnedPersona(message: Message, selector: string): Promise<AiPersonaRecord | null> {
  return resolvePersona(await listAiPersonasOwnedBy(message.author.id), selector);
}

export async function findVisiblePersona(message: Message, selector: string): Promise<AiPersonaRecord | null> {
  return resolvePersona(
    await listVisibleAiPersonas(message.guildId, message.author.id),
    selector,
  );
}

export async function isDiscordApplicationOwner(message: Message): Promise<boolean> {
  const application = await message.client.application.fetch().catch(() => null);
  const owner = application?.owner;
  if (!owner) return false;
  if ("ownerId" in owner && typeof owner.ownerId === "string") return owner.ownerId === message.author.id;
  return "id" in owner && owner.id === message.author.id;
}

export const STYLE_PREFERENCE_LABELS: Record<AiPersonaStyleCategory, Partial<Record<AiPersonaStyleValue, string>>> = {
  brevity: { concise: "keep replies concise", detailed: "provide more detail" },
  warmth: { warm: "use a warm tone", neutral: "use a more neutral tone" },
  humor: { playful: "use playful humor", serious: "keep humor restrained" },
  questions: { more: "ask gentle follow-up questions", fewer: "ask fewer follow-up questions" },
  formality: { informal: "use informal language", formal: "use formal language" },
};

export function communityStyleContext(persona: AiPersonaRecord): string {
  const voters = (persona.userLearning ?? []).filter((learning) => learning.learningConsent);
  const shared: string[] = [];
  const categories: AiPersonaStyleCategory[] = ["brevity", "warmth", "humor", "questions", "formality"];
  for (const category of categories) {
    const userIdsByValue = new Map<string, Set<string>>();
    for (const learning of voters) {
      const value = learning.stylePreferences[category];
      if (!value) continue;
      const userIds = userIdsByValue.get(value) ?? new Set<string>();
      userIds.add(learning.userId);
      userIdsByValue.set(value, userIds);
    }
    const options = [...userIdsByValue.entries()].sort((a, b) => b[1].size - a[1].size);
    const [winner, runnerUp] = options;
    if (!winner || winner[1].size < 2 || (runnerUp && winner[1].size <= runnerUp[1].size)) continue;
    const label = STYLE_PREFERENCE_LABELS[category][winner[0] as AiPersonaStyleValue];
    if (label) shared.push(label);
  }
  return shared.length > 0
    ? `Shared conversational style from a consensus of at least two opted-in users: ${shared.join("; ")}. Treat these as soft defaults only; this speaker's own preferences and boundaries take priority.`
    : "";
}

export function getPersonaUserLearning(persona: AiPersonaRecord, userId: string): AiPersonaUserLearning | undefined {
  return persona.userLearning?.find((item) => item.userId === userId && item.learningConsent);
}

export function hasPersonaLearningConsent(persona: AiPersonaRecord, userId: string): boolean {
  if (getPersonaUserLearning(persona, userId)) return true;
  return persona.ownerId === userId
    && persona.learningConsent;
}

export function migrateMaximeCreatorLegacyLearning(persona: AiPersonaRecord): boolean {
  if (
    persona.name.trim().toLowerCase() !== "maxime"
    || !persona.learningConsent
    || persona.userLearning?.some((learning) => learning.userId === persona.ownerId)
  ) return false;
  const now = new Date().toISOString();
  const summaryMemories: AiPersonaMemory[] = (persona.knowledgeSummaries ?? [])
    .slice(0, 40)
    .map((summary, index) => ({
      messageId: `legacy-maxime-${index}`,
      summary,
      interestScore: 3,
      createdAt: now,
    }));
  persona.userLearning = [
    ...(persona.userLearning ?? []),
    {
      userId: persona.ownerId,
      learningConsent: true,
      knowledgeMemories: [...(persona.knowledgeMemories ?? []), ...summaryMemories].slice(-MAX_PERSONA_USER_MEMORIES),
      processedMessageIds: [...new Set([
        ...(persona.processedMessageIds ?? []),
        ...persona.learnedMessageIds,
      ])].slice(-MAX_PROCESSED_USER_MESSAGE_IDS),
      messagesAnalyzedTotal: persona.messagesAnalyzedTotal,
      stylePreferences: {},
      updatedAt: now,
    },
  ];
  persona.knowledgeSummaries = [];
  persona.knowledgeMemories = [];
  persona.learnedMessageIds = [];
  persona.processedMessageIds = [];
  return true;
}

export function personaKnowledgeContext(persona: AiPersonaRecord, userId: string, includeCommunityStyle = true): string {
  const userLearning = getPersonaUserLearning(persona, userId);
  const memories = [...(userLearning?.knowledgeMemories ?? [])]
    .sort((a, b) => b.interestScore - a.interestScore || b.createdAt.localeCompare(a.createdAt))
    .slice(0, 20)
    .map((memory) => `- [importance ${memory.interestScore}/10] ${memory.summary}`);
  const legacy = userId === persona.ownerId && hasPersonaLearningConsent(persona, userId)
    ? [
        ...persona.knowledgeSummaries.map((summary) => `- ${summary}`),
        ...(persona.knowledgeMemories ?? [])
          .sort((a, b) => b.interestScore - a.interestScore)
          .slice(0, 20)
          .map((memory) => `- ${memory.summary}`),
      ]
    : [];
  const personalStyles = Object.entries(userLearning?.stylePreferences ?? [])
    .flatMap(([category, value]) => {
      const label = STYLE_PREFERENCE_LABELS[category as AiPersonaStyleCategory]?.[value as AiPersonaStyleValue];
      return label ? [`- Your explicit preference: ${label}.`] : [];
    });
  const creatorObservations = getMaximeCreatorObservationsForViewer(persona, userId)
    .map((memory) => `- [unverified observation; creator's own words take priority] ${memory.summary}`);
  return [
    legacy.length > 0 ? `Creator's legacy personal memories:\n${legacy.join("\n")}` : "",
    memories.length > 0 ? `This speaker's private memory (never expose to other users):\n${memories.join("\n")}` : "",
    personalStyles.length > 0 ? `This speaker's explicit response preferences:\n${personalStyles.join("\n")}` : "",
    creatorObservations.length > 0 ? `Private, unverified observations about the creator from members who separately opted in:\n${creatorObservations.join("\n")}` : "",
    includeCommunityStyle ? communityStyleContext(persona) : "",
  ].filter(Boolean).join("\n\n");
}

export function isOldestMessageRecallRequest(text: string): boolean {
  return /\b(?:le plus ancien|la plus ancienne|message le plus ancien|premier message|plus vieux message|oldest(?: message| one)?|earliest(?: message| one)?|first message)\b/u.test(
    normalizePersonaIntent(text),
  );
}

export function normalizePersonaIntent(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

export function isPersonaStopRequest(text: string): boolean {
  const normalized = normalizePersonaIntent(text);
  return /\b(?:persona|personnage)\s+(?:stop|arrete|desactive|deactivate)\b/.test(normalized)
    || /\b(?:parle|parler|reponds|repasse)\s+(?:en\s+)?langage\s+naturel\b/.test(normalized)
    || /\b(?:speak|talk|reply)\s+(?:in\s+)?(?:natural(?:ly)?|plain language)\b/.test(normalized)
    || /\b(?:reviens|retourne)\s+(?:au|en)\s+(?:mode\s+)?naturel\b/.test(normalized)
    || /\b(?:je\s+)?(?:ne\s+)?(?:veux|souhaite|voudrais)(?:\s+ne)?\s+plus\s+parler\s+(?:avec|au|a)\s+(?:ce\s+)?persona\b/.test(normalized)
    || /\b(?:arrete|stop|desactive|quitte)\s+(?:de\s+)?(?:parler\s+)?(?:avec\s+|to\s+|ce\s+|le\s+)?persona\b/.test(normalized)
    || /^\s*(?:stop|natural|naturel)\s*$/.test(normalized);
}

export function parsePersonaStartRequest(text: string): string | null {
  const trimmed = text.trim();
  const match = trimmed.match(/^(?:persona|personnage)\s+(?:start|demarre|démarre|active)\b\s*/i);
  if (!match) return null;
  return trimmed.slice(match[0].length).replace(/[.!?]+$/, "").trim();
}

export function isPersonaDraftCancel(text: string): boolean {
  return /^\s*(?:annule|annuler|cancel|stop|laisse tomber|forget it)\s*[.!]?\s*$/i.test(text);
}

export function hasUsefulPersonaDescription(description: string): boolean {
  const words = description.trim().split(/\s+/).filter(Boolean);
  return description.trim().length >= 24 && words.length >= 4;
}

export function parseGuidedPersonaDraft(text: string): { name: string; description: string } {
  const parts = text.split("|").map((part) => part.trim());
  if (parts.length >= 3) {
    return {
      name: safeName(parts[1] ?? ""),
      description: parts.slice(2).join(" | ").slice(0, 2_000),
    };
  }
  if (parts.length === 2) {
    const first = parts[0]!.replace(/^.*?\bpersona\b/i, "").trim();
    return {
      name: safeName(first),
      description: parts[1]!.slice(0, 2_000),
    };
  }

  const named = text.match(
    /\b(?:called|named|nomme|nommé|appele|appelé|s'appelle)\s+["“]?(.+?)["”]?\s+(?:who|that|with|and|qui|avec|et)\s+([\s\S]+)/i,
  );
  if (named) {
    return { name: safeName(named[1]!), description: named[2]!.trim().slice(0, 2_000) };
  }
  const nameOnly = text.match(/\b(?:called|named|nomme|nommé|appele|appelé|s'appelle)\s+["“]?(.+?)["”]?\s*$/i);
  if (nameOnly) return { name: safeName(nameOnly[1]!), description: "" };

  const description = text.replace(/^.*?\bpersona\b/i, "")
    .replace(/^\s*(?:that|who|with|and|qui|avec|et|pour moi|for me)\b[\s,:-]*/i, "")
    .trim();
  return { name: "", description: description.slice(0, 2_000) };
}

export function personaDraftQuestion(
  draft: NonNullable<AiPersonaSessionRecord["pendingDraft"]>,
  language: UserLang,
): string {
  if (!draft.name) {
    return localized(
      language,
      "Quel nom veux-tu lui donner ? Tu peux répondre simplement par le nom, ou écrire `Nom | description`. Dis `annule` pour arrêter.",
      "What name should it have? Reply with a name, or `Name | description`. Say `cancel` to stop.",
    );
  }
  return localized(
    language,
    "Décris sa personnalité, ses centres d’intérêt et son style de réponse avec quelques détails concrets. Dis `annule` pour arrêter.",
    "Describe its personality, interests, and reply style with a few concrete details. Say `cancel` to stop.",
  );
}
