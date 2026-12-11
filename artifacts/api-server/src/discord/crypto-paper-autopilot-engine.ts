import { directSwapAvailable, marketKeyForAsset } from "./crypto-paper-autopilot-assets.js";
import {
  marketIndexes, signalAt, validateMarket, type Signal,
} from "./crypto-paper-autopilot-market.js";
import {
  addTrade, buy, closeAtExpiry, sell, stopAtRiskLimit, swapDirectly, updateRisk, valueAtClose,
} from "./crypto-paper-autopilot-trading.js";
import {
  HOUR_MS, type CryptoPaperAutopilotAccount, type CryptoPaperMarket,
} from "./crypto-paper-autopilot-types.js";

export function advanceCryptoPaperAutopilot(
  source: CryptoPaperAutopilotAccount,
  market: CryptoPaperMarket,
  nowMs: number,
  stopRequested = false,
): { account: CryptoPaperAutopilotAccount; changed: boolean } {
  const common = validateMarket(market);
  const indexes = marketIndexes(market);
  const account = structuredClone(source);
  const endsAt = Date.parse(account.endsAt);
  let changed = false;

  for (const executionCandle of common) {
    if (executionCandle.openTime <= account.lastProcessedCandleOpenTime ||
      executionCandle.closeTime > endsAt) continue;
    if (executionCandle.openTime - account.lastProcessedCandleOpenTime !== HOUR_MS) {
      throw new Error("Paper autopilot missed one or more closed candles");
    }

    const signals = Object.keys(market).map(asset => signalAt(market, indexes, asset, executionCandle.openTime))
      .filter((signal): signal is Signal => signal !== null);
    const bullish = signals.filter(signal => signal.bullish).sort((a, b) => b.strength - a.strength);
    let nextAsset: Signal | undefined = bullish[0];
    let heldKey: string | null = null;

    if (account.asset) {
      heldKey = marketKeyForAsset(market, account.asset);
      if (!heldKey) throw new Error("The held asset is missing from the verified EUR market list");
      const heldSignal = signals.find(signal => signal.asset === heldKey);
      const rotation = bullish.find(signal => signal.asset !== heldKey &&
        heldSignal !== undefined && signal.strength > heldSignal.strength + 0.02 &&
        directSwapAvailable(market, account.asset!, signal.asset));
      if (heldSignal?.bearish) {
        const heldCandleIndex = indexes[heldKey]!.get(executionCandle.openTime);
        const heldCandle = heldCandleIndex === undefined ? undefined : market[heldKey][heldCandleIndex];
        if (!heldCandle) throw new Error("Missing held-asset execution candle");
        sell(account, heldCandle, "bearish_cross");
        // Do not sell one asset to euros and buy another as a fake direct swap.
        nextAsset = undefined;
      } else if (rotation) {
        const heldCandleIndex = indexes[heldKey]!.get(executionCandle.openTime);
        const heldCandle = heldCandleIndex === undefined ? undefined : market[heldKey][heldCandleIndex];
        const targetCandleIndex = indexes[rotation.asset]!.get(executionCandle.openTime);
        const targetCandle = targetCandleIndex === undefined ? undefined : market[rotation.asset][targetCandleIndex];
        if (!heldCandle || !targetCandle) throw new Error("Missing direct-swap execution candle");
        swapDirectly(account, heldCandle, rotation.asset, targetCandle, executionCandle.openTime);
        nextAsset = undefined;
      }
    }

    if (!account.asset && account.cashEur > 0 && nextAsset) {
      const buyCandleIndex = indexes[nextAsset.asset]!.get(executionCandle.openTime);
      const buyCandle = buyCandleIndex === undefined ? undefined : market[nextAsset.asset][buyCandleIndex];
      if (!buyCandle) throw new Error("Missing selected-asset execution candle");
      buy(account, nextAsset.asset, buyCandle, "trend_entry");
    }

    account.lastProcessedCandleOpenTime = executionCandle.openTime;
    account.lastUpdatedAt = new Date(executionCandle.closeTime).toISOString();
    const value = valueAtClose(account, market, executionCandle.openTime);
    updateRisk(account, value);
    if (account.status === "running" && account.maxDrawdownPercent >= 20) {
      const heldAsset = account.asset ? marketKeyForAsset(market, account.asset) : null;
      const heldIndex = heldAsset ? indexes[heldAsset]!.get(executionCandle.openTime) : undefined;
      const heldCandle = heldAsset && heldIndex !== undefined ? market[heldAsset][heldIndex] : undefined;
      if (heldCandle) stopAtRiskLimit(account, heldCandle);
    }
    changed = true;
    if (account.status !== "running") break;
  }

  if (nowMs >= endsAt) {
    const finalCandle = [...common].reverse().find(candle => candle.closeTime <= endsAt);
    if (!finalCandle) throw new Error("No verified candle available to finish the paper account");
    if (account.asset) {
      const heldAsset = marketKeyForAsset(market, account.asset);
      const assetCandleIndex = heldAsset ? indexes[heldAsset]!.get(finalCandle.openTime) : undefined;
      const assetCandle = heldAsset && assetCandleIndex !== undefined ? market[heldAsset][assetCandleIndex] : undefined;
      if (!assetCandle) throw new Error("Missing final held-asset candle");
      closeAtExpiry(account, assetCandle);
    } else {
      account.status = "finished";
      account.stoppedAt = account.endsAt;
      account.stopReason = "Période de 30 jours terminée.";
      updateRisk(account, account.cashEur);
    }
    account.lastUpdatedAt = new Date(nowMs).toISOString();
    changed = true;
  } else if (stopRequested && account.status === "running") {
    const latest = [...common].reverse().find(candle => candle.closeTime <= nowMs);
    if (latest && account.asset) {
      const heldAsset = marketKeyForAsset(market, account.asset);
      const assetCandleIndex = heldAsset ? indexes[heldAsset]!.get(latest.openTime) : undefined;
      const assetCandle = heldAsset && assetCandleIndex !== undefined ? market[heldAsset][assetCandleIndex] : undefined;
      if (!assetCandle) throw new Error("Missing held-asset candle for stop");
      const priceEur = assetCandle.close * (1 - account.slippageRate);
      const quantity = account.quantity;
      const grossEur = quantity * priceEur;
      const feeEur = grossEur * account.feeRate;
      const slippageEur = quantity * (assetCandle.close - priceEur);
      account.cashEur = grossEur - feeEur;
      account.feesEur += feeEur;
      account.slippageEur += slippageEur;
      addTrade(account, {
        side: "sell", asset: account.asset, at: assetCandle.closeTime, priceEur, quantity,
        feeEur, slippageEur, reason: "stopped",
      });
      account.asset = null;
      account.quantity = 0;
      account.lastMarkPriceEur = null;
      updateRisk(account, account.cashEur);
    }
    account.status = "stopped";
    account.stoppedAt = new Date(nowMs).toISOString();
    account.stopReason = latest
      ? "Arrêt demandé; position fictive clôturée au dernier cours horaire vérifié."
      : "Arrêt demandé; cours vérifié indisponible, position conservée.";
    account.lastUpdatedAt = new Date(nowMs).toISOString();
    changed = true;
  }

  return { account, changed };
}
