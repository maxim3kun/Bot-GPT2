import { CRYPTO_PAPER_MARKET_FILTERS } from "./crypto-strategy.js";
import { assetLabel } from "./crypto-paper-autopilot-assets.js";
import type { CryptoPaperAutopilotAccount } from "./crypto-paper-autopilot-types.js";

export function buildCryptoPaperAutopilotEmbed(account: CryptoPaperAutopilotAccount, language: string) {
  const french = language === "fr";
  const locale = french ? "fr-FR" : "en-GB";
  const money = new Intl.NumberFormat(locale, {
    style: "currency", currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 4,
  });
  const percent = (value: number) => `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;
  const name = (asset: string) => assetLabel(asset);
  const position = account.asset
    ? `${name(account.asset)} · ${account.quantity.toFixed(8)} · ${account.lastMarkPriceEur
      ? money.format(account.lastMarkPriceEur) : (french ? "cours en attente" : "waiting for quote")}`
    : french ? "En euros simulés, en attente d’un signal" : "Simulated euros, waiting for a signal";
  const status = account.status === "running"
    ? french ? "En cours" : "Running"
    : account.status === "finished"
      ? french ? "Terminé" : "Finished" : french ? "Arrêté" : "Stopped";
  const trades = account.trades.slice(-8).reverse().map(trade => {
    const when = new Date(trade.at).toLocaleString(locale, { timeZone: "Europe/Paris" });
    const side = trade.side === "swap"
      ? `${french ? "Échange" : "Swap"} ${name(trade.fromAsset!)} → ${name(trade.asset)}`
      : trade.side === "buy" ? (french ? "Achat" : "Buy") : (french ? "Vente" : "Sell");
    return `${when} · ${side} ${name(trade.asset)} · ${money.format(trade.priceEur)} · ${
      french ? "frais" : "fee"} ${money.format(trade.feeEur)}`;
  }).join("\n");
  const embed = {
    color: account.currentValueEur >= account.budgetEur ? 0x26a269 : 0xe5534b,
    title: french ? "🧪 Paper trading automatique" : "🧪 Automatic paper trading",
    description: french
      ? `Simulation fictive de **10 €**, limitée à **30 jours**. Le classement compare la tendance et le momentum des paires EUR admissibles; les rotations ne se font qu’avec une paire crypto/crypto Binance listée et liquide. **Aucun gain n’est promis; le résultat peut être inférieur à 10 €.**`
      : `A fictional **€10** simulation limited to **30 days**. It ranks trends and momentum across eligible EUR pairs; rotations require a listed, liquid Binance crypto-to-crypto pair. **No profit is promised; the result can be below €10.**`,
    fields: [
      { name: french ? "État" : "Status", value: status, inline: true },
      { name: french ? "Portefeuille estimé" : "Estimated portfolio", value: `${money.format(account.currentValueEur)} · ${percent((account.currentValueEur - account.budgetEur) / account.budgetEur * 100)}`, inline: true },
      { name: french ? "Position" : "Position", value: position, inline: false },
      { name: french ? "Ordres fictifs" : "Paper trades", value: String(account.tradeCount), inline: true },
      { name: french ? "Recul maximal" : "Maximum drawdown", value: `${account.maxDrawdownPercent.toFixed(2)}%`, inline: true },
      { name: french ? "Limite d’arrêt" : "Stop limit", value: "20%", inline: true },
      { name: french ? "Frais / glissement" : "Fees / slippage", value: `${money.format(account.feesEur)} / ${money.format(account.slippageEur)}`, inline: true },
      { name: french ? "Dernière actualisation" : "Last updated", value: new Date(account.lastUpdatedAt).toLocaleString(locale, { timeZone: "Europe/Paris" }), inline: false },
      { name: french ? "Période" : "Period", value: `${new Date(account.startedAt).toLocaleString(locale, { timeZone: "Europe/Paris" })} → ${new Date(account.endsAt).toLocaleString(locale, { timeZone: "Europe/Paris" })}`, inline: false },
      ...(trades ? [{ name: french ? "Derniers ordres fictifs" : "Latest paper trades", value: trades, inline: false }] : []),
      ...(account.stopReason ? [{ name: french ? "État final" : "Final status", value: account.stopReason, inline: false }] : []),
    ],
    footer: {
      text: french
        ? `Binance public · EUR spot hors stablecoins/levier · volume 24 h ≥ ${CRYPTO_PAPER_MARKET_FILTERS.minimumQuoteVolumeEur.toLocaleString("fr-FR")} €, spread ≤ ${CRYPTO_PAPER_MARKET_FILTERS.maximumSpreadPercent} %, historique ≥ 30 j · frais supposés ${account.feeRate * 100}% + glissement ${account.slippageRate * 100}% par ordre; aucune remise zéro frais vérifiée · aucun ordre réel`
        : `Public Binance · EUR spot, no stablecoins/leverage · 24 h volume ≥ €${CRYPTO_PAPER_MARKET_FILTERS.minimumQuoteVolumeEur.toLocaleString("en-GB")}, spread ≤ ${CRYPTO_PAPER_MARKET_FILTERS.maximumSpreadPercent}%, 30+ days history · assumed ${account.feeRate * 100}% fees + ${account.slippageRate * 100}% slippage per simulated trade; no zero-fee discount verified · no real orders`,
    },
  };
  return embed;
}
