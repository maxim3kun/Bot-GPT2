import { logger } from "./logger.js";
import { dailyImageQuotaCol } from "./db-connection.js";

export type DailyImageQuotaResult = "reserved" | "limit_reached" | "unavailable";

export async function reserveDailyImageQuota(dayKey: string, limit: number): Promise<DailyImageQuotaResult> {
  const collection = dailyImageQuotaCol;
  if (!collection || !/^\d{4}-\d{2}-\d{2}(?::image)?$/.test(dayKey) || !Number.isInteger(limit) || limit < 1) {
    return "unavailable";
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await collection.updateOne(
        { _id: dayKey, count: { $lt: limit } },
        { $inc: { count: 1 }, $set: { updatedAt: new Date() } },
        { upsert: true },
      );
      return "reserved";
    } catch (error) {
      const isDuplicateKey = typeof error === "object"
        && error !== null
        && "code" in error
        && error.code === 11000;
      if (isDuplicateKey) {
        const current = await collection.findOne({ _id: dayKey }).catch(() => null);
        if ((current?.count ?? 0) >= limit) return "limit_reached";
        continue;
      }
      logger.error({ error }, "Could not reserve daily image quota");
      return "unavailable";
    }
  }
  return "unavailable";
}

export async function releaseDailyImageQuota(dayKey: string): Promise<void> {
  const collection = dailyImageQuotaCol;
  if (!collection || !/^\d{4}-\d{2}-\d{2}(?::image)?$/.test(dayKey)) return;
  try {
    await collection.updateOne(
      { _id: dayKey, count: { $gt: 0 } },
      { $inc: { count: -1 }, $set: { updatedAt: new Date() } },
    );
  } catch (error) {
    logger.error({ error }, "Could not release daily image quota");
  }
}
