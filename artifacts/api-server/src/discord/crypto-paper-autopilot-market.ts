import { CRYPTO_STRATEGY, type HourlyCandle } from "./crypto-strategy.js";
import { isPaperAsset } from "./crypto-paper-autopilot-assets.js";
import { HOUR_MS, type CryptoPaperMarket } from "./crypto-paper-autopilot-types.js";

function meanClose(candles: HourlyCandle[], end: number, window: number): number {
  let sum = 0;
  for (let index = end - window + 1; index <= end; index++) sum += candles[index]!.close;
  return sum / window;
}

export function validateMarket(market: CryptoPaperMarket): HourlyCandle[] {
  const assets = Object.keys(market);
  if (!assets.length || assets.some(asset => !isPaperAsset(asset))) {
    throw new Error("Binance returned no eligible EUR spot markets");
  }
  const base = market[assets[0]!];
  if (!Array.isArray(base) || base.length < CRYPTO_STRATEGY.slowWindow + 2) {
    throw new Error("Insufficient common Binance candle history");
  }
  const indexes = marketIndexes(market);
  const common = base.filter(candle => assets.every(asset => indexes[asset]!.has(candle.openTime)));
  if (common.length < CRYPTO_STRATEGY.slowWindow + 2) throw new Error("Insufficient synchronized market history");
  for (let index = 1; index < common.length; index++) {
    if (common[index]!.openTime - common[index - 1]!.openTime !== HOUR_MS) {
      throw new Error("Synchronized market history has an hourly gap");
    }
  }
  return common;
}

export function marketIndexes(market: CryptoPaperMarket) {
  return Object.fromEntries(Object.keys(market).map(asset => [
    asset,
    new Map(market[asset].map((candle, index) => [candle.openTime, index])),
  ])) as Record<string, Map<number, number>>;
}

export type Signal = { asset: string; bullish: boolean; bearish: boolean; strength: number };
export function signalAt(market: CryptoPaperMarket, indexes: Record<string, Map<number, number>>,
  asset: string, executionOpenTime: number): Signal | null {
  const candles = market[asset], index = indexes[asset].get(executionOpenTime - HOUR_MS);
  const momentumWindow = 24;
  const relativeStrengthWindow = 168;
  if (index === undefined || index < Math.max(CRYPTO_STRATEGY.slowWindow + 1, relativeStrengthWindow)) return null;
  const fast = CRYPTO_STRATEGY.fastWindow, slow = CRYPTO_STRATEGY.slowWindow;
  const currentFast = meanClose(candles, index, fast);
  const currentSlow = meanClose(candles, index, slow);
  const close = candles[index]!.close;
  const momentum24h = close / candles[index - momentumWindow]!.close - 1;
  const momentum7d = close / candles[index - relativeStrengthWindow]!.close - 1;
  const trendStrength = currentFast / currentSlow - 1;
  return {
    asset,
    // Require a confirmed hourly trend and positive 24 h / 7 d momentum.
    bullish: currentFast > currentSlow && close > currentFast && momentum24h > 0 && momentum7d > 0,
    bearish: currentFast < currentSlow || close < currentSlow || momentum24h < -0.04,
    strength: trendStrength * 0.25 + momentum24h * 0.35 + momentum7d * 0.4,
  };
}
