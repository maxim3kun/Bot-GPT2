import assert from "node:assert/strict";
import test from "node:test";
import {
  binanceDirectSpotPairKey,
  buildCrossoverBacktestEmbed,
  createBinanceLiquidEurPaperMarketProvider,
  createBinanceHourlyCandleProvider,
  CRYPTO_PAPER_DIRECT_SWAP_PAIRS,
  parseBinanceHourlyCandles,
  runSmaCrossoverBacktest,
  selectBinanceEurSpotMarkets,
  type HourlyCandle,
} from "../src/discord/crypto-strategy.js";

const hour = 60 * 60 * 1000;
const now = 1_800_000_000_000;

function row(openTime: number, open: number, high: number, low: number, close: number, closeTime = openTime + hour - 1) {
  return [openTime, String(open), String(high), String(low), String(close), "1", closeTime, "1", 1, "1", "1", "0"];
}

function candle(index: number, close: number, open = close): HourlyCandle {
  return {
    openTime: now - (12 - index) * hour,
    open,
    high: Math.max(open, close) + 1,
    low: Math.min(open, close) - 1,
    close,
    closeTime: now - (12 - index) * hour + hour - 1,
  };
}

test("Binance parser keeps only complete, ordered, continuous hourly EUR candles", () => {
  const completed = row(now - 2 * hour, 10, 12, 9, 11);
  const partial = row(now - hour, 11, 12, 10, 11, now + hour);
  assert.deepEqual(parseBinanceHourlyCandles([completed, partial], now), [{
    openTime: now - 2 * hour,
    open: 10,
    high: 12,
    low: 9,
    close: 11,
    closeTime: now - hour - 1,
  }]);

  assert.throws(() => parseBinanceHourlyCandles({ error: "bad" }, now), /invalid candle list/i);
  assert.throws(() => parseBinanceHourlyCandles([row(now - 3 * hour, 10, 9, 8, 10)], now), /invalid candle values/i);
  assert.throws(() => parseBinanceHourlyCandles([
    row(now - 4 * hour, 10, 12, 9, 11),
    row(now - 2 * hour, 11, 12, 10, 11),
  ], now), /hourly gap/i);
});

test("public Binance candle provider uses a fixed EUR symbol and short cache", async () => {
  let calls = 0;
  let requested = "";
  const provider = createBinanceHourlyCandleProvider(async input => {
    calls++;
    requested = String(input);
    return new Response(JSON.stringify([
      row(now - 2 * hour, 10, 12, 9, 11),
      row(now - hour, 11, 12, 10, 11, now + hour),
    ]), { status: 200 });
  }, () => now, 5_000);

  const first = await provider("btc");
  const cached = await provider("btc");
  assert.equal(calls, 1);
  assert.match(requested, /api\.binance\.com\/api\/v3\/klines\?symbol=BTCEUR&interval=1h&limit=721/);
  assert.equal(first.length, 1);
  assert.equal(cached[0]?.close, 11);
});

test("EUR universe keeps every liquid spot pair and excludes stable, leveraged and thin markets", () => {
  const exchangeInfo = { symbols: [
    { symbol: "BTCEUR", baseAsset: "BTC", quoteAsset: "EUR", status: "TRADING", isSpotTradingAllowed: true },
    { symbol: "ADAEUR", baseAsset: "ADA", quoteAsset: "EUR", status: "TRADING", isSpotTradingAllowed: true },
    { symbol: "USDCEUR", baseAsset: "USDC", quoteAsset: "EUR", status: "TRADING", isSpotTradingAllowed: true },
    { symbol: "BTCDOWNEUR", baseAsset: "BTCDOWN", quoteAsset: "EUR", status: "TRADING", isSpotTradingAllowed: true },
    { symbol: "THINEUR", baseAsset: "THIN", quoteAsset: "EUR", status: "TRADING", isSpotTradingAllowed: true },
    { symbol: "WIDEEUR", baseAsset: "WIDE", quoteAsset: "EUR", status: "TRADING", isSpotTradingAllowed: true },
    { symbol: "OLDEUR", baseAsset: "OLD", quoteAsset: "EUR", status: "BREAK", isSpotTradingAllowed: true },
    { symbol: "BTCUSDT", baseAsset: "BTC", quoteAsset: "USDT", status: "TRADING", isSpotTradingAllowed: true },
  ] };
  const tickerStatistics = [
    { symbol: "BTCEUR", quoteVolume: "1000000", bidPrice: "100", askPrice: "100.2" },
    { symbol: "ADAEUR", quoteVolume: "150000", bidPrice: "1", askPrice: "1.005" },
    { symbol: "USDCEUR", quoteVolume: "10000000", bidPrice: "0.99", askPrice: "1" },
    { symbol: "BTCDOWNEUR", quoteVolume: "10000000", bidPrice: "1", askPrice: "1.001" },
    { symbol: "THINEUR", quoteVolume: "99999", bidPrice: "1", askPrice: "1.001" },
    { symbol: "WIDEEUR", quoteVolume: "900000", bidPrice: "1", askPrice: "1.02" },
    { symbol: "OLDEUR", quoteVolume: "900000", bidPrice: "1", askPrice: "1.001" },
    { symbol: "BTCUSDT", quoteVolume: "900000", bidPrice: "1", askPrice: "1.001" },
  ];
  assert.deepEqual(selectBinanceEurSpotMarkets(exchangeInfo, tickerStatistics).map(market => market.symbol), [
    "BTCEUR", "ADAEUR",
  ]);
  assert.deepEqual(
    selectBinanceEurSpotMarkets(exchangeInfo, tickerStatistics, { requiredSymbols: ["THINEUR"] })
      .map(market => market.symbol),
    ["THINEUR", "BTCEUR", "ADAEUR"],
    "keep a held asset available for a safe paper exit even after it falls below the entry liquidity threshold",
  );
});

test("paper market provider fetches only the filtered EUR universe and caches the candle set", async () => {
  let calls = 0;
  const currentHourOpen = Math.floor(now / hour) * hour;
  const history = Array.from({ length: 720 }, (_, index) => {
    const openTime = currentHourOpen - 720 * hour + index * hour;
    return row(openTime, 10, 11, 9, 10, openTime + hour - 1);
  });
  const response = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  const provider = createBinanceLiquidEurPaperMarketProvider(async input => {
    calls++;
    const url = new URL(String(input));
    if (url.pathname.endsWith("/exchangeInfo")) {
      return response({ symbols: [
        { symbol: "BTCEUR", baseAsset: "BTC", quoteAsset: "EUR", status: "TRADING", isSpotTradingAllowed: true },
        { symbol: "ADAEUR", baseAsset: "ADA", quoteAsset: "EUR", status: "TRADING", isSpotTradingAllowed: true },
        { symbol: "THINEUR", baseAsset: "THIN", quoteAsset: "EUR", status: "TRADING", isSpotTradingAllowed: true },
        { symbol: "ADABTC", baseAsset: "ADA", quoteAsset: "BTC", status: "TRADING", isSpotTradingAllowed: true },
      ] });
    }
    if (url.pathname.endsWith("/ticker/24hr")) {
      return response([
        { symbol: "BTCEUR", quoteVolume: "1000000", bidPrice: "99.9", askPrice: "100", lastPrice: "100" },
        { symbol: "ADAEUR", quoteVolume: "500000", bidPrice: "0.999", askPrice: "1", lastPrice: "1" },
        { symbol: "THINEUR", quoteVolume: "100", bidPrice: "10", askPrice: "10.01" },
        { symbol: "ADABTC", quoteVolume: "20000", bidPrice: "0.0000995", askPrice: "0.0001" },
      ]);
    }
    assert.match(url.pathname, /\/klines$/);
    assert.ok(["BTCEUR", "ADAEUR"].includes(url.searchParams.get("symbol") ?? ""));
    return response(history);
  }, () => now, 60_000);

  const first = await provider();
  const cached = await provider();
  assert.deepEqual(Object.keys(first).sort(), ["ADAEUR", "BTCEUR"]);
  assert.equal(first.BTCEUR?.length, 720);
  assert.equal(first.ADAEUR?.length, 720);
  const directPairs = first[CRYPTO_PAPER_DIRECT_SWAP_PAIRS];
  assert.ok(directPairs?.has(binanceDirectSpotPairKey("ADA", "BTC")));
  assert.equal(cached.BTCEUR?.length, 720);
  assert.equal(calls, 4, "one metadata request, one ticker request and two eligible candle requests");
});

test("moving-average crossover waits for completed candles and fills on the next open", () => {
  const closes = [10, 10, 10, 11, 12, 13, 14, 10, 8, 6, 6, 6];
  const candles = closes.map((close, index) => candle(index, close, close));
  const result = runSmaCrossoverBacktest("btc", candles, {
    initialEur: 10,
    feeRate: 0,
    slippageRate: 0,
    fastWindow: 2,
    slowWindow: 3,
  });

  assert.deepEqual(result.trades.map(trade => trade.side), ["buy", "sell"]);
  assert.equal(result.trades[0]?.at, candles[4]?.openTime);
  assert.equal(result.trades[0]?.priceEur, candles[4]?.open);
  assert.equal(result.trades[1]?.at, candles[8]?.openTime);
  assert.equal(result.tradeCount, 2);
  assert.ok(result.finalValueEur < 10);
  assert.ok(result.maxDrawdownPercent > 0);
});

test("backtest applies slippage to fills and includes a chronological holdout", () => {
  const closes = [10, 10, 10, 11, 12, 13, 14, 10, 8, 6, 6, 6];
  const candles = closes.map((close, index) => candle(index, close, close));
  const baseline = runSmaCrossoverBacktest("btc", candles, {
    feeRate: 0,
    slippageRate: 0,
    fastWindow: 2,
    slowWindow: 3,
  });
  const slipped = runSmaCrossoverBacktest("btc", candles, {
    feeRate: 0,
    slippageRate: 0.01,
    fastWindow: 2,
    slowWindow: 3,
  });
  assert.equal(slipped.trades[0]?.priceEur, candles[4]!.open * 1.01);
  assert.equal(slipped.trades[1]?.priceEur, candles[8]!.open * 0.99);
  assert.ok(slipped.slippageEur > 0);
  assert.ok(slipped.finalValueEur < baseline.finalValueEur);
  assert.equal(slipped.validation, undefined, "short fixtures should not imply a meaningful holdout");

  const longer = Array.from({ length: 50 }, (_, index) => ({
    ...candle(index, 10, 10),
    openTime: now - (50 - index) * hour,
    closeTime: now - (50 - index) * hour + hour - 1,
  }));
  const validated = runSmaCrossoverBacktest("eth", longer, {
    feeRate: 0,
    slippageRate: 0,
    fastWindow: 2,
    slowWindow: 3,
  });
  assert.equal(validated.validation?.candleCount, 10);
  assert.equal(validated.validation?.periodStart, longer[40]!.openTime);
  assert.equal(validated.validation?.finalValueEur, 10);
  const report = buildCrossoverBacktestEmbed(validated, "fr").toJSON();
  assert.ok(report.fields?.some(field => field.name === "Glissement estimé"));
  assert.ok(report.fields?.some(field => field.name.includes("Validation chronologique")));
  assert.match(report.footer?.text ?? "", /pas une prévision/);
  assert.match(report.footer?.text ?? "", /aucun ordre réel/);
});

test("backtest includes assumed fees and rejects insufficient or invalid input", () => {
  const candles = [10, 10, 10, 11, 12, 13, 14, 10, 8, 6, 6, 6].map((close, index) => candle(index, close));
  const result = runSmaCrossoverBacktest("eth", candles, {
    feeRate: 0.001,
    fastWindow: 2,
    slowWindow: 3,
  });
  assert.ok(result.feesEur > 0);
  assert.ok(result.slippageEur > 0);
  assert.equal(result.asset, "eth");
  assert.throws(() => runSmaCrossoverBacktest("btc", candles.slice(0, 4), { fastWindow: 2, slowWindow: 3 }), /not enough/i);
  assert.throws(() => runSmaCrossoverBacktest("btc", candles, { feeRate: -0.1 }), /fee rate/i);
  assert.throws(() => runSmaCrossoverBacktest("btc", candles, { slippageRate: -0.1 }), /slippage rate/i);
  const discontinuous = candles.slice(0, 5);
  discontinuous[1] = { ...discontinuous[1]!, openTime: discontinuous[1]!.openTime + 10 };
  assert.throws(() => runSmaCrossoverBacktest("btc", discontinuous, {
    fastWindow: 2,
    slowWindow: 3,
  }), /continuous hourly data/i);
});
