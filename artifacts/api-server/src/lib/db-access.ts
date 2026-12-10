import { logger } from "./logger.js";
import { hashUserId } from "./db-crypto.js";
import { aiTimezoneCol, betaTestersCol } from "./db-connection.js";
import type { AiTimezoneDoc, BetaTesterDoc } from "./db-types.js";

// ── Beta tester access ──────────────────────────────────────────────────────

export async function addBetaTester(userId: string, addedBy: string): Promise<boolean> {
  if (!betaTestersCol) return false;
  try {
    const existing = await betaTestersCol.findOne({ _id: userId });
    if (existing) return false;
    await betaTestersCol.insertOne({ _id: userId, addedBy, addedAt: new Date() });
    return true;
  } catch (err) {
    logger.error({ err }, "addBetaTester failed");
    return false;
  }
}

export async function removeBetaTester(userId: string): Promise<boolean> {
  if (!betaTestersCol) return false;
  try {
    const result = await betaTestersCol.deleteOne({ _id: userId });
    return result.deletedCount > 0;
  } catch (err) {
    logger.error({ err }, "removeBetaTester failed");
    return false;
  }
}

export async function isBetaTester(userId: string): Promise<boolean> {
  if (!betaTestersCol) return false;
  try {
    const doc = await betaTestersCol.findOne({ _id: userId });
    return !!doc;
  } catch (err) {
    logger.error({ err }, "isBetaTester failed");
    return false;
  }
}

export async function listBetaTesters(): Promise<BetaTesterDoc[]> {
  if (!betaTestersCol) return [];
  try {
    return await betaTestersCol.find({}).sort({ addedAt: -1 }).toArray();
  } catch (err) {
    logger.error({ err }, "listBetaTesters failed");
    return [];
  }
}

// ── AI timezone preference ───────────────────────────────────────────────────

export async function getAiTimezone(discordId: string): Promise<AiTimezoneDoc | null> {
  if (!aiTimezoneCol) return null;
  try {
    return await aiTimezoneCol.findOne({ _id: hashUserId(discordId) });
  } catch (err) {
    logger.error({ err }, "getAiTimezone failed");
    return null;
  }
}

export async function saveAiTimezone(discordId: string, place: string, timezone: string): Promise<void> {
  if (!aiTimezoneCol) return;
  try {
    await aiTimezoneCol.updateOne(
      { _id: hashUserId(discordId) },
      { $set: { place, timezone, updatedAt: new Date() } },
      { upsert: true },
    );
  } catch (err) {
    logger.error({ err }, "saveAiTimezone failed");
  }
}
