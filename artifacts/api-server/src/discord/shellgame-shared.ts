/** Types, constantes et store de sessions du Shell Game (partagés entre modules shellgame-*). */

import path from "path";
import type { ChatInputCommandInteraction } from "discord.js";

// ── Asset paths ───────────────────────────────────────────────────────────────

// __dirname is set by the esbuild banner to point at the dist/ folder.
// public/ is one level up.
export const ASSET_BASE = path.resolve((globalThis as any).__dirname ?? __dirname, "../public/shellgame");

// ── Types ─────────────────────────────────────────────────────────────────────

export type Difficulty = "easy" | "medium" | "hard";

export interface SGSession {
  userId: string;
  username: string;
  guildId: string;
  gameId: string;
  wager: number;
  difficulty: Difficulty;
  numCups: number;
  animationDir: string;   // full path to the chosen animation folder
  winningCup: number;     // 1-indexed, from metadata
  phase: "intro" | "shuffle" | "choice" | "reveal" | "done";
  interaction: ChatInputCommandInteraction;
  shuffleTimer?: ReturnType<typeof setTimeout>;
  choiceTimer?: ReturnType<typeof setTimeout>;
  active: boolean;
  dailyPlayRewardCoins?: number;
}

export interface SGStatsDoc {
  userId: string;
  gamesPlayed: number;
  wins: number;
  losses: number;
  currentStreak: number;
  bestStreak: number;
  coinsEarned: number;
  xpEarned: number;
  diamondsFound: number;
  jackpotsFound: number;
  dailyRewardsClaimed: number;
  lastPlayed: Date;
  dailyCoinDate: string | null;
  dailyCoinCount: number;
}

// ── Constants ─────────────────────────────────────────────────────────────────

export const NUM_CUPS: Record<Difficulty, number> = { easy: 3, medium: 4, hard: 5 };
export const CHOICE_TIMEOUT = 15_000;
/** Fallback duration if metadata is missing durationMs (ms). */
export const FALLBACK_DURATION: Record<Difficulty, number> = { easy: 15_000, medium: 16_000, hard: 17_000 };

export const COIN_RANGE: Record<Difficulty, [number, number]> = {
  easy:   [50,  100],
  medium: [100, 200],
  hard:   [200, 400],
};
export const XP_REWARD: Record<Difficulty, number> = { easy: 10, medium: 25, hard: 50 };
export const DAILY_COIN_LIMIT = 3;

export const REWARD_TABLE: { type: string; chance: number }[] = [
  { type: "jackpot", chance: 0.005 },
  { type: "bomb",    chance: 0.005 },
  { type: "mouse",   chance: 0.010 },
  { type: "diamond", chance: 0.020 },
  { type: "double",  chance: 0.030 },
  { type: "chest",   chance: 0.050 },
  { type: "ticket",  chance: 0.080 },
  { type: "xp",      chance: 0.150 },
  { type: "coins",   chance: 0.650 },
];

export const COLORS = { win: 0x57f287, lose: 0xed4245, neutral: 0x5865f2, gold: 0xf1c40f };

// ── Session store ─────────────────────────────────────────────────────────────

export const sessions = new Map<string, SGSession>();
