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

const safeRestrictions = {
  enableWithdrawals: false,
  enableInternalTransfer: false,
  enableMargin: false,
  enableFutures: false,
  enableSpotAndMarginTrading: true,
};

function fakeBinance(fetcherOverride?: (url: URL, init?: RequestInit) => Response) {
  const requests: Array<{ url: URL; init?: RequestInit }> = [];
  const fetcher = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    requests.push({ url, init });
    if (fetcherOverride) return fetcherOverride(url, init);
    if (url.pathname === "/api/v3/time") return jsonResponse({ serverTime: fixedTime });
    if (url.pathname === "/sapi/v1/account/apiRestrictions") return jsonResponse(safeRestrictions);
    if (url.pathname === "/api/v3/account") return jsonResponse({ canTrade: true });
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
  assert.deepEqual(await client.verify(ownerId), { status: "not_configured" });
  assert.equal(requests.length, 0);
});

test("only the configured Discord owner can verify the Binance key", async () => {
  const { requests, fetcher } = fakeBinance();
  const client = createBinanceLiveConnection({
    ownerId,
    credentials: () => ({ apiKey, apiSecret }),
    fetcher,
    now: () => fixedTime,
  });
  assert.deepEqual(await client.verify("another-discord-user"), { status: "forbidden" });
  assert.equal(requests.length, 0);
});

test("verification signs private read-only calls and never sends an order", async () => {
  const { requests, fetcher } = fakeBinance();
  const client = createBinanceLiveConnection({
    ownerId,
    credentials: () => ({ apiKey, apiSecret }),
    fetcher,
    now: () => fixedTime,
  });

  assert.deepEqual(await client.verify(ownerId), {
    status: "ready",
    verifiedAt: new Date(fixedTime).toISOString(),
  });
  assert.equal(requests.length, 3);
  assert.deepEqual(requests.map(({ url }) => url.pathname), [
    "/api/v3/time",
    "/sapi/v1/account/apiRestrictions",
    "/api/v3/account",
  ]);
  for (const { url, init } of requests.slice(1)) {
    assert.equal(init?.method, "GET");
    assert.equal(init?.headers && (init.headers as Record<string, string>)["X-MBX-APIKEY"], apiKey);
    const signature = url.searchParams.get("signature");
    assert.ok(signature);
    const params = new URLSearchParams(url.search);
    params.delete("signature");
    assert.equal(signature, createHmac("sha256", apiSecret).update(params.toString()).digest("hex"));
    assert.equal(url.href.includes(apiSecret), false);
  }
  assert.ok(requests.every(({ url }) => !url.pathname.endsWith("/order")));
});

test("withdrawal, transfer, margin, futures, or missing permission blocks readiness", async () => {
  for (const patch of [
    { enableWithdrawals: true },
    { enableInternalTransfer: true },
    { enableMargin: true },
    { enableFutures: true },
    { enableSpotAndMarginTrading: false },
    { enableWithdrawals: undefined },
  ]) {
    const { fetcher } = fakeBinance(url => {
      if (url.pathname === "/api/v3/time") return jsonResponse({ serverTime: fixedTime });
      if (url.pathname === "/sapi/v1/account/apiRestrictions") {
        return jsonResponse({ ...safeRestrictions, ...patch });
      }
      return jsonResponse({ canTrade: true });
    });
    const client = createBinanceLiveConnection({
      ownerId,
      credentials: () => ({ apiKey, apiSecret }),
      fetcher,
      now: () => fixedTime,
    });
    assert.deepEqual(await client.verify(ownerId), { status: "unsafe_permissions" });
  }
});

test("Binance must confirm trading is enabled", async () => {
  const { fetcher } = fakeBinance(url => {
    if (url.pathname === "/api/v3/time") return jsonResponse({ serverTime: fixedTime });
    if (url.pathname === "/sapi/v1/account/apiRestrictions") return jsonResponse(safeRestrictions);
    return jsonResponse({ canTrade: false });
  });
  const client = createBinanceLiveConnection({
    ownerId,
    credentials: () => ({ apiKey, apiSecret }),
    fetcher,
    now: () => fixedTime,
  });
  assert.deepEqual(await client.verify(ownerId), { status: "trading_disabled" });
});

test("invalid keys return a generic status without exposing Binance response text", async () => {
  const { fetcher } = fakeBinance(url => {
    if (url.pathname === "/api/v3/time") return jsonResponse({ serverTime: fixedTime });
    return jsonResponse({ code: -2015, msg: "private detail that must not escape" }, 401);
  });
  const client = createBinanceLiveConnection({
    ownerId,
    credentials: () => ({ apiKey, apiSecret }),
    fetcher,
    now: () => fixedTime,
  });
  assert.deepEqual(await client.verify(ownerId), { status: "invalid_credentials" });
});

test("transport failures do not leak credentials or query signatures", async () => {
  const client = createBinanceLiveConnection({
    ownerId,
    credentials: () => ({ apiKey, apiSecret }),
    fetcher: async () => { throw new Error(`${apiSecret} ${apiKey}`); },
    now: () => fixedTime,
  });
  const result = await client.verify(ownerId);
  assert.deepEqual(result, { status: "network_error" });
  assert.equal(JSON.stringify(result).includes(apiSecret), false);
  assert.equal(JSON.stringify(result).includes(apiKey), false);
});
