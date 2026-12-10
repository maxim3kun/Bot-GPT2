import { logger } from "./logger.js";
import { decrypt, encrypt, hashUserId, hasEncryptionKey } from "./db-crypto.js";
import { aiMemoryCol, oneTimeDiscordActionsCol } from "./db-connection.js";
import type { AiMemoryEntry } from "./db-types.js";

// ── AI memory CRUD ────────────────────────────────────────────────────────
// Memory is always encrypted and keyed by a one-way hash of the Discord scope.
// User memories use guildId + userId; server memories use guildId + "server".

function aiMemoryId(guildId: string, userId: string): string {
  return `${hashUserId(guildId)}:${hashUserId(userId)}`;
}

export async function getAiMemory(guildId: string, userId: string): Promise<AiMemoryEntry[]> {
  if (!aiMemoryCol || !hasEncryptionKey()) return [];
  try {
    const doc = await aiMemoryCol.findOne({ _id: aiMemoryId(guildId, userId) });
    if (!doc) return [];
    const parsed = JSON.parse(decrypt(doc.encryptedData)) as { entries?: AiMemoryEntry[] };
    return Array.isArray(parsed.entries) ? parsed.entries.slice(-20) : [];
  } catch (err) {
    logger.error({ err }, "getAiMemory failed");
    return [];
  }
}

export async function saveAiMemory(
  guildId: string,
  userId: string,
  entries: AiMemoryEntry[],
): Promise<boolean> {
  if (!aiMemoryCol || !hasEncryptionKey()) return false;
  try {
    const bounded = entries
      .filter((entry) => entry.text.trim().length > 0)
      .slice(-20)
      .map((entry) => ({ ...entry, text: entry.text.trim().slice(0, 500) }));
    await aiMemoryCol.updateOne(
      { _id: aiMemoryId(guildId, userId) },
      {
        $set: {
          encryptedData: encrypt(JSON.stringify({ entries: bounded })),
          updatedAt: new Date(),
        },
      },
      { upsert: true },
    );
    return true;
  } catch (err) {
    logger.error({ err }, "saveAiMemory failed");
    return false;
  }
}

export async function clearAiMemory(guildId: string, userId: string): Promise<boolean> {
  if (!aiMemoryCol) return false;
  try {
    await aiMemoryCol.deleteOne({ _id: aiMemoryId(guildId, userId) });
    return true;
  } catch (err) {
    logger.error({ err }, "clearAiMemory failed");
    return false;
  }
}

/** Claim a fixed one-time Discord action atomically; never falls back to memory-only state. */
export async function claimOneTimeDiscordAction(
  actionId: string,
): Promise<"claimed" | "already_claimed" | "unavailable"> {
  if (!oneTimeDiscordActionsCol || !/^[a-z0-9:_-]{1,120}$/i.test(actionId)) return "unavailable";
  try {
    await oneTimeDiscordActionsCol.insertOne({ _id: actionId, claimedAt: new Date() });
    return "claimed";
  } catch (error) {
    if ((error as { code?: number }).code === 11000) return "already_claimed";
    logger.error({ error }, "claimOneTimeDiscordAction failed");
    return "unavailable";
  }
}
