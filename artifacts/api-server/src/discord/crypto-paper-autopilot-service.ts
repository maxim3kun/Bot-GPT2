import {
  decrypt, encrypt, getCryptoPaperAutopilotsCollection, hashUserId, isDbReady,
} from "../lib/db.js";
import { logger } from "../lib/logger.js";
import {
  createBinanceLiquidEurPaperMarketProvider, CRYPTO_PAPER_MARKET_FILTERS, CRYPTO_STRATEGY,
} from "./crypto-strategy.js";
import { symbolForAsset } from "./crypto-paper-autopilot-assets.js";
import { advanceCryptoPaperAutopilot } from "./crypto-paper-autopilot-engine.js";
import { validateMarket } from "./crypto-paper-autopilot-market.js";
import {
  CRYPTO_PAPER_AUTOPILOT_DURATION_MS, HOUR_MS, type CryptoPaperAutopilotAccount,
  type CryptoPaperAutopilotDocument, type CryptoPaperAutopilotRead,
  type CryptoPaperAutopilotStart, type CryptoPaperAutopilotStop, type CryptoPaperMarket,
  type Dependencies,
} from "./crypto-paper-autopilot-types.js";
import { isAccount } from "./crypto-paper-autopilot-validation.js";
import { DISCORD_OWNER_ID } from "./owner.js";

function decodeDocument(document: CryptoPaperAutopilotDocument, decryptData: (value: string) => string) {
  const decoded: unknown = JSON.parse(decryptData(document.encryptedData));
  if (!isAccount(decoded) || decoded.status !== document.status ||
    !Number.isSafeInteger(document.revision) || document.revision < 0) {
    throw new Error("Invalid encrypted crypto paper autopilot account");
  }
  return { account: decoded, revision: document.revision };
}

function newAccount(ownerDiscordId: string, now: Date, lastProcessedCandleOpenTime: number): CryptoPaperAutopilotAccount {
  return {
    version: 1,
    ownerDiscordId,
    status: "running",
    budgetEur: 10,
    cashEur: 10,
    asset: null,
    quantity: 0,
    startedAt: now.toISOString(),
    endsAt: new Date(now.getTime() + CRYPTO_PAPER_AUTOPILOT_DURATION_MS).toISOString(),
    lastProcessedCandleOpenTime,
    lastUpdatedAt: now.toISOString(),
    lastMarkPriceEur: null,
    currentValueEur: 10,
    peakValueEur: 10,
    maxDrawdownPercent: 0,
    feeRate: CRYPTO_STRATEGY.defaultFeePercentPerSide / 100,
    slippageRate: CRYPTO_STRATEGY.defaultSlippagePercentPerSide / 100,
    feesEur: 0,
    slippageEur: 0,
    tradeCount: 0,
    trades: [],
  };
}

const defaultMarket = createBinanceLiquidEurPaperMarketProvider(fetch, Date.now, CRYPTO_PAPER_MARKET_FILTERS.marketCacheMs);
const defaultDependencies: Dependencies = {
  ownerId: () => DISCORD_OWNER_ID,
  ready: isDbReady,
  collection: getCryptoPaperAutopilotsCollection,
  hash: hashUserId,
  encrypt,
  decrypt,
  market: defaultMarket,
  now: () => new Date(),
};

export function createCryptoPaperAutopilot(dependencies: Dependencies = defaultDependencies) {
  const keyFor = (userId: string) => dependencies.hash(`crypto-paper-autopilot:${userId}`);

  async function readDocument(userId: string) {
    if (!dependencies.ready()) return { status: "unavailable" as const };
    const collection = dependencies.collection();
    if (!collection) return { status: "unavailable" as const };
    try {
      const document = await collection.findOne({ _id: keyFor(userId) });
      if (!document) return { status: "empty" as const };
      const decoded = decodeDocument(document, dependencies.decrypt);
      if (decoded.account.ownerDiscordId !== userId) throw new Error("Paper account owner mismatch");
      return { status: "ok" as const, account: decoded.account, revision: decoded.revision, document };
    } catch (error) {
      logger.warn({ err: error }, "Could not read encrypted crypto paper autopilot");
      return { status: "error" as const };
    }
  }

  async function commit(
    userId: string,
    expectedRevision: number | null,
    account: CryptoPaperAutopilotAccount,
  ): Promise<boolean> {
    if (!dependencies.ready()) return false;
    const collection = dependencies.collection();
    if (!collection) return false;
    const updatedAt = dependencies.now();
    try {
      if (expectedRevision === null) {
        const result = await collection.updateOne(
          { _id: keyFor(userId) },
          { $setOnInsert: {
            encryptedData: dependencies.encrypt(JSON.stringify(account)),
            revision: 0,
            status: account.status,
            updatedAt,
          } },
          { upsert: true },
        );
        return result.upsertedCount === 1;
      }
      const result = await collection.updateOne(
        { _id: keyFor(userId), revision: expectedRevision },
        { $set: {
          encryptedData: dependencies.encrypt(JSON.stringify(account)),
          revision: expectedRevision + 1,
          status: account.status,
          updatedAt,
        } },
      );
      return result.matchedCount === 1;
    } catch (error) {
      logger.warn({ err: error }, "Could not save encrypted crypto paper autopilot");
      return false;
    }
  }

  async function get(userId: string): Promise<CryptoPaperAutopilotRead> {
    if (userId !== dependencies.ownerId()) return { status: "forbidden" };
    const result = await readDocument(userId);
    return result.status === "ok"
      ? { status: "ok", account: result.account }
      : { status: result.status };
  }

  async function start(userId: string): Promise<CryptoPaperAutopilotStart> {
    if (userId !== dependencies.ownerId()) return { status: "forbidden" };
    if (!dependencies.ready() || !dependencies.collection()) return { status: "unavailable" };
    const existing = await readDocument(userId);
    if (existing.status === "unavailable" || existing.status === "error") return { status: existing.status };
    if (existing.status === "ok" && existing.account.status === "running") {
      return { status: "exists", account: existing.account };
    }

    let market: CryptoPaperMarket;
    try {
      market = await dependencies.market();
      validateMarket(market);
      const now = dependencies.now();
      // Ignore the current, partly elapsed candle; the first simulated fill must be in the future.
      const currentHourOpen = Math.floor(now.getTime() / HOUR_MS) * HOUR_MS;
      const account = newAccount(userId, now, currentHourOpen);
      const inserted = await commit(userId, existing.status === "ok" ? existing.revision : null, account);
      if (inserted) return { status: "created", account };
      const current = await readDocument(userId);
      return current.status === "ok"
        ? { status: "exists", account: current.account }
        : { status: current.status === "unavailable" ? "unavailable" : "error" };
    } catch {
      return { status: "market_unavailable" };
    }
  }

  async function refresh(userId: string): Promise<CryptoPaperAutopilotRead> {
    if (userId !== dependencies.ownerId()) return { status: "forbidden" };
    const existing = await readDocument(userId);
    if (existing.status !== "ok" || existing.account.status !== "running") {
      return existing.status === "ok" ? { status: "ok", account: existing.account } : { status: existing.status };
    }
    try {
      const market = await dependencies.market(
        existing.account.asset ? [symbolForAsset(existing.account.asset)] : [],
      );
      const advanced = advanceCryptoPaperAutopilot(existing.account, market, dependencies.now().getTime());
      if (!advanced.changed) return { status: "ok", account: existing.account };
      const saved = await commit(userId, existing.revision, advanced.account);
      if (saved) return { status: "ok", account: advanced.account };
      const current = await get(userId);
      return current;
    } catch (error) {
      logger.warn({ err: error }, "Crypto paper autopilot refresh failed");
      return { status: "ok", account: existing.account };
    }
  }

  async function stop(userId: string): Promise<CryptoPaperAutopilotStop> {
    if (userId !== dependencies.ownerId()) return { status: "forbidden" };
    const existing = await readDocument(userId);
    if (existing.status !== "ok") return { status: existing.status };
    if (existing.account.status !== "running") return { status: "already_stopped", account: existing.account };

    let account: CryptoPaperAutopilotAccount;
    try {
      const market = await dependencies.market(
        existing.account.asset ? [symbolForAsset(existing.account.asset)] : [],
      );
      const result = advanceCryptoPaperAutopilot(existing.account, market, dependencies.now().getTime(), true);
      account = result.account;
    } catch {
      account = structuredClone(existing.account);
      account.status = "stopped";
      account.stoppedAt = dependencies.now().toISOString();
      account.stopReason = "Arrêt demandé; cours vérifié indisponible, position fictive conservée.";
      account.lastUpdatedAt = dependencies.now().toISOString();
    }
    const saved = await commit(userId, existing.revision, account);
    if (!saved) return { status: "error" };
    return { status: "stopped", account };
  }

  async function processScheduledAccounts(): Promise<void> {
    if (!dependencies.ready()) return;
    const collection = dependencies.collection();
    if (!collection) return;
    let documents: CryptoPaperAutopilotDocument[];
    try {
      documents = await collection.find({ status: "running" }).toArray();
    } catch (error) {
      logger.warn({ err: error }, "Could not list crypto paper autopilots");
      return;
    }
    if (!documents.length) return;

    const requiredSymbols = [...new Set(documents.flatMap(document => {
      try {
        const decoded = decodeDocument(document, dependencies.decrypt);
        return decoded.account.asset ? [symbolForAsset(decoded.account.asset)] : [];
      } catch {
        return [];
      }
    }))];
    let market: CryptoPaperMarket;
    try {
      market = await dependencies.market(requiredSymbols);
      validateMarket(market);
    } catch (error) {
      logger.warn({ err: error }, "Crypto paper autopilot market data unavailable");
      return;
    }

    for (const document of documents) {
      try {
        const decoded = decodeDocument(document, dependencies.decrypt);
        if (decoded.account.status !== "running") continue;
        const advanced = advanceCryptoPaperAutopilot(decoded.account, market, dependencies.now().getTime());
        if (!advanced.changed) continue;
        const saved = await commit(decoded.account.ownerDiscordId, decoded.revision, advanced.account);
        if (!saved) logger.debug({ account: document._id }, "Concurrent crypto paper autopilot update skipped");
      } catch (error) {
        logger.warn({ err: error, account: document._id }, "Crypto paper autopilot account was not advanced");
      }
    }
  }

  return { get, start, refresh, stop, processScheduledAccounts };
}

export const cryptoPaperAutopilot = createCryptoPaperAutopilot();
