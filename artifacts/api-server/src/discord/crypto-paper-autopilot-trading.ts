import type { HourlyCandle } from "./crypto-strategy.js";
import { marketKeyForAsset } from "./crypto-paper-autopilot-assets.js";
import {
  MAX_TRADES_RETAINED, type CryptoPaperAutopilotAccount, type CryptoPaperAutopilotTrade,
  type CryptoPaperAutopilotTradeReason, type CryptoPaperMarket,
} from "./crypto-paper-autopilot-types.js";

export function addTrade(account: CryptoPaperAutopilotAccount, trade: CryptoPaperAutopilotTrade) {
  account.tradeCount++;
  account.trades.push(trade);
  if (account.trades.length > MAX_TRADES_RETAINED) account.trades.splice(0, account.trades.length - MAX_TRADES_RETAINED);
}

export function buy(account: CryptoPaperAutopilotAccount, asset: string, candle: HourlyCandle,
  reason: CryptoPaperAutopilotTradeReason) {
  if (account.cashEur <= 0) return;
  const priceEur = candle.open * (1 + account.slippageRate);
  const feeEur = account.cashEur * account.feeRate;
  const quantity = (account.cashEur - feeEur) / priceEur;
  const slippageEur = quantity * (priceEur - candle.open);
  account.feesEur += feeEur;
  account.slippageEur += slippageEur;
  account.asset = asset;
  account.quantity = quantity;
  account.cashEur = 0;
  addTrade(account, { side: "buy", asset, at: candle.openTime, priceEur, quantity, feeEur, slippageEur, reason });
}

export function sell(account: CryptoPaperAutopilotAccount, candle: HourlyCandle,
  reason: CryptoPaperAutopilotTradeReason) {
  if (!account.asset || account.quantity <= 0) return;
  const asset = account.asset;
  const priceEur = candle.open * (1 - account.slippageRate);
  const quantity = account.quantity;
  const grossEur = quantity * priceEur;
  const feeEur = grossEur * account.feeRate;
  const slippageEur = quantity * (candle.open - priceEur);
  account.cashEur = grossEur - feeEur;
  account.feesEur += feeEur;
  account.slippageEur += slippageEur;
  account.asset = null;
  account.quantity = 0;
  addTrade(account, { side: "sell", asset, at: candle.openTime, priceEur, quantity, feeEur, slippageEur, reason });
}

export function swapDirectly(
  account: CryptoPaperAutopilotAccount,
  fromCandle: HourlyCandle,
  toAsset: string,
  toCandle: HourlyCandle,
  at: number,
) {
  if (!account.asset || account.quantity <= 0) return;
  const fromAsset = account.asset;
  const grossEur = account.quantity * fromCandle.open;
  const feeEur = grossEur * account.feeRate;
  const slippageEur = grossEur * account.slippageRate;
  const netEur = Math.max(0, grossEur - feeEur - slippageEur);
  const quantity = netEur / toCandle.open;
  account.feesEur += feeEur;
  account.slippageEur += slippageEur;
  account.asset = toAsset;
  account.quantity = quantity;
  account.cashEur = 0;
  addTrade(account, {
    side: "swap", asset: toAsset, fromAsset, at, priceEur: toCandle.open,
    quantity, feeEur, slippageEur, reason: "stronger_trend",
  });
}

export function valueAtClose(account: CryptoPaperAutopilotAccount, market: CryptoPaperMarket, time: number): number {
  if (!account.asset) {
    account.lastMarkPriceEur = null;
    return account.cashEur;
  }
  const key = marketKeyForAsset(market, account.asset);
  if (!key) throw new Error("Missing held-asset market data");
  const index = market[key].findIndex(candle => candle.openTime === time);
  const candle = market[key][index];
  if (!candle) throw new Error("Missing held-asset candle");
  account.lastMarkPriceEur = candle.close;
  return account.cashEur + account.quantity * candle.close * (1 - account.slippageRate) * (1 - account.feeRate);
}

export function stopAtRiskLimit(account: CryptoPaperAutopilotAccount, candle: HourlyCandle) {
  if (account.asset && account.quantity > 0) {
    const asset = account.asset;
    const priceEur = candle.close * (1 - account.slippageRate);
    const quantity = account.quantity;
    const grossEur = quantity * priceEur;
    const feeEur = grossEur * account.feeRate;
    const slippageEur = quantity * (candle.close - priceEur);
    account.cashEur = grossEur - feeEur;
    account.feesEur += feeEur;
    account.slippageEur += slippageEur;
    account.asset = null;
    account.quantity = 0;
    account.lastMarkPriceEur = null;
    addTrade(account, { side: "sell", asset, at: candle.closeTime, priceEur, quantity, feeEur, slippageEur, reason: "risk_limit" });
  }
  account.status = "stopped";
  account.stoppedAt = new Date(candle.closeTime).toISOString();
  account.stopReason = "Limite de recul fictif de 20 % atteinte; le test a été arrêté.";
  account.lastUpdatedAt = account.stoppedAt;
  updateRisk(account, account.cashEur);
}

export function updateRisk(account: CryptoPaperAutopilotAccount, value: number) {
  account.currentValueEur = value;
  account.peakValueEur = Math.max(account.peakValueEur, value);
  if (account.peakValueEur > 0) {
    account.maxDrawdownPercent = Math.max(account.maxDrawdownPercent,
      ((account.peakValueEur - value) / account.peakValueEur) * 100);
  }
}

export function closeAtExpiry(account: CryptoPaperAutopilotAccount, candle: HourlyCandle) {
  if (account.asset && account.quantity > 0) {
    const asset = account.asset;
    const priceEur = candle.close * (1 - account.slippageRate);
    const quantity = account.quantity;
    const grossEur = quantity * priceEur;
    const feeEur = grossEur * account.feeRate;
    const slippageEur = quantity * (candle.close - priceEur);
    account.cashEur = grossEur - feeEur;
    account.feesEur += feeEur;
    account.slippageEur += slippageEur;
    account.asset = null;
    account.quantity = 0;
    addTrade(account, {
      side: "sell", asset, at: candle.closeTime, priceEur, quantity, feeEur, slippageEur, reason: "expired",
    });
  }
  account.status = "finished";
  account.stoppedAt = account.endsAt;
  account.stopReason = "Période de 30 jours terminée.";
  account.lastMarkPriceEur = null;
  updateRisk(account, account.cashEur);
}
