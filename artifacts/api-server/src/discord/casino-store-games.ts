import {
  casinoGamesCol,
  isMongoConnected,
  type CasinoGameDoc,
} from "../lib/db.js";
import { CasinoStorageUnavailableError, duplicateKey } from "./casino-store-shared.js";

export async function createCasinoGame(game: CasinoGameDoc): Promise<boolean> {
  if (!isMongoConnected() || !casinoGamesCol) throw new CasinoStorageUnavailableError();
  try {
    await casinoGamesCol.insertOne(game);
    return true;
  } catch (error) {
    if (!duplicateKey(error)) throw error;
    return false;
  }
}

export async function findCasinoGame(gameId: string, userId?: string): Promise<CasinoGameDoc | null> {
  if (!isMongoConnected() || !casinoGamesCol) throw new CasinoStorageUnavailableError();
  return casinoGamesCol.findOne(userId ? { _id: gameId, userId } : { _id: gameId });
}

export async function updateCasinoGame(
  gameId: string,
  update: Partial<CasinoGameDoc>,
  expectedStatus?: CasinoGameDoc["status"],
  expectedRevision?: number,
): Promise<boolean> {
  if (!isMongoConnected() || !casinoGamesCol) throw new CasinoStorageUnavailableError();
  const filter: Record<string, unknown> = { _id: gameId };
  if (expectedStatus) filter.status = expectedStatus;
  if (expectedRevision !== undefined) filter.revision = expectedRevision;
  const { _id: _ignored, ...fields } = update;
  const result = await casinoGamesCol.updateOne(
    filter as never,
    { $set: { ...fields, updatedAt: new Date() } } as never,
  );
  return result.matchedCount > 0;
}

export async function findExpiredActiveGames(userId: string, cutoff: Date): Promise<CasinoGameDoc[]> {
  if (!isMongoConnected() || !casinoGamesCol) throw new CasinoStorageUnavailableError();
  return casinoGamesCol.find({
    userId,
    status: "active",
    updatedAt: { $lte: cutoff },
  }).toArray();
}
