import type { Collection } from "mongodb";
import { CRYPTO_PAPER_DIRECT_SWAP_PAIRS, type HourlyCandle } from "./crypto-strategy.js";

export const CRYPTO_PAPER_AUTOPILOT_DAYS = 30;
export const CRYPTO_PAPER_AUTOPILOT_DURATION_MS = CRYPTO_PAPER_AUTOPILOT_DAYS * 24 * 60 * 60 * 1000;
export const CRYPTO_PAPER_AUTOPILOT_POLL_MS = 5 * 60_000;
export const MAX_TRADES_RETAINED = 50;
export const HOUR_MS = 60 * 60 * 1000;

export type CryptoPaperAutopilotStatus = "running" | "stopped" | "finished";
export type CryptoPaperAutopilotTradeReason =
  | "trend_entry" | "bullish_cross" | "bearish_cross" | "stronger_trend"
  | "risk_limit" | "expired" | "stopped";

export interface CryptoPaperAutopilotTrade {
  side: "buy" | "sell" | "swap";
  asset: string;
  fromAsset?: string;
  at: number;
  priceEur: number;
  quantity: number;
  feeEur: number;
  slippageEur: number;
  reason: CryptoPaperAutopilotTradeReason;
}

export interface CryptoPaperAutopilotAccount {
  version: 1;
  ownerDiscordId: string;
  status: CryptoPaperAutopilotStatus;
  budgetEur: 10;
  cashEur: number;
  asset: string | null;
  quantity: number;
  startedAt: string;
  endsAt: string;
  stoppedAt?: string;
  stopReason?: string;
  lastProcessedCandleOpenTime: number;
  lastUpdatedAt: string;
  lastMarkPriceEur: number | null;
  currentValueEur: number;
  peakValueEur: number;
  maxDrawdownPercent: number;
  feeRate: number;
  slippageRate: number;
  feesEur: number;
  slippageEur: number;
  tradeCount: number;
  trades: CryptoPaperAutopilotTrade[];
}

export interface CryptoPaperAutopilotDocument {
  _id: string;
  encryptedData: string;
  revision: number;
  status: CryptoPaperAutopilotStatus;
  updatedAt: Date;
}

export type CryptoPaperAutopilotCollection = Pick<
  Collection<CryptoPaperAutopilotDocument>,
  "find" | "findOne" | "updateOne"
>;

export type CryptoPaperMarket = Record<string, HourlyCandle[]> & {
  [CRYPTO_PAPER_DIRECT_SWAP_PAIRS]?: Set<string>;
};

export type Dependencies = {
  ownerId: () => string;
  ready: () => boolean;
  collection: () => CryptoPaperAutopilotCollection | null;
  hash: (value: string) => string;
  encrypt: (value: string) => string;
  decrypt: (value: string) => string;
  market: (requiredSymbols?: string[]) => Promise<CryptoPaperMarket>;
  now: () => Date;
};

export type CryptoPaperAutopilotRead =
  | { status: "ok"; account: CryptoPaperAutopilotAccount }
  | { status: "empty" | "unavailable" | "error" | "forbidden" };

export type CryptoPaperAutopilotStart =
  | { status: "created"; account: CryptoPaperAutopilotAccount }
  | { status: "exists"; account: CryptoPaperAutopilotAccount }
  | { status: "unavailable" | "market_unavailable" | "error" | "forbidden" };

export type CryptoPaperAutopilotStop =
  | { status: "stopped"; account: CryptoPaperAutopilotAccount }
  | { status: "already_stopped"; account: CryptoPaperAutopilotAccount }
  | { status: "empty" | "unavailable" | "error" | "forbidden" };
