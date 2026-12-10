import type { Collection } from "mongodb";
import { logger } from "./logger.js";
import { decrypt, encrypt, hashUserId, hasEncryptionKey } from "./db-crypto.js";
import { privateAgendaCol } from "./db-connection.js";
import type { PrivateAgendaData, PrivateAgendaDoc, PrivateAgendaEvent } from "./db-types.js";

// ── Encrypted personal agenda ────────────────────────────────────────────────

function requirePrivateAgendaCollection(): Collection<PrivateAgendaDoc> {
  if (!privateAgendaCol || !hasEncryptionKey()) {
    throw new Error("Encrypted private agenda storage is unavailable");
  }
  return privateAgendaCol;
}

function isPrivateAgendaPayload(value: unknown): value is PrivateAgendaData {
  if (!value || typeof value !== "object") return false;
  const data = value as Partial<PrivateAgendaData>;
  if (typeof data.userId !== "string" || typeof data.timezone !== "string" || data.timezone.length > 100
    || typeof data.updatedAt !== "string" || !Number.isFinite(Date.parse(data.updatedAt)) || !Array.isArray(data.events)) {
    return false;
  }
  return data.events.every((candidate) => {
    if (!candidate || typeof candidate !== "object") return false;
    const event = candidate as Partial<PrivateAgendaEvent>;
    const recurrence = event.recurrence;
    const validRecurrence = recurrence === undefined || (
      !!recurrence && typeof recurrence === "object"
      && (recurrence.frequency === "daily" || recurrence.frequency === "weekly")
      && typeof recurrence.timezone === "string" && recurrence.timezone.length > 0 && recurrence.timezone.length <= 100
      && typeof recurrence.localTime === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(recurrence.localTime)
      && (recurrence.endsOn === undefined || (typeof recurrence.endsOn === "string" && /^\d{4}-\d{2}-\d{2}$/.test(recurrence.endsOn)))
      && (recurrence.frequency !== "weekly" || Array.isArray(recurrence.weekdays))
      && (recurrence.weekdays === undefined || (
        recurrence.frequency === "weekly" && Array.isArray(recurrence.weekdays)
        && recurrence.weekdays.length > 0 && recurrence.weekdays.length <= 7
        && recurrence.weekdays.every(day => Number.isInteger(day) && day >= 0 && day <= 6)
        && new Set(recurrence.weekdays).size === recurrence.weekdays.length
      ))
      && (recurrence.frequency !== "daily" || recurrence.weekdays === undefined)
    );
    return typeof event.id === "string" && event.id.length > 0 && event.id.length <= 32
      && (event.kind === "event" || event.kind === "timer")
      && typeof event.title === "string" && event.title.length > 0 && event.title.length <= 120
      && typeof event.startsAt === "string" && Number.isFinite(Date.parse(event.startsAt))
      && (event.reminderAt === null || (typeof event.reminderAt === "string" && Number.isFinite(Date.parse(event.reminderAt))))
      && Number.isSafeInteger(event.reminderLeadMs) && (event.reminderLeadMs ?? -1) >= 0
      && ["pending", "sending", "sent", "cancelled", "failed"].includes(event.reminderStatus ?? "")
      && (event.reminderPlan === undefined || (
        Array.isArray(event.reminderPlan) && event.reminderPlan.length <= 4
        && event.reminderPlan.every(item =>
          !!item && typeof item === "object"
          && typeof item.at === "string" && Number.isFinite(Date.parse(item.at))
          && Number.isSafeInteger(item.leadMs) && item.leadMs >= 0,
        )
      ))
      && validRecurrence
      && (event.currentOccurrenceId === undefined || (typeof event.currentOccurrenceId === "string" && event.currentOccurrenceId.length > 0 && event.currentOccurrenceId.length <= 32))
      && (event.seriesId === undefined || (typeof event.seriesId === "string" && event.seriesId.length > 0 && event.seriesId.length <= 32))
      && typeof event.createdAt === "string" && Number.isFinite(Date.parse(event.createdAt))
      && typeof event.updatedAt === "string" && Number.isFinite(Date.parse(event.updatedAt));
  });
}

export async function getPrivateAgenda(discordId: string): Promise<PrivateAgendaData | null> {
  const collection = requirePrivateAgendaCollection();
  const ownerKey = hashUserId(discordId);
  let doc: PrivateAgendaDoc | null;
  try {
    doc = await collection.findOne({ _id: ownerKey });
  } catch {
    throw new Error("Private agenda storage could not be read");
  }
  if (!doc) return null;
  try {
    const data: unknown = JSON.parse(decrypt(doc.encryptedData));
    if (!isPrivateAgendaPayload(data) || data.userId !== discordId) {
      throw new Error("Private agenda owner or payload is invalid");
    }
    return data;
  } catch {
    logger.error({ ownerKey }, "Private agenda could not be decrypted or validated");
    throw new Error("Private agenda data could not be verified");
  }
}

export async function savePrivateAgenda(discordId: string, data: PrivateAgendaData): Promise<void> {
  const collection = requirePrivateAgendaCollection();
  if (!isPrivateAgendaPayload(data) || data.userId !== discordId) {
    throw new Error("Private agenda owner or payload is invalid");
  }
  const ownerKey = hashUserId(discordId);
  try {
    const updatedAt = new Date();
    const encryptedData = encrypt(JSON.stringify({ ...data, userId: discordId, updatedAt: updatedAt.toISOString() }));
    await collection.updateOne(
      { _id: ownerKey },
      { $set: { encryptedData, updatedAt } },
      { upsert: true },
    );
  } catch {
    throw new Error("Private agenda could not be saved securely");
  }
}

export async function getAllPrivateAgendas(): Promise<PrivateAgendaData[]> {
  const collection = requirePrivateAgendaCollection();
  let docs: PrivateAgendaDoc[];
  try {
    docs = await collection.find({}).toArray();
  } catch {
    throw new Error("Private agenda storage could not be read");
  }
  const agendas: PrivateAgendaData[] = [];
  for (const doc of docs) {
    try {
      const data: unknown = JSON.parse(decrypt(doc.encryptedData));
      if (!isPrivateAgendaPayload(data) || hashUserId(data.userId) !== doc._id) {
        throw new Error("Owner key does not match the encrypted payload");
      }
      agendas.push(data);
    } catch {
      logger.error({ ownerKey: doc._id }, "Private agenda record skipped because it could not be verified");
    }
  }
  return agendas;
}
