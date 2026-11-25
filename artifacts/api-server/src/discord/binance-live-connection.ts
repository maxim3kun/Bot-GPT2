import { createHmac } from "node:crypto";
import { DISCORD_OWNER_ID } from "./owner.js";

const BINANCE_API_ORIGIN = "https://api.binance.com";
const REQUEST_TIMEOUT_MS = 8_000;
const RECEIVE_WINDOW_MS = 5_000;

type Fetcher = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
type BinanceCredentials = { apiKey?: string; apiSecret?: string };

export type BinanceLiveConnectionStatus =
  | "ready"
  | "forbidden"
  | "not_configured"
  | "invalid_credentials"
  | "access_restricted"
  | "signature_error"
  | "timestamp_error"
  | "invalid_time_response"
  | "invalid_permissions_response"
  | "invalid_balance_response"
  | "balance_list_missing"
  | "balance_list_invalid"
  | "balance_entry_invalid"
  | "balance_asset_invalid"
  | "balance_value_invalid"
  | "rate_limited"
  | "unsafe_permissions"
  | "network_error"
  | "exchange_error";
type BinanceLiveConnectionFailure = Exclude<BinanceLiveConnectionStatus, "ready">;

export type BinanceAccountBalance = {
  asset: string;
  free: string;
  locked: string;
  estimatedValueEur: number | null;
};
type BinanceRawAccountBalance = Omit<BinanceAccountBalance, "estimatedValueEur">;

export type BinanceBalanceValuation = {
  status: "complete" | "partial" | "unavailable";
  estimatedTotalEur: number | null;
  unpricedAssets: string[];
  pricesObservedAt: string | null;
};

export type BinanceLiveConnectionResult =
  | {
    status: "ready";
    balances: BinanceAccountBalance[];
    valuation: BinanceBalanceValuation;
    retrievedAt: string;
  }
  | { status: Exclude<BinanceLiveConnectionStatus, "ready"> };

type ApiRestrictions = {
  enableReading?: boolean;
  enableWithdrawals?: boolean;
  enableInternalTransfer?: boolean;
  enableMargin?: boolean;
  enableFutures?: boolean;
  enableSpotAndMarginTrading?: boolean;
  enableVanillaOptions?: boolean;
  enablePortfolioMarginTrading?: boolean;
  permitsUniversalTransfer?: boolean;
};

type ParsedBalances =
  | { ok: true; balances: BinanceRawAccountBalance[] }
  | { ok: false; status: Extract<
    BinanceLiveConnectionFailure,
    "invalid_balance_response" | "balance_list_missing" | "balance_list_invalid" |
    "balance_entry_invalid" | "balance_asset_invalid" | "balance_value_invalid"
  > };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exchangeErrorStatus(payload: unknown, httpStatus: number): BinanceLiveConnectionFailure {
  if (!isRecord(payload) || typeof payload.code !== "number") {
    if (httpStatus === 401 || httpStatus === 403) return "access_restricted";
    return "exchange_error";
  }
  if (payload.code === -2014) return "invalid_credentials";
  if (payload.code === -2015) return "access_restricted";
  if (payload.code === -1021) return "timestamp_error";
  if (payload.code === -1022) return "signature_error";
  if (payload.code === -1003 || payload.code === -1015) return "rate_limited";
  return "exchange_error";
}

function restrictionsAreReadOnly(value: unknown): value is ApiRestrictions {
  if (!isRecord(value)) return false;
  return value.enableReading === true &&
    value.enableWithdrawals === false &&
    value.enableInternalTransfer === false &&
    value.enableMargin === false &&
    value.enableFutures === false &&
    value.enableSpotAndMarginTrading === false &&
    value.enableVanillaOptions === false &&
    value.enablePortfolioMarginTrading === false &&
    value.permitsUniversalTransfer === false;
}

function isDecimalString(value: unknown): value is string {
  return typeof value === "string" &&
    value.length <= 80 &&
    /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value);
}

function isPositiveDecimal(value: string): boolean {
  return /[1-9]/.test(value);
}

function parseBalances(value: unknown): ParsedBalances {
  if (!isRecord(value)) return { ok: false, status: "invalid_balance_response" };
  if (!("balances" in value)) return { ok: false, status: "balance_list_missing" };
  if (!Array.isArray(value.balances)) return { ok: false, status: "balance_list_invalid" };
  const balances: BinanceRawAccountBalance[] = [];
  for (const item of value.balances) {
    if (!isRecord(item)) {
      return { ok: false, status: "balance_entry_invalid" };
    }
    if (!isDecimalString(item.free) || !isDecimalString(item.locked)) {
      return { ok: false, status: "balance_value_invalid" };
    }
    const asset = typeof item.asset === "string" ? item.asset.trim().toUpperCase() : "";
    if (!/^[A-Z0-9][A-Z0-9._-]{0,39}$/.test(asset)) {
      if (!isPositiveDecimal(item.free) && !isPositiveDecimal(item.locked)) continue;
      return { ok: false, status: "balance_asset_invalid" };
    }
    if (isPositiveDecimal(item.free) || isPositiveDecimal(item.locked)) {
      balances.push({ asset, free: item.free, locked: item.locked });
    }
  }
  return { ok: true, balances: balances.sort((a, b) => a.asset.localeCompare(b.asset)) };
}

export function createBinanceLiveConnection(options: {
  ownerId?: string;
  credentials?: () => BinanceCredentials;
  fetcher?: Fetcher;
  now?: () => number;
} = {}) {
  const ownerId = options.ownerId ?? DISCORD_OWNER_ID;
  const credentials = options.credentials ?? (() => ({
    apiKey: process.env["BINANCE_SPOT_API_KEY"]?.trim(),
    apiSecret: process.env["BINANCE_SPOT_API_SECRET"]?.trim(),
  }));
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? Date.now;
  let priceCache: { expiresAt: number; prices: Map<string, number> | null } | null = null;
  let priceRequest: Promise<Map<string, number> | null> | null = null;

  async function requestJson(
    url: string,
    stage: "time" | "permissions" | "balance",
    init?: RequestInit,
  ): Promise<
    | { ok: true; value: unknown }
    | { ok: false; status: BinanceLiveConnectionFailure }
  > {
    let response: Response;
    try {
      response = await fetcher(url, {
        ...init,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: {
          accept: "application/json",
          ...init?.headers,
        },
      });
    } catch {
      return { ok: false, status: "network_error" };
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      return {
        ok: false,
        status: response.status === 401 || response.status === 403
          ? "access_restricted"
          : stage === "time"
            ? "invalid_time_response"
            : stage === "permissions"
              ? "invalid_permissions_response"
              : "invalid_balance_response",
      };
    }
    if (!response.ok) return { ok: false, status: exchangeErrorStatus(payload, response.status) };
    if (isRecord(payload) && typeof payload.code === "number" && typeof payload.msg === "string") {
      return { ok: false, status: exchangeErrorStatus(payload, response.status) };
    }
    return { ok: true, value: payload };
  }

  function signedUrl(path: string, secret: string, serverOffset: number): string {
    const params = new URLSearchParams({
      recvWindow: String(RECEIVE_WINDOW_MS),
      timestamp: String(now() + serverOffset),
    });
    const query = params.toString();
    const signature = createHmac("sha256", secret).update(query).digest("hex");
    return `${BINANCE_API_ORIGIN}${path}?${query}&signature=${signature}`;
  }

  async function getSpotPrices(): Promise<Map<string, number> | null> {
    if (priceCache && priceCache.expiresAt > now()) return priceCache.prices;
    if (priceRequest) return priceRequest;

    const request = (async () => {
      try {
        const response = await fetcher(`${BINANCE_API_ORIGIN}/api/v3/ticker/price`, {
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          headers: { accept: "application/json" },
        });
        if (!response.ok) return null;
        const payload: unknown = await response.json();
        if (!Array.isArray(payload)) return null;
        const prices = new Map<string, number>();
        for (const item of payload) {
          if (!isRecord(item) ||
            typeof item.symbol !== "string" ||
            !/^[A-Z0-9]{2,40}$/.test(item.symbol) ||
            !isDecimalString(item.price)) continue;
          const price = Number(item.price);
          if (Number.isFinite(price) && price > 0) prices.set(item.symbol, price);
        }
        return prices.size ? prices : null;
      } catch {
        return null;
      }
    })();
    priceRequest = request;
    try {
      const prices = await request;
      priceCache = { expiresAt: now() + 15_000, prices };
      return prices;
    } finally {
      priceRequest = null;
    }
  }

  function estimateBalances(
    balances: ParsedBalances & { ok: true },
    prices: Map<string, number> | null,
  ): { balances: BinanceAccountBalance[]; valuation: BinanceBalanceValuation } {
    const eurUsdtRate = prices?.get("EURUSDT");
    const valuedBalances = balances.balances.map((balance) => {
      const quantity = Number(balance.free) + Number(balance.locked);
      let estimatedValueEur: number | null = null;
      if (balance.asset === "EUR") {
        estimatedValueEur = Number.isFinite(quantity) ? quantity : null;
      } else if (prices) {
        const directPrice = prices.get(`${balance.asset}EUR`);
        const usdtPrice = prices.get(`${balance.asset}USDT`);
        const priceEur = directPrice ?? (
          usdtPrice !== undefined && eurUsdtRate !== undefined
            ? usdtPrice / eurUsdtRate
            : undefined
        );
        if (priceEur !== undefined && Number.isFinite(quantity)) {
          const estimate = quantity * priceEur;
          if (Number.isFinite(estimate)) estimatedValueEur = estimate;
        }
      }
      return { ...balance, estimatedValueEur };
    });

    const unpricedAssets = valuedBalances
      .filter((balance) => balance.estimatedValueEur === null)
      .map((balance) => balance.asset);
    const pricedValues = valuedBalances.flatMap((balance) =>
      balance.estimatedValueEur === null ? [] : [balance.estimatedValueEur],
    );
    const status = unpricedAssets.length === 0
      ? "complete"
      : pricedValues.length > 0
        ? "partial"
        : "unavailable";

    return {
      balances: valuedBalances,
      valuation: {
        status,
        estimatedTotalEur: pricedValues.length
          ? pricedValues.reduce((total, value) => total + value, 0)
          : null,
        unpricedAssets,
        pricesObservedAt: prices ? new Date(now()).toISOString() : null,
      },
    };
  }

  async function getBalance(userId: string): Promise<BinanceLiveConnectionResult> {
    if (userId !== ownerId) return { status: "forbidden" };
    const { apiKey, apiSecret } = credentials();
    if (!apiKey || !apiSecret) return { status: "not_configured" };

    const serverTime = await requestJson(`${BINANCE_API_ORIGIN}/api/v3/time`, "time");
    if (!serverTime.ok || !isRecord(serverTime.value) ||
      !Number.isSafeInteger(serverTime.value.serverTime)) {
      return { status: serverTime.ok ? "invalid_time_response" : serverTime.status };
    }
    const serverOffset = Number(serverTime.value.serverTime) - now();

    const restrictions = await requestJson(
      signedUrl("/sapi/v1/account/apiRestrictions", apiSecret, serverOffset),
      "permissions",
      { method: "GET", headers: { "X-MBX-APIKEY": apiKey } },
    );
    if (!restrictions.ok) return { status: restrictions.status };
    if (!restrictionsAreReadOnly(restrictions.value)) return { status: "unsafe_permissions" };

    const account = await requestJson(
      signedUrl("/api/v3/account", apiSecret, serverOffset),
      "balance",
      { method: "GET", headers: { "X-MBX-APIKEY": apiKey } },
    );
    if (!account.ok) return { status: account.status };
    const parsedBalances = parseBalances(account.value);
    if (!parsedBalances.ok) return { status: parsedBalances.status };
    const needsCryptoPrices = parsedBalances.balances.some((balance) => balance.asset !== "EUR");
    const { balances, valuation } = estimateBalances(
      parsedBalances,
      needsCryptoPrices ? await getSpotPrices() : null,
    );

    return { status: "ready", balances, valuation, retrievedAt: new Date(now()).toISOString() };
  }

  return { getBalance };
}

export const binanceLiveConnection = createBinanceLiveConnection();
