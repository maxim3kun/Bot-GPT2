import { randomUUID } from "node:crypto";
import {
  decrypt, encrypt, getAiBanterMemoryCollection, getConversationMemoryCollection, hashUserId,
} from "../lib/db.js";
import { createConversationRepository, type ConversationMemoryDoc } from "./ai-conversation-repository.js";
function collection() {
  const value = getConversationMemoryCollection<ConversationMemoryDoc>();
  if (!value) throw new Error("Conversation memory storage unavailable");
  return value;
}
function key(scope: string, userId: string) { return `${hashUserId(scope)}:${hashUserId(userId)}`; }

export const COLLECTIVE_MEMORY_USER_ID = "__server_collective_memory__";
export const conversationMemoryRepository = createConversationRepository(collection, { encrypt, decrypt }, key, randomUUID);

export async function setConversationMemory(scope: string, userId: string, enabled: boolean): Promise<void> {
  // Encrypt first: never enable storage when the encryption key is missing.
  const empty = encrypt("");
  const isCollectiveMemory = userId === COLLECTIVE_MEMORY_USER_ID;
  const banterMemory = isCollectiveMemory
    ? getAiBanterMemoryCollection<{ guildKey: string }>()
    : null;
  if (isCollectiveMemory && !banterMemory) {
    throw new Error("Playful banter memory storage unavailable");
  }
  const currentMemory = await conversationMemoryRepository.read(scope, userId);
  const wasEnabled = currentMemory?.enabled === true;
  if (isCollectiveMemory && (!enabled || !wasEnabled)) {
    await banterMemory!.deleteMany({ guildKey: hashUserId(scope) });
  }
  const now = new Date();
  const revision = enabled && wasEnabled ? currentMemory!.revision : randomUUID();
  const enabledAt = enabled && wasEnabled ? currentMemory!.enabledAt : now;
  await collection().updateOne({ _id: key(scope, userId) }, {
    $set: { enabled, enabledAt, revision, updatedAt: now, ...(!enabled ? { encryptedSummary: empty } : {}) },
    $setOnInsert: { userKey: hashUserId(userId), ...(enabled ? { encryptedSummary: empty } : {}) },
  }, { upsert: true });
  if (isCollectiveMemory && !enabled) {
    await banterMemory!.deleteMany({ guildKey: hashUserId(scope) });
  }
}

export async function clearConversationMemory(scope: string, userId: string): Promise<void> {
  await collection().deleteOne({ _id: key(scope, userId) });
}

export async function clearAllConversationMemory(userId: string): Promise<void> {
  await collection().deleteMany({ userKey: hashUserId(userId) });
}
