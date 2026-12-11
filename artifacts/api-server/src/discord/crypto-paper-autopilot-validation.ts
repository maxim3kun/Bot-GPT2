import { isPaperAsset } from "./crypto-paper-autopilot-assets.js";
import {
  MAX_TRADES_RETAINED, type CryptoPaperAutopilotAccount, type CryptoPaperAutopilotTrade,
} from "./crypto-paper-autopilot-types.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTrade(value: unknown): value is CryptoPaperAutopilotTrade {
  if (!isRecord(value)) return false;
  return ["buy", "sell", "swap"].includes(String(value.side)) && isPaperAsset(value.asset) &&
    (value.side !== "swap" || isPaperAsset(value.fromAsset)) &&
    Number.isFinite(value.at) && Number.isFinite(value.priceEur) && Number(value.priceEur) > 0 &&
    Number.isFinite(value.quantity) && Number(value.quantity) > 0 &&
    Number.isFinite(value.feeEur) && Number(value.feeEur) >= 0 &&
    Number.isFinite(value.slippageEur) && Number(value.slippageEur) >= 0 &&
    ["trend_entry", "bullish_cross", "bearish_cross", "stronger_trend", "risk_limit", "expired", "stopped"]
      .includes(String(value.reason));
}

export function isAccount(value: unknown): value is CryptoPaperAutopilotAccount {
  if (!isRecord(value)) return false;
  return value.version === 1 && typeof value.ownerDiscordId === "string" &&
    /^\d{1,24}$/.test(value.ownerDiscordId) &&
    ["running", "stopped", "finished"].includes(String(value.status)) &&
    value.budgetEur === 10 &&
    Number.isFinite(value.cashEur) && Number(value.cashEur) >= 0 && Number(value.cashEur) <= 10 &&
    (value.asset === null || isPaperAsset(value.asset)) &&
    Number.isFinite(value.quantity) && Number(value.quantity) >= 0 &&
    ((value.asset === null && value.quantity === 0) || (isPaperAsset(value.asset) && Number(value.quantity) > 0)) &&
    typeof value.startedAt === "string" && Number.isFinite(Date.parse(value.startedAt)) &&
    typeof value.endsAt === "string" && Number.isFinite(Date.parse(value.endsAt)) &&
    (value.stoppedAt === undefined || typeof value.stoppedAt === "string") &&
    (value.stopReason === undefined || typeof value.stopReason === "string") &&
    Number.isSafeInteger(value.lastProcessedCandleOpenTime) &&
    typeof value.lastUpdatedAt === "string" && Number.isFinite(Date.parse(value.lastUpdatedAt)) &&
    (value.lastMarkPriceEur === null || (Number.isFinite(value.lastMarkPriceEur) && Number(value.lastMarkPriceEur) > 0)) &&
    Number.isFinite(value.currentValueEur) && Number(value.currentValueEur) >= 0 &&
    Number.isFinite(value.peakValueEur) && Number(value.peakValueEur) >= 0 &&
    Number.isFinite(value.maxDrawdownPercent) && Number(value.maxDrawdownPercent) >= 0 &&
    Number.isFinite(value.feeRate) && Number(value.feeRate) >= 0 && Number(value.feeRate) <= 0.05 &&
    Number.isFinite(value.slippageRate) && Number(value.slippageRate) >= 0 && Number(value.slippageRate) <= 0.05 &&
    Number.isFinite(value.feesEur) && Number(value.feesEur) >= 0 &&
    Number.isFinite(value.slippageEur) && Number(value.slippageEur) >= 0 &&
    Number.isSafeInteger(value.tradeCount) && Number(value.tradeCount) >= 0 &&
    Array.isArray(value.trades) && value.trades.length <= MAX_TRADES_RETAINED && value.trades.every(isTrade);
}
