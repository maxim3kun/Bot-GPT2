function normalize(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

export function isExplicitResearchChartRequest(text: string): boolean {
  const value = normalize(text);
  if (/\b(?:no|not|without|sans|pas de|aucun|aucune)\s+(?:a|un|une|le|la|les|the|a|an)?\s*(?:chart|graph|plot|graphique|graphe|courbe|diagramme|histogramme|grafico|grafica|grafik|wykres|グラフ|チャート)\b/.test(value)) {
    return false;
  }
  return /\b(?:charts?|graphs?|plots?|visuali[sz](?:e|es|ed|ing|ation)|graphique(?:s)?|graphes?|courbes?|diagrammes?|histogrammes?|grafico(?:s)?|graficas?|diagramma|diagrammi|grafiek(?:en)?|wykres(?:y)?|диаграмм[ауы]?|график[а-я]*|grafik(?:ler|i)?|ciz(?:im|)\b)/.test(value) ||
    /グラフ|チャート|図表/.test(value);
}

/** Stock-price charts stay disabled until a public-data redistribution licence is secured. */
export function isUnlicensedMarketDataRequest(text: string): boolean {
  const value = normalize(text);
  const market = /\b(?:bourse|marches? financiers?|actions?|stock(?:s)?|shares?|equity|equities|ticker|akcie|акци[яи])\b/.test(value);
  const quote = /\b(?:cours|cotation|prix|quote|quotes|price|prices|performance|quotation|cotizacion|kurso|aktienkurs|share\s+price|stock\s+price|marktpreis|market\s+cap|capitali[sz]ation|market\s+value)\b/.test(value);
  const namedMarketQuery = /\bbourse\s+(?:pour|de|du|sur|of|for|on)\s+[\p{L}\p{N}]/u.test(value);
  const cryptoAsset = /\b(?:crypto(?:currenc(?:y|ies))?|bitcoin|btc|ethereum|ether|eth|solana|xrp|dogecoin|doge|binance|coinbase|kraken)\b/.test(value);
  const cryptoExchangeChart = /\b(?:binance|coinbase|kraken)\b/.test(value) && isExplicitResearchChartRequest(text);
  return market && (quote || namedMarketQuery || isExplicitResearchChartRequest(text)) ||
    cryptoAsset && (quote || cryptoExchangeChart);
}
