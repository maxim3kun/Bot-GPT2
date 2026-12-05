import { decrypt, encrypt, getAiCorrectionsCollection, hashUserId, isDbReady } from "../lib/db.js";
import { recordDiagnosticMetadata } from "./ai-observability-store.js";

export interface AiCorrectionEntry {
  id: string;
  text: string;
  createdAt: string;
  memoryEpoch: string;
  updatedAt?: string;
  source?: {
    authorId: string;
    authorName: string;
    messageUrl?: string;
  };
}

interface AiCorrectionDocument {
  _id: string;
  scopeKey: string;
  ownerKey: string;
  createdAt: Date;
  encryptedEntry: string;
}

export type CorrectionReadResult =
  | { ok: true; entries: AiCorrectionEntry[] }
  | { ok: false; entries: [] };

const MAX_CORRECTIONS_PER_SCOPE = 20;

function correctionId(scope: string, ownerId: string, entryId: string): string {
  return `${hashUserId(scope)}:${hashUserId(ownerId)}:${hashUserId(entryId)}`;
}

export async function getAiCorrections(scope: string, ownerId: string): Promise<CorrectionReadResult> {
  const collection = getAiCorrectionsCollection<AiCorrectionDocument>();
  if (!isDbReady() || !collection) return { ok: false, entries: [] };
  try {
    const docs = await collection.find({
      scopeKey: hashUserId(scope),
      ownerKey: hashUserId(ownerId),
    }).sort({ createdAt: -1 }).limit(MAX_CORRECTIONS_PER_SCOPE).toArray();
    const entries = docs.map((doc) => JSON.parse(decrypt(doc.encryptedEntry)) as AiCorrectionEntry);
    if (entries.some((entry) => !entry.id || typeof entry.text !== "string" ||
      typeof entry.createdAt !== "string" || typeof entry.memoryEpoch !== "string")) {
      throw new Error("Invalid encrypted correction record");
    }
    return { ok: true, entries };
  } catch {
    recordDiagnosticMetadata("memory", { name: "CorrectionMemoryReadError" });
    return { ok: false, entries: [] };
  }
}

export async function saveAiCorrection(
  scope: string,
  ownerId: string,
  entry: AiCorrectionEntry,
): Promise<boolean> {
  const collection = getAiCorrectionsCollection<AiCorrectionDocument>();
  if (!isDbReady() || !collection) return false;
  try {
    const scopeKey = hashUserId(scope);
    const ownerKey = hashUserId(ownerId);
    const docId = correctionId(scope, ownerId, entry.id);
    await collection.updateOne(
      { _id: docId, scopeKey, ownerKey },
      {
        $set: { encryptedEntry: encrypt(JSON.stringify(entry)) },
        $setOnInsert: { scopeKey, ownerKey, createdAt: new Date(entry.createdAt) },
      },
      { upsert: true },
    );
    const docs = await collection.find({ scopeKey, ownerKey }).sort({ createdAt: -1 }).toArray();
    if (docs.length > MAX_CORRECTIONS_PER_SCOPE) {
      await collection.deleteMany({ _id: { $in: docs.slice(MAX_CORRECTIONS_PER_SCOPE).map((doc) => doc._id) } });
    }
    return true;
  } catch {
    recordDiagnosticMetadata("memory", { name: "CorrectionMemoryWriteError" });
    return false;
  }
}

export async function deleteAiCorrection(scope: string, ownerId: string, entryId: string): Promise<boolean> {
  const collection = getAiCorrectionsCollection<AiCorrectionDocument>();
  if (!isDbReady() || !collection) return false;
  try {
    const result = await collection.deleteOne({
      _id: correctionId(scope, ownerId, entryId),
      scopeKey: hashUserId(scope),
      ownerKey: hashUserId(ownerId),
    });
    return result.deletedCount === 1;
  } catch {
    recordDiagnosticMetadata("memory", { name: "CorrectionMemoryDeleteError" });
    return false;
  }
}

export async function clearAiCorrections(scope: string, ownerId: string): Promise<boolean> {
  const collection = getAiCorrectionsCollection<AiCorrectionDocument>();
  if (!isDbReady() || !collection) return false;
  try {
    await collection.deleteMany({ scopeKey: hashUserId(scope), ownerKey: hashUserId(ownerId) });
    return true;
  } catch {
    recordDiagnosticMetadata("memory", { name: "CorrectionMemoryClearError" });
    return false;
  }
}

export async function clearAllAiCorrections(ownerId: string): Promise<boolean> {
  const collection = getAiCorrectionsCollection<AiCorrectionDocument>();
  if (!isDbReady() || !collection) return false;
  try {
    await collection.deleteMany({ ownerKey: hashUserId(ownerId) });
    return true;
  } catch {
    recordDiagnosticMetadata("memory", { name: "CorrectionMemoryClearAllError" });
    return false;
  }
}
