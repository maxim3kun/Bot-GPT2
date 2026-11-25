import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { createBinanceLiveConnection } from "../src/discord/binance-live-connection.js";

const ownerId = "562005937884233730";
const apiKey = "test-api-key";
const apiSecret = "test-api-secret";
const fixedTime = 1_800_000_000_000;

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

const readOnlyRestrictions = {
  enableReading: true,
  enableWithdrawals: false,
  enableInternalTransfer: false,
  enableMargin: false,
  enableFutures: false,
  enableSpotAndMarginTrading: false,
  enableVanillaOptions: false,
  enablePortfolioMarginTrading: false,
  permitsUniversalTransfer: false,
};

function fakeBinance(fetcherOverride?: (url: URL, init?: RequestInit) => Response) {
  const requests: Array<{ url: URL; init?: RequestInit }> = [];
  const fetcher = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    requests.push({ url, init });
    if (fetcherOverride) return fetcherOverride(url, init);
    if (url.pathname === "/api/v3/time") return jsonResponse({ serverTime: fixedTime });
    if (url.pathname === "/sapi/v1/account/apiRestrictions") return jsonResponse(readOnlyRestrictions);
    if (url.pathname === "/api/v3/account") {
      return jsonResponse({
        balances: [
          { asset: "BTC", free: "0.00012000", locked: "0.00000000" },
          { asset: "EUR", free: "8.50", locked: "1.50" },
          { asset: "ETH", free: "0.00000000", locked: "0.00000000" },
        ],
      });
    }
    if (url.pathname === "/api/v3/ticker/price") {
      return jsonResponse([
        { symbol: "BTCEUR", price: "10000" },
        { symbol: "BTCUSDT", price: "10800" },
        { symbol: "EURUSDT", price: "1.08" },
      ]);
    }
    return jsonResponse({ code: -1100, msg: "unknown endpoint" }, 400);
  };
  return { requests, fetcher };
}

test("missing credentials fail closed without contacting Binance", async () => {
  const { requests, fetcher } = fakeBinance();
  const client = createBinanceLiveConnection({
    ownerId,
    credentials: () => ({}),
    fetcher,
    now: () => fixedTime,
  });
  assert.deepEqual(await client.getBalance(ownerId), { status: "not_configured" });
  assert.equal(requests.length, 0);
});

test("only the configured Discord owner can read the Binance balance", async () => {
  const { requests, fetcher } = fakeBinance();
  const client = createBinanceLiveConnection({
    ownerId,
    credentials: () => ({ apiKey, apiSecret }),
    fetcher,
    now: () => fixedTime,
  });
  assert.deepEqual(await client.getBalance("another-discord-user"), { status: "forbidden" });
  assert.equal(requests.length, 0);
});

test("balance reads sign private GET calls and only return non-zero assets", async () => {
  const { requests, fetcher } = fakeBinance();
  const client = createBinanceLiveConnection({
    ownerId,
    credentials: () => ({ apiKey, apiSecret }),
    fetcher,
    now: () => fixedTime,
  });

  assert.deepEqual(await client.getBalance(ownerId), {
    status: "ready",
    retrievedAt: new Date(fixedTime).toISOString(),
      valuation: {
        status: "complete",
        estimatedTotalEur: 11.2,
        unpricedAssets: [],
        pricesObservedAt: new Date(fixedTime).toISOString(),
      },
    balances: [
      { asset: "BTC", free: "0.00012000", locked: "0.00000000", estimatedValueEur: 1.2 },
      { asset: "EUR", free: "8.50", locked: "1.50", estimatedValueEur: 10 },
    ],
  });
  assert.equal(requests.length, 4);
  assert.deepEqual(requests.map(({ url }) => url.pathname), [
    "/api/v3/time",
    "/sapi/v1/account/apiRestrictions",
    "/api/v3/account",
    "/api/v3/ticker/price",
  ]);
  for (const { url, init } of requests.slice(1, 3)) {
    assert.equal(init?.method, "GET");
    assert.equal(init?.headers && (init.headers as Record<string, string>)["X-MBX-APIKEY"], apiKey);
    const signature = url.searchParams.get("signature");
    assert.ok(signature);
    const params = new URLSearchParams(url.search);
    params.delete("signature");
    assert.equal(signature, createHmac("sha256", apiSecret).update(params.toString()).digest("hex"));
    assert.equal(url.href.includes(apiSecret), false);
  }
  assert.ok(requests.every(({ url }) => !url.pathname.includes("/order")));
  assert.ok(requests.every(({ init }) => init?.method === "GET" || init?.method === undefined));
  assert.equal(requests[3]?.init?.headers && (requests[3].init?.headers as Record<string, string>)["X-MBX-APIKEY"], undefined);
});

test("any non-read permission or missing read permission blocks balance access", async () => {
  for (const patch of [
    { enableReading: false },
    { enableWithdrawals: true },
    { enableInternalTransfer: true },
    { enableMargin: true },
    { enableFutures: true },
    { enableSpotAndMarginTrading: true },
    { enableVanillaOptions: true },
    { enablePortfolioMarginTrading: true },
    { permitsUniversalTransfer: true },
    { enableWithdrawals: undefined },
  ]) {
    const { fetcher } = fakeBinance(url => {
      if (url.pathname === "/api/v3/time") return jsonResponse({ serverTime: fixedTime });
      if (url.pathname === "/sapi/v1/account/apiRestrictions") {
        return jsonResponse({ ...readOnlyRestrictions, ...patch });
      }
      return jsonResponse({ balances: [] });
    });
    const client = createBinanceLiveConnection({
      ownerId,
      credentials: () => ({ apiKey, apiSecret }),
      fetcher,
      now: () => fixedTime,
    });
    assert.deepEqual(await client.getBalance(ownerId), { status: "unsafe_permissions" });
  }
});

test("malformed account balances are not returned", async () => {
  const { fetcher } = fakeBinance(url => {
    if (url.pathname === "/api/v3/time") return jsonResponse({ serverTime: fixedTime });
    if (url.pathname === "/sapi/v1/account/apiRestrictions") return jsonResponse(readOnlyRestrictions);
    return jsonResponse({ balances: [{ asset: "@everyone", free: "10", locked: "0" }] });
  });
  const client = createBinanceLiveConnection({
    ownerId,
    credentials: () => ({ apiKey, apiSecret }),
    fetcher,
    now: () => fixedTime,
  });
  assert.deepEqual(await client.getBalance(ownerId), { status: "balance_asset_invalid" });
});

test("balance response shape failures are reported without returning private values", async () => {
  const cases = [
    { value: {}, expected: "balance_list_missing" },
    { value: { balances: {} }, expected: "balance_list_invalid" },
    { value: { balances: [{ asset: "BTC", free: "1", locked: 4 }] }, expected: "balance_value_invalid" },
    { value: { balances: [null] }, expected: "balance_entry_invalid" },
    { value: { balances: [{ asset: "@everyone", free: "1", locked: "0" }] }, expected: "balance_asset_invalid" },
  ] as const;
  for (const { value, expected } of cases) {
    const { fetcher } = fakeBinance(url => {
      if (url.pathname === "/api/v3/time") return jsonResponse({ serverTime: fixedTime });
      if (url.pathname === "/sapi/v1/account/apiRestrictions") return jsonResponse(readOnlyRestrictions);
      return jsonResponse(value);
    });
    const client = createBinanceLiveConnection({
      ownerId,
      credentials: () => ({ apiKey, apiSecret }),
      fetcher,
      now: () => fixedTime,
    });
    assert.deepEqual(await client.getBalance(ownerId), { status: expected });
  }
});

test("zero balances with an unsupported asset label are safely ignored", async () => {
  const { fetcher } = fakeBinance(url => {
    if (url.pathname === "/api/v3/time") return jsonResponse({ serverTime: fixedTime });
    if (url.pathname === "/sapi/v1/account/apiRestrictions") return jsonResponse(readOnlyRestrictions);
    return jsonResponse({
      balances: [{ free: "0.00000000", locked: "0.00000000" }],
    });
  });
  const client = createBinanceLiveConnection({
    ownerId,
    credentials: () => ({ apiKey, apiSecret }),
    fetcher,
    now: () => fixedTime,
  });
  assert.deepEqual(await client.getBalance(ownerId), {
    status: "ready",
    retrievedAt: new Date(fixedTime).toISOString(),
    valuation: {
      status: "complete",
      estimatedTotalEur: null,
      unpricedAssets: [],
      pricesObservedAt: null,
    },
    balances: [],
  });
});

test("direct EUR markets and USDT conversion create an estimated total", async () => {
  const { fetcher } = fakeBinance(url => {
    if (url.pathname === "/api/v3/time") return jsonResponse({ serverTime: fixedTime });
    if (url.pathname === "/sapi/v1/account/apiRestrictions") return jsonResponse(readOnlyRestrictions);
    if (url.pathname === "/api/v3/account") {
      return jsonResponse({
        balances: [
          { asset: "EDU", free: "0.93219953", locked: "0" },
          { asset: "EUR", free: "1", locked: "0" },
        ],
      });
    }
    if (url.pathname === "/api/v3/ticker/price") {
      return jsonResponse([
        { symbol: "EDUEUR", price: "0.04314" },
        { symbol: "EDUUSDT", price: "0.05" },
        { symbol: "EURUSDT", price: "1.25" },
      ]);
    }
    return jsonResponse({ code: -1100, msg: "unknown endpoint" }, 400);
  });
  const client = createBinanceLiveConnection({
    ownerId,
    credentials: () => ({ apiKey, apiSecret }),
    fetcher,
    now: () => fixedTime,
  });
  const result = await client.getBalance(ownerId);
  assert.equal(result.status, "ready");
  if (result.status !== "ready") return;
  assert.equal(result.balances.find(({ asset }) => asset === "EUR")?.estimatedValueEur, 1);
  assert.equal(result.balances.find(({ asset }) => asset === "EDU")?.estimatedValueEur, 0.040215087724199995);
  assert.equal(result.valuation.status, "complete");
  assert.equal(result.valuation.estimatedTotalEur, 1.040215087724199995);
});

test("missing market prices keep the private balance readable and label estimates partial", async () => {
  const { fetcher } = fakeBinance(url => {
    if (url.pathname === "/api/v3/time") return jsonResponse({ serverTime: fixedTime });
    if (url.pathname === "/sapi/v1/account/apiRestrictions") return jsonResponse(readOnlyRestrictions);
    if (url.pathname === "/api/v3/account") {
      return jsonResponse({
        balances: [
          { asset: "EUR", free: "1", locked: "0" },
          { asset: "UNKNOWN", free: "2", locked: "0" },
        ],
      });
    }
    if (url.pathname === "/api/v3/ticker/price") return jsonResponse([]);
    return jsonResponse({ code: -1100, msg: "unknown endpoint" }, 400);
  });
  const client = createBinanceLiveConnection({
    ownerId,
    credentials: () => ({ apiKey, apiSecret }),
    fetcher,
    now: () => fixedTime,
  });
  const result = await client.getBalance(ownerId);
  assert.equal(result.status, "ready");
  if (result.status !== "ready") return;
  assert.equal(result.valuation.status, "partial");
  assert.equal(result.valuation.estimatedTotalEur, 1);
  assert.deepEqual(result.valuation.unpricedAssets, ["UNKNOWN"]);
});

test("unexpected Binance response identifies only the failing endpoint category", async () => {
  const cases = [
    {
      path: "/api/v3/time",
      expected: "invalid_time_response",
    },
    {
      path: "/sapi/v1/account/apiRestrictions",
      expected: "invalid_permissions_response",
    },
    {
      path: "/api/v3/account",
      expected: "invalid_balance_response",
    },
  ] as const;
  for (const { path, expected } of cases) {
    const { fetcher } = fakeBinance(url => {
      if (url.pathname === path) return new Response("<html>private response</html>", { status: 200 });
      if (url.pathname === "/api/v3/time") return jsonResponse({ serverTime: fixedTime });
      if (url.pathname === "/sapi/v1/account/apiRestrictions") return jsonResponse(readOnlyRestrictions);
      return jsonResponse({ balances: [] });
    });
    const client = createBinanceLiveConnection({
      ownerId,
      credentials: () => ({ apiKey, apiSecret }),
      fetcher,
      now: () => fixedTime,
    });
    assert.deepEqual(await client.getBalance(ownerId), { status: expected });
  }
});

test("invalid API key responses are classified without exposing Binance response text", async () => {
  const { fetcher } = fakeBinance(url => {
    if (url.pathname === "/api/v3/time") return jsonResponse({ serverTime: fixedTime });
    return jsonResponse({ code: -2014, msg: "private detail that must not escape" }, 401);
  });
  const client = createBinanceLiveConnection({
    ownerId,
    credentials: () => ({ apiKey, apiSecret }),
    fetcher,
    now: () => fixedTime,
  });
  assert.deepEqual(await client.getBalance(ownerId), { status: "invalid_credentials" });
});

test("restricted access, signature, timestamp and rate-limit errors are safely classified", async () => {
  const cases = [
    { code: -2015, expected: "access_restricted" },
    { code: -1022, expected: "signature_error" },
    { code: -1021, expected: "timestamp_error" },
    { code: -1003, expected: "rate_limited" },
  ] as const;
  for (const { code, expected } of cases) {
    const { fetcher } = fakeBinance(url => {
      if (url.pathname === "/api/v3/time") return jsonResponse({ serverTime: fixedTime });
      return jsonResponse({ code, msg: `${apiKey} ${apiSecret}` }, 401);
    });
    const client = createBinanceLiveConnection({
      ownerId,
      credentials: () => ({ apiKey, apiSecret }),
      fetcher,
      now: () => fixedTime,
    });
    const result = await client.getBalance(ownerId);
    assert.deepEqual(result, { status: expected });
    assert.equal(JSON.stringify(result).includes(apiKey), false);
    assert.equal(JSON.stringify(result).includes(apiSecret), false);
  }
});

test("transport failures do not leak credentials or query signatures", async () => {
  const client = createBinanceLiveConnection({
    ownerId,
    credentials: () => ({ apiKey, apiSecret }),
    fetcher: async () => { throw new Error(`${apiSecret} ${apiKey}`); },
    now: () => fixedTime,
  });
  const result = await client.getBalance(ownerId);
  assert.deepEqual(result, { status: "network_error" });
  assert.equal(JSON.stringify(result).includes(apiSecret), false);
  assert.equal(JSON.stringify(result).includes(apiKey), false);
});
