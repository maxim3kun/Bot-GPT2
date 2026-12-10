import { logger } from "./logger.js";
import { hashUserId } from "./db-crypto.js";
import { foodHistoryCol } from "./db-connection.js";
import { FOOD_HISTORY_MAX, type FoodHistoryEntry } from "./db-types.js";

// ── Food history CRUD ───────────────────────────────────────────────────────

export async function saveFoodHistory(discordId: string, entry: FoodHistoryEntry): Promise<void> {
  if (!foodHistoryCol) return;
  try {
    const hash = hashUserId(discordId);
    await foodHistoryCol.updateOne(
      { _id: hash },
      {
        $push: {
          entries: {
            $each: [entry],
            $slice: -FOOD_HISTORY_MAX,
          },
        } as never,
        $set: { updatedAt: new Date() },
      },
      { upsert: true },
    );
  } catch (err) {
    logger.error({ err }, "saveFoodHistory failed");
  }
}

export async function getFoodHistory(discordId: string): Promise<FoodHistoryEntry[]> {
  if (!foodHistoryCol) return [];
  try {
    const doc = await foodHistoryCol.findOne({ _id: hashUserId(discordId) });
    return doc?.entries ?? [];
  } catch (err) {
    logger.error({ err }, "getFoodHistory failed");
    return [];
  }
}

export async function clearFoodHistory(discordId: string): Promise<void> {
  if (!foodHistoryCol) return;
  try {
    await foodHistoryCol.deleteOne({ _id: hashUserId(discordId) });
  } catch (err) {
    logger.error({ err }, "clearFoodHistory failed");
  }
}
