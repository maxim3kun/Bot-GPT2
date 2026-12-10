import { logger } from "./logger.js";
import { guildsCol } from "./db-connection.js";
import type { GuildDoc } from "./db-types.js";

// ── Guild CRUD ──────────────────────────────────────────────────────────

export async function getGuildDoc(guildId: string): Promise<GuildDoc | null> {
  if (!guildsCol) return null;
  try {
    return await guildsCol.findOne({ _id: guildId });
  } catch (err) {
    logger.error({ err }, "getGuildDoc failed");
    return null;
  }
}

export async function upsertGuildDoc(
  guildId: string,
  patch: Partial<Omit<GuildDoc, "_id" | "updatedAt">>,
): Promise<boolean> {
  if (!guildsCol) return false;
  try {
    await guildsCol.updateOne(
      { _id: guildId },
      { $set: { ...patch, updatedAt: new Date() } },
      { upsert: true },
    );
    return true;
  } catch (err) {
    logger.error({ err }, "upsertGuildDoc failed");
    return false;
  }
}

/** Voice settings must not report success after a swallowed database error. */
export async function setGuildTtsVoice(guildId: string, voiceId: string | null): Promise<void> {
  if (!guildsCol) throw new Error("MongoDB is unavailable");
  await guildsCol.updateOne(
    { _id: guildId },
    voiceId === null
      ? { $unset: { ttsVoiceId: "" }, $set: { updatedAt: new Date() } }
      : { $set: { ttsVoiceId: voiceId, updatedAt: new Date() } },
    { upsert: true },
  );
}

export async function getGuildTtsProvider(guildId: string): Promise<"elevenlabs" | "gilles" | null> {
  if (!guildsCol) throw new Error("MongoDB is unavailable");
  const guild = await guildsCol.findOne({ _id: guildId });
  if (guild?.ttsProvider === "elevenlabs" || guild?.ttsProvider === "gilles") return guild.ttsProvider;
  // Old !voice gilles settings are still meaningful as a local-voice override.
  return guild?.ttsVoiceId === "gilles" ? "gilles" : null;
}

export async function setGuildTtsProvider(
  guildId: string,
  provider: "elevenlabs" | "gilles" | null,
): Promise<void> {
  if (!guildsCol) throw new Error("MongoDB is unavailable");
  await guildsCol.updateOne(
    { _id: guildId },
    provider === null
      ? { $unset: { ttsProvider: "", ttsVoiceId: "" }, $set: { updatedAt: new Date() } }
      : { $set: { ttsProvider: provider, updatedAt: new Date() }, $unset: { ttsVoiceId: "" } },
    { upsert: true },
  );
}

export async function getAllGuildDocs(): Promise<GuildDoc[]> {
  if (!guildsCol) return [];
  try {
    return await guildsCol.find({}).toArray();
  } catch (err) {
    logger.error({ err }, "getAllGuildDocs failed");
    return [];
  }
}
