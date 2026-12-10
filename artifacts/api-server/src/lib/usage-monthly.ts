import { setUsageRecorder, type UsageSnapshot } from "./bot-stats.js";
import { getProviderUsageMonthlyCollection } from "./db-connection.js";
import { logger } from "./logger.js";

// ── Monthly provider-usage totals (MongoDB) ─────────────────────────────────
//
// Session counters (bot-stats.ts) reset on every Railway restart, so the
// owner could not follow monthly Groq/ElevenLabs/Suno/image usage. This
// module persists the same deltas into one document per month
// (`provider_usage_monthly`, _id "YYYY-MM", Europe/Paris month) with $inc
// upserts. Writes are debounced/bounded (one flush per interval at most,
// however many calls happen), failures requeue the delta for the next
// flush, and everything degrades to session-only counters when MongoDB is
// absent. Counters only: nothing is blocked, no user data is stored.

export interface MonthlyUsage extends UsageSnapshot {
  /** "YYYY-MM" (Europe/Paris). */
  month: string;
}

interface MonthlyUsageDoc extends Partial<UsageSnapshot> {
  _id: string;
  updatedAt?: Date;
}

/** Minimal collection surface, so tests can inject a fake. */
export interface UsageMonthlyCollection {
  updateOne(
    filter: { _id: string },
    update: { $inc: UsageSnapshot; $set: { updatedAt: Date } },
    options: { upsert: true },
  ): Promise<unknown>;
  findOne(filter: { _id: string }): Promise<MonthlyUsageDoc | null>;
}

export const USAGE_MONTHLY_FLUSH_MS = 30_000;

const ZERO: UsageSnapshot = {
  groqCalls: 0, elevenLabsCalls: 0, elevenLabsChars: 0,
  sunoGenerations: 0, imageGenerations: 0,
};

/** "YYYY-MM" for the Europe/Paris calendar month containing `date`. */
export function usageMonthKey(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("fr-FR", {
    timeZone: "Europe/Paris", year: "numeric", month: "2-digit",
  }).formatToParts(date);
  const year = parts.find((part) => part.type === "year")?.value ?? "0000";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";
  return `${year}-${month}`;
}

/** The `count` most recent month keys, newest first (current month first). */
export function usageMonthKeys(count: number, date: Date = new Date()): string[] {
  const [year, month] = usageMonthKey(date).split("-").map(Number);
  const total = Math.max(1, Math.min(24, Math.floor(count) || 1));
  return Array.from({ length: total }, (_, i) => {
    const index = year * 12 + (month - 1) - i;
    const y = Math.floor(index / 12);
    const m = (index % 12) + 1;
    return `${y}-${String(m).padStart(2, "0")}`;
  });
}

/** "déc. 2026" for a "YYYY-MM" key (falls back to the raw key). */
export function usageMonthLabelFr(monthKey: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey);
  if (!match) return monthKey;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
  return new Intl.DateTimeFormat("fr-FR", {
    timeZone: "UTC", month: "short", year: "numeric",
  }).format(date);
}

/** One French line per month for the owner-only !status embed. */
export function formatMonthlyUsageHistoryFr(history: MonthlyUsage[]): string {
  return history
    .map((entry) =>
      `${usageMonthLabelFr(entry.month)} : Groq **${entry.groqCalls}** • ` +
      `ElevenLabs **${entry.elevenLabsChars}** car. • Suno **${entry.sunoGenerations}** • ` +
      `Images **${entry.imageGenerations}**`)
    .join("\n");
}

function addInto(target: UsageSnapshot, delta: UsageSnapshot): void {
  target.groqCalls += delta.groqCalls;
  target.elevenLabsCalls += delta.elevenLabsCalls;
  target.elevenLabsChars += delta.elevenLabsChars;
  target.sunoGenerations += delta.sunoGenerations;
  target.imageGenerations += delta.imageGenerations;
}

function isZero(snapshot: UsageSnapshot): boolean {
  return Object.values(snapshot).every((value) => value === 0);
}

export interface UsageMonthlyStore {
  record(delta: UsageSnapshot): void;
  flush(): Promise<void>;
  /** Current month totals (persisted + not-yet-flushed), null if unavailable. */
  current(): Promise<MonthlyUsage | null>;
  /** Newest-first totals for the last `months` months, null if unavailable. */
  history(months?: number): Promise<MonthlyUsage[] | null>;
  pendingSnapshot(): UsageSnapshot;
}

export function createUsageMonthlyStore(options: {
  getCollection: () => UsageMonthlyCollection | null;
  now?: () => Date;
  flushDelayMs?: number;
  onError?: (error: unknown) => void;
}): UsageMonthlyStore {
  const now = options.now ?? (() => new Date());
  const flushDelayMs = options.flushDelayMs ?? USAGE_MONTHLY_FLUSH_MS;
  // Deltas not yet persisted, grouped by month so a flush after midnight
  // on the 1st still credits the month each call happened in.
  const pending = new Map<string, UsageSnapshot>();
  // Last persisted totals read for the current month (null = not loaded /
  // Mongo unavailable, in which case current() reports null, not a guess).
  let loaded: MonthlyUsage | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let flushing: Promise<void> | null = null;

  function scheduleFlush(): void {
    if (timer || flushDelayMs <= 0) return;
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, flushDelayMs);
    timer.unref?.();
  }

  function record(delta: UsageSnapshot): void {
    if (isZero(delta)) return;
    const month = usageMonthKey(now());
    const bucket = pending.get(month) ?? { ...ZERO };
    addInto(bucket, delta);
    pending.set(month, bucket);
    scheduleFlush();
  }

  async function flush(): Promise<void> {
    if (flushing) return flushing;
    flushing = (async () => {
      const collection = options.getCollection();
      if (!collection) return; // keep pending; Mongo may connect later
      for (const [month, delta] of [...pending.entries()]) {
        if (isZero(delta)) { pending.delete(month); continue; }
        // Detach before awaiting so calls during the write land in a
        // fresh bucket and are neither lost nor double-counted.
        pending.delete(month);
        try {
          await collection.updateOne(
            { _id: month },
            { $inc: { ...delta }, $set: { updatedAt: now() } },
            { upsert: true },
          );
          if (loaded?.month === month) addInto(loaded, delta);
        } catch (error) {
          const bucket = pending.get(month) ?? { ...ZERO };
          addInto(bucket, delta);
          pending.set(month, bucket);
          options.onError?.(error);
          scheduleFlush();
        }
      }
    })().finally(() => { flushing = null; });
    return flushing;
  }

  async function current(): Promise<MonthlyUsage | null> {
    const month = usageMonthKey(now());
    const collection = options.getCollection();
    if (collection) {
      try {
        const doc = await collection.findOne({ _id: month });
        loaded = {
          month,
          groqCalls: doc?.groqCalls ?? 0,
          elevenLabsCalls: doc?.elevenLabsCalls ?? 0,
          elevenLabsChars: doc?.elevenLabsChars ?? 0,
          sunoGenerations: doc?.sunoGenerations ?? 0,
          imageGenerations: doc?.imageGenerations ?? 0,
        };
      } catch (error) {
        options.onError?.(error);
        if (loaded?.month !== month) loaded = null;
      }
    } else if (loaded?.month !== month) {
      loaded = null;
    }
    if (!loaded) return null;
    const total: MonthlyUsage = { ...loaded };
    const bucket = pending.get(month);
    if (bucket) addInto(total, bucket);
    return total;
  }

  async function history(months = 6): Promise<MonthlyUsage[] | null> {
    const collection = options.getCollection();
    if (!collection) return null;
    const keys = usageMonthKeys(months, now());
    try {
      const docs = await Promise.all(keys.map((month) => collection.findOne({ _id: month })));
      return keys.map((month, i) => {
        const doc = docs[i];
        const total: MonthlyUsage = {
          month,
          groqCalls: doc?.groqCalls ?? 0,
          elevenLabsCalls: doc?.elevenLabsCalls ?? 0,
          elevenLabsChars: doc?.elevenLabsChars ?? 0,
          sunoGenerations: doc?.sunoGenerations ?? 0,
          imageGenerations: doc?.imageGenerations ?? 0,
        };
        // Include this process's not-yet-flushed deltas (also for a
        // previous month credited just before midnight on the 1st).
        const bucket = pending.get(month);
        if (bucket) addInto(total, bucket);
        return total;
      });
    } catch (error) {
      options.onError?.(error);
      return null;
    }
  }

  function pendingSnapshot(): UsageSnapshot {
    const total = { ...ZERO };
    for (const delta of pending.values()) addInto(total, delta);
    return total;
  }

  return { record, flush, current, history, pendingSnapshot };
}

// ── Process-wide store wired to the real collection ─────────────────────────

const store = createUsageMonthlyStore({
  getCollection: () => {
    const collection = getProviderUsageMonthlyCollection<MonthlyUsageDoc>();
    if (!collection) return null;
    return {
      updateOne: (filter, update, options) =>
        collection.updateOne(filter, { $inc: { ...update.$inc }, $set: update.$set }, options),
      findOne: (filter) => collection.findOne(filter),
    };
  },
  onError: (error) => logger.warn({ err: error }, "Could not persist monthly provider usage; will retry"),
});

let initialized = false;

/** Start persisting usage deltas; safe to call once Mongo may be absent. */
export function initUsageMonthlyPersistence(): void {
  if (initialized) return;
  initialized = true;
  setUsageRecorder((delta) => store.record(delta));
  installUsageMonthlyShutdownFlush();
  // Warm the current-month cache so !status//api/stats are accurate early;
  // a missing MongoDB simply leaves monthly totals unavailable.
  void store.current().catch(() => null);
}

export function getMonthlyUsage(): Promise<MonthlyUsage | null> {
  return store.current();
}

export function flushMonthlyUsage(): Promise<void> {
  return store.flush();
}

/** Newest-first monthly totals (current month first); null without Mongo. */
export function getMonthlyUsageHistory(months = 6): Promise<MonthlyUsage[] | null> {
  return store.history(months);
}

// ── Flush on clean shutdown ─────────────────────────────────────────────────
//
// Pending deltas flush every USAGE_MONTHLY_FLUSH_MS, so a Railway redeploy
// (SIGTERM) could drop up to that window of counters. There was no signal
// handler at all before: the process died immediately. This handler only
// flushes (bounded by a timeout) and then exits 0, preserving termination;
// a second signal exits at once. It never blocks shutdown indefinitely.

export const USAGE_SHUTDOWN_FLUSH_TIMEOUT_MS = 5_000;

export interface ShutdownSignalEmitter {
  on(signal: "SIGTERM" | "SIGINT", listener: (signal: string) => void): unknown;
  removeListener(signal: "SIGTERM" | "SIGINT", listener: (signal: string) => void): unknown;
}

export function createUsageShutdownHandler(options: {
  flush: () => Promise<void>;
  timeoutMs?: number;
  exit?: (code: number) => void;
  onError?: (error: unknown) => void;
}): (signal: string) => Promise<void> {
  const timeoutMs = options.timeoutMs ?? USAGE_SHUTDOWN_FLUSH_TIMEOUT_MS;
  const exit = options.exit ?? ((code: number) => process.exit(code));
  let shuttingDown = false;
  return async (signal: string): Promise<void> => {
    if (shuttingDown) { exit(0); return; } // second signal: stop waiting
    shuttingDown = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        options.flush(),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
          timer.unref?.();
        }),
      ]);
    } catch (error) {
      options.onError?.(error);
    } finally {
      if (timer) clearTimeout(timer);
      logger.info({ signal }, "Monthly provider usage shutdown flush finished");
      exit(0);
    }
  };
}

/** Register SIGTERM/SIGINT flush handlers; returns an uninstaller. */
export function installUsageMonthlyShutdownFlush(
  emitter: ShutdownSignalEmitter = process,
  options: {
    flush?: () => Promise<void>;
    timeoutMs?: number;
    exit?: (code: number) => void;
  } = {},
): () => void {
  const handler = createUsageShutdownHandler({
    flush: options.flush ?? (() => store.flush()),
    timeoutMs: options.timeoutMs,
    exit: options.exit,
    onError: (error) => logger.warn({ err: error }, "Could not flush monthly provider usage on shutdown"),
  });
  const listener = (signal: string): void => { void handler(signal); };
  emitter.on("SIGTERM", listener);
  emitter.on("SIGINT", listener);
  return () => {
    emitter.removeListener("SIGTERM", listener);
    emitter.removeListener("SIGINT", listener);
  };
}
