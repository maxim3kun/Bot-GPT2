import { CRYPTO_ASSETS, isCryptoAsset, type CryptoAsset } from "./crypto-simulator.js";
import {
  binanceDirectSpotPairKey, CRYPTO_PAPER_DIRECT_SWAP_PAIRS, isEligibleBinanceEurSpotSymbol,
} from "./crypto-strategy.js";
import type { CryptoPaperMarket } from "./crypto-paper-autopilot-types.js";

export function isPaperAsset(value: unknown): value is string {
  return isCryptoAsset(value) || isEligibleBinanceEurSpotSymbol(value);
}

export function symbolForAsset(asset: string): string {
  if (isCryptoAsset(asset)) {
    const legacySymbols: Record<CryptoAsset, string> = {
      btc: "BTCEUR", eth: "ETHEUR", sol: "SOLEUR",
    };
    return legacySymbols[asset];
  }
  return asset;
}

export function marketKeyForAsset(market: CryptoPaperMarket, asset: string): string | null {
  if (Object.hasOwn(market, asset)) return asset;
  const symbol = symbolForAsset(asset);
  return Object.hasOwn(market, symbol) ? symbol : null;
}

export function directSwapAvailable(market: CryptoPaperMarket, fromAsset: string, toAsset: string): boolean {
  const fromBase = symbolForAsset(fromAsset).slice(0, -3);
  const toBase = symbolForAsset(toAsset).slice(0, -3);
  return Boolean(market[CRYPTO_PAPER_DIRECT_SWAP_PAIRS]?.has(binanceDirectSpotPairKey(fromBase, toBase)));
}

export function assetLabel(asset: string): string {
  if (isCryptoAsset(asset)) {
    const legacy = CRYPTO_ASSETS[asset];
    return `${legacy.name} (${legacy.ticker}/EUR)`;
  }
  const base = asset.slice(0, -3);
  return `${base} (${base}/EUR)`;
}
