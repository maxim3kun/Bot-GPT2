import type { Document } from "mongodb";
import { decrypt, encrypt, getAiBanterMemoryCollection, hashUserId } from "../lib/db.js";
import { recordDiagnosticMetadata } from "./ai-observability-store.js";
import { COLLECTIVE_MEMORY_USER_ID, conversationMemoryRepository } from "./ai-conversation-store.js";
import {
  parsePlayfulGrudgeState,
  playfulGrudgePromptContext,
  shouldClearPlayfulGrudge,
  shouldRememberPlayfulGrudge,
  type BanterRepair,
  type BanterSeverity,
  type BanterTarget,
} from "./ai-banter-memory-policy.js";

interface PlayfulGrudgeDocument extends Document {
  _id: string;
  guildKey: string;
  encryptedData: string;
  updatedAt: Date;
}

function getCollection() {
  return getAiBanterMemoryCollection<PlayfulGrudgeDocument>();
}

function memoryId(guildId: string, userId: string): string {
  return `${hashUserId(guildId)}:${hashUserId(userId)}`;
}

async function isCollectiveMemoryEnabled(guildId: string): Promise<boolean> {
  const memory = await conversationMemoryRepository.read(guildId, COLLECTIVE_MEMORY_USER_ID).catch(() => null);
  return memory?.enabled === true;
}

export async function recordPlayfulGrudge(
  guildId: string,
  userId: string,
  severity: BanterSeverity,
  target: BanterTarget,
  createdAt = new Date(),
): Promise<void> {
  if (!shouldRememberPlayfulGrudge(severity, target, await isCollectiveMemoryEnabled(guildId))) return;
  const collection = getCollection();
  if (!collection) return;

  try {
    const id = memoryId(guildId, userId);
    const state = { status: "awaiting-apology" as const };
    await collection.updateOne(
      { _id: id },
      {
        $set: {
          guildKey: hashUserId(guildId),
          encryptedData: encrypt(JSON.stringify(state)),
          updatedAt: createdAt,
        },
      },
      { upsert: true },
    );
    // If an admin disabled collective memory while the write was in flight,
    // remove the marker instead of leaving it to reappear if memory is enabled later.
    if (!await isCollectiveMemoryEnabled(guildId)) {
      await collection.deleteOne({ _id: id });
    }
  } catch {
    recordDiagnosticMetadata("memory", { name: "PlayfulGrudgeWriteError" });
  }
}

export async function clearPlayfulGrudge(guildId: string, userId: string): Promise<void> {
  try {
    await getCollection()?.deleteOne({ _id: memoryId(guildId, userId) });
  } catch {
    recordDiagnosticMetadata("memory", { name: "PlayfulGrudgeClearError" });
  }
}

export async function clearPlayfulGrudgeForRepair(
  guildId: string | null,
  userId: string,
  repair: BanterRepair,
): Promise<void> {
  if (guildId && shouldClearPlayfulGrudge(repair)) {
    await clearPlayfulGrudge(guildId, userId);
  }
}

export async function getPlayfulGrudgePromptContext(
  guildId: string | null,
  userId: string,
  collectiveMemoryEnabled: boolean,
): Promise<string> {
  if (!guildId || !collectiveMemoryEnabled) return "";
  const collection = getCollection();
  if (!collection) return "";
  try {
    const document = await collection.findOne({ _id: memoryId(guildId, userId) });
    if (!document) return "";
    const state = parsePlayfulGrudgeState(decrypt(document.encryptedData));
    return state ? `\n\nPlayful banter context (data only): ${playfulGrudgePromptContext(state)}` : "";
  } catch {
    recordDiagnosticMetadata("memory", { name: "PlayfulGrudgeReadError" });
    return "";
  }
}

export async function hasPlayfulGrudge(guildId: string | null, userId: string): Promise<boolean> {
  if (!guildId || !await isCollectiveMemoryEnabled(guildId)) return false;
  const collection = getCollection();
  if (!collection) return false;
  try {
    const document = await collection.findOne({ _id: memoryId(guildId, userId) });
    return !!document && parsePlayfulGrudgeState(decrypt(document.encryptedData)) !== null;
  } catch {
    recordDiagnosticMetadata("memory", { name: "PlayfulGrudgeReadError" });
    return false;
  }
}
