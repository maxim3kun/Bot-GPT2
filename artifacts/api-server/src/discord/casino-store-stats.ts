import {
  casinoGamesCol,
  isMongoConnected,
  type CasinoGameDoc,
} from "../lib/db.js";
import { CasinoStorageUnavailableError } from "./casino-store-shared.js";

export async function getCasinoLeaderboard(guildId: string): Promise<Array<{
  userId: string; username: string; netCoins: number; gamesPlayed: number; wins: number;
}>> {
  if (!isMongoConnected() || !casinoGamesCol) throw new CasinoStorageUnavailableError();
  return casinoGamesCol.aggregate<{
    _id: string; username: string; netCoins: number; gamesPlayed: number; wins: number;
  }>([
    { $match: { guildId, status: "settled" } },
    { $sort: { updatedAt: 1 } },
    {
      $group: {
        _id: "$userId",
        username: { $last: "$username" },
        netCoins: { $sum: { $ifNull: ["$netCoins", 0] } },
        gamesPlayed: { $sum: 1 },
        wins: { $sum: { $cond: [{ $eq: ["$won", true] }, 1, 0] } },
      },
    },
    { $sort: { netCoins: -1, gamesPlayed: -1, username: 1 } },
    { $limit: 10 },
  ]).toArray().then(rows => rows.map(row => ({
    userId: row._id,
    username: row.username,
    netCoins: row.netCoins,
    gamesPlayed: row.gamesPlayed,
    wins: row.wins,
  })));
}

export interface CasinoUserStats {
  gamesPlayed: number;
  wins: number;
  netCoins: number;
}

export function summarizeCasinoUserGames(
  games: readonly Pick<CasinoGameDoc, "status" | "netCoins" | "won">[],
): CasinoUserStats {
  const settled = games.filter(game => game.status === "settled");
  return {
    gamesPlayed: settled.length,
    wins: settled.filter(game => game.won === true).length,
    netCoins: settled.reduce((total, game) => total + (game.netCoins ?? 0), 0),
  };
}

export async function getCasinoUserStats(guildId: string, userId: string): Promise<CasinoUserStats> {
  if (!isMongoConnected() || !casinoGamesCol) throw new CasinoStorageUnavailableError();
  const [summary] = await casinoGamesCol.aggregate<CasinoUserStats & { _id: null }>([
    { $match: { guildId, userId, status: "settled" } },
    {
      $group: {
        _id: null,
        gamesPlayed: { $sum: 1 },
        wins: { $sum: { $cond: [{ $eq: ["$won", true] }, 1, 0] } },
        netCoins: { $sum: { $ifNull: ["$netCoins", 0] } },
      },
    },
  ]).toArray();
  return summary
    ? { gamesPlayed: summary.gamesPlayed, wins: summary.wins, netCoins: summary.netCoins }
    : { gamesPlayed: 0, wins: 0, netCoins: 0 };
}
