import type { Collection, Filter } from "mongodb";
import { isAiPersonaVisibleToViewer } from "./ai-persona-public-view.js";
import { createGuildBullyPersonaRecord } from "../discord/ai-bully-policy.js";
import { decrypt, encrypt, hashUserId, hasEncryptionKey } from "./db-crypto.js";
import { aiPersonaPublicProfilesCol, aiPersonaSessionsCol, aiPersonasCol } from "./db-connection.js";
import type {
  AiPersonaDoc, AiPersonaPublicProfileDoc, AiPersonaPublicProfileRecord, AiPersonaRecord,
  AiPersonaSessionDoc, AiPersonaSessionRecord, AiPersonaStyleCategory,
  AiPersonaStylePreferences, AiPersonaStyleValue,
} from "./db-types.js";

// ── AI personas ─────────────────────────────────────────────────────────────
// Persona content and generated avatar bytes are encrypted; searchable scope
// keys are one-way hashes so private records aren't indexed by Discord IDs.

function decodeAiPersona(doc: AiPersonaDoc): AiPersonaRecord {
  return JSON.parse(decrypt(doc.encryptedData)) as AiPersonaRecord;
}

function requireAiPersonaStorage(): Collection<AiPersonaDoc> {
  if (!aiPersonasCol || !hasEncryptionKey()) {
    throw new Error("MongoDB and ENCRYPTION_KEY are required for persona storage");
  }
  return aiPersonasCol;
}

export async function listAiPersonasOwnedBy(ownerId: string): Promise<AiPersonaRecord[]> {
  const collection = requireAiPersonaStorage();
  const docs = await collection.find({ ownerKey: hashUserId(ownerId) })
    .sort({ updatedAt: -1 })
    .limit(100)
    .toArray();
  return docs.map(decodeAiPersona);
}

export async function listVisibleAiPersonas(
  guildId: string | null,
  userId: string,
): Promise<AiPersonaRecord[]> {
  const collection = requireAiPersonaStorage();
  const filters: Filter<AiPersonaDoc>[] = [{ ownerKey: hashUserId(userId) }];
  if (guildId) {
    const guildKey = hashUserId(guildId);
    filters.push({
      visibility: "public",
      $or: [{ guildKey }, { guildKeys: guildKey }],
    });
  }
  const docs = await collection.find({ $or: filters })
    .sort({ updatedAt: -1 })
    .limit(100)
    .toArray();
  return docs
    .map(decodeAiPersona)
    .filter((persona) => isAiPersonaVisibleToViewer(persona, guildId, userId));
}

/** Cross-server gallery: only personas whose creator explicitly opted in. */
export async function listSharedAiPersonas(limit = 100): Promise<AiPersonaRecord[]> {
  const collection = requireAiPersonaStorage();
  const docs = await collection.find({ sharedPublished: true })
    .sort({ sharedPublishedAt: -1 })
    .limit(Math.max(1, Math.min(200, Math.floor(limit))))
    .toArray();
  return docs.map(decodeAiPersona).filter((persona) => Boolean(persona.shared?.publishedAt));
}

export async function getSharedAiPersona(id: string): Promise<AiPersonaRecord | null> {
  const collection = requireAiPersonaStorage();
  const doc = await collection.findOne({ _id: id, sharedPublished: true });
  if (!doc) return null;
  const persona = decodeAiPersona(doc);
  return persona.shared?.publishedAt ? persona : null;
}

/**
 * Creates one shared Bully persona per server. Its stable server-derived id
 * uses MongoDB's unique _id constraint to make concurrent first activations safe.
 */
export async function getOrCreateGuildBullyPersona(guildId: string): Promise<AiPersonaRecord> {
  const collection = requireAiPersonaStorage();
  const persona = createGuildBullyPersonaRecord(guildId);
  const doc: AiPersonaDoc = {
    _id: persona.id,
    ownerKey: hashUserId(persona.ownerId),
    guildKey: hashUserId(guildId),
    visibility: "public",
    encryptedData: encrypt(JSON.stringify(persona)),
    updatedAt: new Date(persona.updatedAt),
  };

  try {
    await collection.insertOne(doc);
    return persona;
  } catch (error) {
    if (!error || typeof error !== "object" || !("code" in error) || error.code !== 11000) {
      throw error;
    }
    const existing = await collection.findOne({ _id: persona.id });
    if (!existing) throw error;
    const saved = decodeAiPersona(existing);
    if (saved.guildId !== guildId || saved.visibility !== "public") {
      throw new Error("Guild Bully persona id resolved to a different server record");
    }
    return saved;
  }
}

export async function getAiPersona(id: string): Promise<AiPersonaRecord | null> {
  const collection = requireAiPersonaStorage();
  const doc = await collection.findOne({ _id: id });
  return doc ? decodeAiPersona(doc) : null;
}

const AI_PERSONA_STYLE_OPTIONS: Record<AiPersonaStyleCategory, AiPersonaStyleValue[]> = {
  brevity: ["concise", "detailed"],
  warmth: ["warm", "neutral"],
  humor: ["playful", "serious"],
  questions: ["more", "fewer"],
  formality: ["informal", "formal"],
};

function sanitizePersonaStylePreferences(
  preferences: AiPersonaStylePreferences | undefined,
): AiPersonaStylePreferences {
  const sanitized: AiPersonaStylePreferences = {};
  for (const [category, value] of Object.entries(preferences ?? {})) {
    if (
      category in AI_PERSONA_STYLE_OPTIONS
      && AI_PERSONA_STYLE_OPTIONS[category as AiPersonaStyleCategory].includes(value as AiPersonaStyleValue)
    ) {
      sanitized[category as AiPersonaStyleCategory] = value as AiPersonaStyleValue;
    }
  }
  return sanitized;
}

export async function saveAiPersona(persona: AiPersonaRecord): Promise<void> {
  const collection = requireAiPersonaStorage();
  if (persona.visibility === "public" && !persona.guildId && !persona.authorizedGuildIds?.length) {
    throw new Error("A public persona must belong to a Discord server");
  }
  const bounded: AiPersonaRecord = {
    ...persona,
    name: persona.name.trim().slice(0, 50),
    authorizedGuildIds: persona.authorizedGuildIds === undefined
      ? undefined
      : [...new Set(persona.authorizedGuildIds.map((id) => id.trim()).filter(Boolean))].slice(0, 500),
    description: persona.description.trim().slice(0, 2_000),
    profile: persona.profile.trim().slice(0, 2_000),
    visualDescription: persona.visualDescription?.trim().slice(0, 2_000),
    visualSeed: Number.isInteger(persona.visualSeed)
      && (persona.visualSeed ?? -1) >= 0
      && (persona.visualSeed ?? 0) <= 0x7fffffff
      ? persona.visualSeed
      : undefined,
    knowledgeSummaries: persona.knowledgeSummaries
      .map((summary) => summary.trim().slice(0, 1_000))
      .filter(Boolean)
      .slice(-20),
    knowledgeMemories: (persona.knowledgeMemories ?? [])
      .map((memory) => ({
        messageId: memory.messageId.trim().slice(0, 64),
        summary: memory.summary.trim().slice(0, 300),
        interestScore: Math.max(0, Math.min(10, Math.floor(memory.interestScore))),
        createdAt: memory.createdAt,
      }))
      .filter((memory) => memory.messageId && memory.summary)
      .sort((a, b) => b.interestScore - a.interestScore || a.createdAt.localeCompare(b.createdAt))
      .slice(0, 2_000),
    learnedMessageIds: [...new Set(persona.learnedMessageIds)].slice(-2_000),
    processedMessageIds: [...new Set([
      ...(persona.processedMessageIds ?? []),
      ...persona.learnedMessageIds,
    ])].slice(-5_000),
    userLearning: (persona.userLearning ?? [])
      .filter((learning) => learning.userId && learning.learningConsent)
      .map((learning) => ({
        userId: learning.userId.slice(0, 64),
        learningConsent: true,
        creatorContributionConsentVersion: Number.isInteger(learning.creatorContributionConsentVersion)
          ? Math.max(0, Math.min(100, Math.floor(learning.creatorContributionConsentVersion!)))
          : undefined,
        knowledgeMemories: (learning.knowledgeMemories ?? [])
          .map((memory) => ({
            messageId: memory.messageId.trim().slice(0, 64),
            summary: memory.summary.trim().slice(0, 300),
            interestScore: Math.max(0, Math.min(10, Math.floor(memory.interestScore))),
            createdAt: memory.createdAt,
          }))
          .filter((memory) => memory.messageId && memory.summary)
          .sort((a, b) => b.interestScore - a.interestScore || a.createdAt.localeCompare(b.createdAt))
          .slice(0, 40),
        creatorObservations: (learning.creatorObservations ?? [])
          .map((memory) => ({
            messageId: memory.messageId.trim().slice(0, 64),
            summary: memory.summary.trim().slice(0, 300),
            interestScore: Math.max(0, Math.min(10, Math.floor(memory.interestScore))),
            createdAt: memory.createdAt,
          }))
          .filter((memory) => memory.messageId && memory.summary)
          .sort((a, b) => b.interestScore - a.interestScore || a.createdAt.localeCompare(b.createdAt))
          .slice(0, 40),
        processedMessageIds: [...new Set(learning.processedMessageIds ?? [])].slice(-300),
        messagesAnalyzedTotal: Math.max(0, Math.min(1_000_000_000, Math.floor(learning.messagesAnalyzedTotal))),
        stylePreferences: sanitizePersonaStylePreferences(learning.stylePreferences),
        privateQuestionsEnabled: learning.privateQuestionsEnabled === true,
        lastPrivateQuestionCheckAt: learning.lastPrivateQuestionCheckAt?.slice(0, 40),
        lastPrivateQuestionAt: learning.lastPrivateQuestionAt?.slice(0, 40),
        pendingPrivateQuestion: learning.pendingPrivateQuestion?.trim().slice(0, 300),
        pendingPrivateQuestionMessageId: learning.pendingPrivateQuestionMessageId?.trim().slice(0, 64),
        pendingPrivateQuestionAt: learning.pendingPrivateQuestionAt?.slice(0, 40),
        updatedAt: learning.updatedAt.slice(0, 40),
      }))
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
      .slice(-100),
    messagesAnalyzedTotal: Math.max(0, Math.min(1_000_000_000, Math.floor(persona.messagesAnalyzedTotal))),
    generatedAvatarBase64: persona.generatedAvatarBase64?.slice(0, 6_000_000),
    customAvatarBase64: persona.customAvatarBase64?.slice(0, 400_000),
    avatarCdnUrl: persona.avatarCdnUrl?.slice(0, 2_000),
    avatarCdnUpdatedAt: persona.avatarCdnUpdatedAt?.slice(0, 40),
    avatarImageOptimized: persona.avatarImageOptimized === true,
    shared: persona.shared?.publishedAt ? {
      publishedAt: persona.shared.publishedAt.slice(0, 40),
      tone: persona.shared.tone?.trim().slice(0, 120) || undefined,
      reports: (persona.shared.reports ?? [])
        .filter((report) => report.reporterId)
        .map((report) => ({
          reporterId: report.reporterId.slice(0, 64),
          reason: report.reason?.trim().slice(0, 300) || undefined,
          createdAt: report.createdAt.slice(0, 40),
        }))
        .slice(-100),
    } : undefined,
    recentReplyMessageIds: [...new Set(persona.recentReplyMessageIds ?? [])].slice(-300),
  };
  const updatedAt = new Date();
  bounded.updatedAt = updatedAt.toISOString();
  await collection.updateOne(
    { _id: bounded.id },
    {
      $set: {
        ownerKey: hashUserId(bounded.ownerId),
        guildKey: bounded.authorizedGuildIds === undefined && bounded.guildId
          ? hashUserId(bounded.guildId)
          : null,
        guildKeys: bounded.authorizedGuildIds === undefined
          ? (bounded.guildId ? [hashUserId(bounded.guildId)] : [])
          : bounded.authorizedGuildIds.map(hashUserId),
        visibility: bounded.visibility,
        sharedPublished: Boolean(bounded.shared?.publishedAt),
        sharedPublishedAt: bounded.shared?.publishedAt ? new Date(bounded.shared.publishedAt) : null,
        encryptedData: encrypt(JSON.stringify(bounded)),
        updatedAt,
      },
    },
    { upsert: true },
  );
}

function aiPersonaSessionId(userId: string, guildId: string | null): string {
  return hashUserId(`ai-persona-session:${guildId ?? "dm"}:${userId}`);
}

function requireAiPersonaSessionStorage(): Collection<AiPersonaSessionDoc> {
  if (!aiPersonaSessionsCol || !hasEncryptionKey()) {
    throw new Error("MongoDB and ENCRYPTION_KEY are required for persona sessions");
  }
  return aiPersonaSessionsCol;
}

export async function getAiPersonaSession(
  userId: string,
  guildId: string | null,
): Promise<AiPersonaSessionRecord | null> {
  const collection = requireAiPersonaSessionStorage();
  const doc = await collection.findOne({ _id: aiPersonaSessionId(userId, guildId) });
  if (!doc) return null;
  const session = JSON.parse(decrypt(doc.encryptedData)) as AiPersonaSessionRecord;
  return session.userId === userId && session.guildId === guildId ? session : null;
}

export async function saveAiPersonaSession(session: AiPersonaSessionRecord): Promise<void> {
  const collection = requireAiPersonaSessionStorage();
  const id = aiPersonaSessionId(session.userId, session.guildId);
  if (!session.activePersonaId && !session.lastPersonaId && !session.pendingDraft) {
    await collection.deleteOne({ _id: id, ownerKey: hashUserId(session.userId) });
    return;
  }
  const bounded: AiPersonaSessionRecord = {
    userId: session.userId,
    guildId: session.guildId,
    activePersonaId: session.activePersonaId?.slice(0, 64) ?? null,
    ...(session.lastPersonaId ? { lastPersonaId: session.lastPersonaId.slice(0, 64) } : {}),
    ...(session.pendingDraft ? {
      pendingDraft: {
        name: session.pendingDraft.name.trim().slice(0, 50),
        description: session.pendingDraft.description.trim().slice(0, 2_000),
        waitingFor: session.pendingDraft.waitingFor,
        tone: session.pendingDraft.tone?.trim().slice(0, 120) || undefined,
        avatarUrl: session.pendingDraft.avatarUrl?.slice(0, 2_000) || undefined,
        guided: session.pendingDraft.guided === true,
      },
    } : {}),
  };
  const scopeKey = hashUserId(session.guildId ?? "dm");
  await collection.updateOne(
    { _id: id },
    {
      $set: {
        ownerKey: hashUserId(session.userId),
        scopeKey,
        encryptedData: encrypt(JSON.stringify(bounded)),
        updatedAt: new Date(),
      },
    },
    { upsert: true },
  );
}

function aiPersonaPublicProfileId(ownerId: string, guildId: string): string {
  return hashUserId(`ai-persona-public-profile:${guildId}:${ownerId}`);
}

function requireAiPersonaPublicProfileStorage(): Collection<AiPersonaPublicProfileDoc> {
  if (!aiPersonaPublicProfilesCol || !hasEncryptionKey()) {
    throw new Error("MongoDB and ENCRYPTION_KEY are required for persona public profiles");
  }
  return aiPersonaPublicProfilesCol;
}

export async function getAiPersonaPublicProfile(
  ownerId: string,
  guildId: string,
): Promise<AiPersonaPublicProfileRecord | null> {
  const collection = requireAiPersonaPublicProfileStorage();
  const doc = await collection.findOne({
    _id: aiPersonaPublicProfileId(ownerId, guildId),
    ownerKey: hashUserId(ownerId),
    guildKey: hashUserId(guildId),
  });
  if (!doc) return null;
  const profile = JSON.parse(decrypt(doc.encryptedData)) as AiPersonaPublicProfileRecord;
  return profile.ownerId === ownerId && profile.guildId === guildId ? profile : null;
}

export async function saveAiPersonaPublicProfile(
  ownerId: string,
  guildId: string,
  text: string,
): Promise<void> {
  const collection = requireAiPersonaPublicProfileStorage();
  const normalized = text.trim().slice(0, 1_000);
  if (normalized.length < 8) throw new Error("Persona public profile must contain at least 8 characters");
  const updatedAt = new Date().toISOString();
  const profile: AiPersonaPublicProfileRecord = { ownerId, guildId, text: normalized, updatedAt };
  await collection.updateOne(
    {
      _id: aiPersonaPublicProfileId(ownerId, guildId),
      ownerKey: hashUserId(ownerId),
      guildKey: hashUserId(guildId),
    },
    {
      $set: {
        ownerKey: hashUserId(ownerId),
        guildKey: hashUserId(guildId),
        encryptedData: encrypt(JSON.stringify(profile)),
        updatedAt: new Date(updatedAt),
      },
    },
    { upsert: true },
  );
}

export async function deleteAiPersonaPublicProfile(ownerId: string, guildId: string): Promise<void> {
  const collection = requireAiPersonaPublicProfileStorage();
  await collection.deleteOne({
    _id: aiPersonaPublicProfileId(ownerId, guildId),
    ownerKey: hashUserId(ownerId),
    guildKey: hashUserId(guildId),
  });
}

export async function deleteAiPersona(id: string, ownerId: string): Promise<boolean> {
  const collection = requireAiPersonaStorage();
  const result = await collection.deleteOne({ _id: id, ownerKey: hashUserId(ownerId) });
  return result.deletedCount > 0;
}
