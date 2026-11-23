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
  | "unsafe_permissions"
  | "trading_disabled"
  | "network_error"
  | "exchange_error";

export type BinanceLiveConnectionResult = {
  status: BinanceLiveConnectionStatus;
  verifiedAt?: string;
};

type ApiRestrictions = {
  enableWithdrawals?: boolean;
  enableInternalTransfer?: boolean;
  enableMargin?: boolean;
  enableFutures?: boolean;
  enableSpotAndMarginTrading?: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exchangeErrorStatus(payload: unknown): BinanceLiveConnectionStatus {
  if (!isRecord(payload) || typeof payload.code !== "number") return "exchange_error";
  if (payload.code === -2014 || payload.code === -2015) return "invalid_credentials";
  return "exchange_error";
}

function restrictionsAreSafe(value: unknown): value is ApiRestrictions {
  if (!isRecord(value)) return false;
  return value.enableWithdrawals === false &&
    value.enableInternalTransfer === false &&
    value.enableMargin === false &&
    value.enableFutures === false &&
    value.enableSpotAndMarginTrading === true;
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

  async function requestJson(url: string, init?: RequestInit): Promise<
    | { ok: true; value: unknown }
    | { ok: false; status: BinanceLiveConnectionStatus }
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
      return { ok: false, status: "exchange_error" };
    }
    if (!response.ok) return { ok: false, status: exchangeErrorStatus(payload) };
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

  async function verify(userId: string): Promise<BinanceLiveConnectionResult> {
    if (userId !== ownerId) return { status: "forbidden" };
    const { apiKey, apiSecret } = credentials();
    if (!apiKey || !apiSecret) return { status: "not_configured" };

    const serverTime = await requestJson(`${BINANCE_API_ORIGIN}/api/v3/time`);
    if (!serverTime.ok || !isRecord(serverTime.value) ||
      !Number.isSafeInteger(serverTime.value.serverTime)) {
      return { status: serverTime.ok ? "exchange_error" : serverTime.status };
    }
    const serverOffset = Number(serverTime.value.serverTime) - now();

    const restrictions = await requestJson(
      signedUrl("/sapi/v1/account/apiRestrictions", apiSecret, serverOffset),
      { method: "GET", headers: { "X-MBX-APIKEY": apiKey } },
    );
    if (!restrictions.ok) return { status: restrictions.status };
    if (!restrictionsAreSafe(restrictions.value)) return { status: "unsafe_permissions" };

    const account = await requestJson(
      signedUrl("/api/v3/account", apiSecret, serverOffset),
      { method: "GET", headers: { "X-MBX-APIKEY": apiKey } },
    );
    if (!account.ok) return { status: account.status };
    if (!isRecord(account.value) || typeof account.value.canTrade !== "boolean") {
      return { status: "exchange_error" };
    }
    if (!account.value.canTrade) return { status: "trading_disabled" };

    return { status: "ready", verifiedAt: new Date(now()).toISOString() };
  }

  return { verify };
}

export const binanceLiveConnection = createBinanceLiveConnection();
