/** Récompenses Shell Game : table de gains, limite quotidienne de pièces et consolation XP. */

import {
  COIN_RANGE, DAILY_COIN_LIMIT, REWARD_TABLE, XP_REWARD,
  type Difficulty, type SGStatsDoc,
} from "./shellgame-shared.js";

// ── Reward system ─────────────────────────────────────────────────────────────

function rollReward(): string {
  const r = Math.random();
  let acc = 0;
  for (const { type, chance } of REWARD_TABLE) {
    acc += chance;
    if (r < acc) return type;
  }
  return "coins";
}

function todayStr(): string {
  return new Date().toISOString().slice(0, 10);
}

function randomCoins(diff: Difficulty): number {
  const [lo, hi] = COIN_RANGE[diff];
  return Math.floor(Math.random() * (hi - lo + 1)) + lo;
}

export interface RewardResult {
  type: string;
  label: string;
  amount?: number;
  coinsBlocked: boolean;
}

export async function grantWinReward(userId: string, stats: SGStatsDoc, difficulty: Difficulty): Promise<RewardResult> {
  const type = rollReward();
  const today = todayStr();

  // Reset daily coin counter if it's a new day
  if (stats.dailyCoinDate !== today) {
    stats.dailyCoinDate = today;
    stats.dailyCoinCount = 0;
  }

  const coinsBlocked = stats.dailyCoinCount >= DAILY_COIN_LIMIT;

  switch (type) {
    case "coins": {
      if (coinsBlocked) {
        // Daily coin limit reached — grant XP instead so the win still feels rewarding
        const xp = XP_REWARD[difficulty];
        stats.xpEarned += xp;
        return { type: "xp_instead", label: `⭐ **+${xp} XP** *(daily coin limit reached — keep playing for XP, achievements & quests!)*`, coinsBlocked: true };
      }
      const coins = randomCoins(difficulty);
      stats.coinsEarned += coins;
      stats.dailyCoinCount++;
      return { type: "coins", label: `🪙 **+${coins} Coins**`, amount: coins, coinsBlocked: false };
    }
    case "xp": {
      const xp = XP_REWARD[difficulty];
      stats.xpEarned += xp;
      return { type: "xp", label: `⭐ **+${xp} XP**`, amount: xp, coinsBlocked };
    }
    case "ticket":
      return { type: "ticket", label: `🎟️ **Lottery Ticket!**`, coinsBlocked };
    case "chest":
      return { type: "chest", label: `📦 **Common Chest!**`, coinsBlocked };
    case "double":
      return { type: "double", label: `✨ **Double Reward Buff!** (next reward doubled)`, coinsBlocked };
    case "diamond":
      stats.diamondsFound++;
      return { type: "diamond", label: `💎 **Diamond!** Rare find!`, coinsBlocked };
    case "mouse":
      return { type: "mouse", label: `🐭 **Nothing…** A sneaky mouse stole it!`, coinsBlocked };
    case "bomb":
      return { type: "bomb", label: `💣 **Bomb!** Your reward exploded — better luck next time!`, coinsBlocked };
    case "jackpot": {
      // Jackpot also respects the daily coin limit
      if (coinsBlocked) {
        const xp = XP_REWARD[difficulty] * 5;
        stats.xpEarned += xp;
        stats.jackpotsFound++;
        return { type: "jackpot_xp", label: `🎰 **JACKPOT! +${xp} XP!** 🎉 *(coin limit reached)*`, amount: xp, coinsBlocked: true };
      }
      const jackpotCoins = randomCoins(difficulty) * 10;
      stats.coinsEarned += jackpotCoins;
      stats.jackpotsFound++;
      stats.dailyCoinCount++;
      return { type: "jackpot", label: `🎰 **JACKPOT! +${jackpotCoins} Coins!** 🎉`, amount: jackpotCoins, coinsBlocked: false };
    }
    default:
      return { type: "coins", label: `🪙 **+${randomCoins(difficulty)} Coins**`, coinsBlocked };
  }
}

/** Small consolation XP granted on loss so players always feel rewarded for playing. */
export function grantLossConsolation(stats: SGStatsDoc, difficulty: Difficulty): string {
  const xp = Math.floor(XP_REWARD[difficulty] / 4); // 25% of win XP
  if (xp > 0) {
    stats.xpEarned += xp;
    return `⭐ **+${xp} XP** *(consolation — keep practicing!)*`;
  }
  return "Keep playing to build your streak! 💪";
}
