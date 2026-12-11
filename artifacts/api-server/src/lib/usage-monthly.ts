import { setUsageRecorder, type UsageSnapshot } from "./bot-stats.js";
import { getProviderUsageMonthlyCollection } from "./db-connection.js";
import { logger } from "./logger.js";

// ── Monthly provider-usage totals (MongoDB) ─────────────────────────────────
//
// Session counters (bot-stats.ts) reset on every Railway restart, so the
// owner could not follow monthly Groq/Gemini/ElevenLabs/Suno/image usage. This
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

// ── History length (months shown in !status and /api/stats) ─────────────────
// Fixed at 6 before; the owner may want a shorter glance or a full year+.
// USAGE_HISTORY_MONTHS sets the default, `!status <months>` and
// /api/stats?months=<months> override it per request. Bounds keep the
// Mongo reads and the Discord embed sane; invalid values fall back to the
// configured/default length instead of erroring.
export const DEFAULT_USAGE_HISTORY_MONTHS = 6;
export const MIN_USAGE_HISTORY_MONTHS = 1;
export const MAX_USAGE_HISTORY_MONTHS = 24;

/**
 * Parse a history-length value: finite numbers are floored and clamped to
 * [1, 24]; anything else (absent, blank, non-numeric, NaN/Infinity) yields
 * `fallback` (itself clamped, default 6).
 */
export function parseUsageHistoryMonths(
  raw: string | number | undefined | null,
  fallback: number = DEFAULT_USAGE_HISTORY_MONTHS,
): number {
  const safeFallback = Number.isFinite(fallback)
    ? Math.max(MIN_USAGE_HISTORY_MONTHS, Math.min(MAX_USAGE_HISTORY_MONTHS, Math.floor(fallback)))
    : DEFAULT_USAGE_HISTORY_MONTHS;
  if (raw === undefined || raw === null) return safeFallback;
  if (typeof raw === "string" && raw.trim() === "") return safeFallback;
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value)) return safeFallback;
  return Math.max(MIN_USAGE_HISTORY_MONTHS, Math.min(MAX_USAGE_HISTORY_MONTHS, Math.floor(value)));
}

/** Configured default history length from USAGE_HISTORY_MONTHS (default 6). */
export function usageHistoryMonthsFromEnv(
  env: Record<string, string | undefined> = process.env,
): number {
  return parseUsageHistoryMonths(env["USAGE_HISTORY_MONTHS"]);
}

/** Per-request override (`!status 12`, ?months=12) over the env default. */
export function resolveUsageHistoryMonths(
  override: string | number | undefined | null,
  env: Record<string, string | undefined> = process.env,
): number {
  return parseUsageHistoryMonths(override, usageHistoryMonthsFromEnv(env));
}

const ZERO: UsageSnapshot = {
  groqCalls: 0, geminiCalls: 0, elevenLabsCalls: 0, elevenLabsChars: 0,
  sunoGenerations: 0, imageGenerations: 0, googleTtsCalls: 0,
  googleTtsChars: 0, webSearches: 0, youtubeResolutions: 0, weatherCalls: 0, nominatimCalls: 0, dictionaryCalls: 0, openFoodFactsCalls: 0, wikipediaCalls: 0,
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
  const total = parseUsageHistoryMonths(count, MIN_USAGE_HISTORY_MONTHS);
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

/** True when every provider counter is zero (nothing worth displaying). */
export function isZeroUsage(usage: UsageSnapshot): boolean {
  return usage.groqCalls === 0 && usage.geminiCalls === 0 && usage.elevenLabsCalls === 0
    && usage.elevenLabsChars === 0 && usage.sunoGenerations === 0
    && usage.imageGenerations === 0 && usage.googleTtsCalls === 0
    && usage.googleTtsChars === 0 && usage.webSearches === 0
    && usage.youtubeResolutions === 0 && usage.weatherCalls === 0
    && usage.nominatimCalls === 0 && usage.dictionaryCalls === 0 && usage.openFoodFactsCalls === 0 && usage.wikipediaCalls === 0;
}

/**
 * Compact French provider summary for !status: only non-zero providers are
 * shown (Suno/ElevenLabs at zero are noise), null when everything is zero.
 * /api/stats keeps the full numeric fields; this is display-only.
 */
export function formatUsageProvidersFr(usage: UsageSnapshot): string | null {
  const parts: string[] = [];
  if (usage.groqCalls > 0) parts.push(`Groq **${usage.groqCalls}**`);
  if (usage.geminiCalls > 0) parts.push(`Gemini **${usage.geminiCalls}**`);
  if (usage.elevenLabsCalls > 0 || usage.elevenLabsChars > 0) {
    parts.push(`ElevenLabs **${usage.elevenLabsCalls}** appel${usage.elevenLabsCalls !== 1 ? "s" : ""} / **${usage.elevenLabsChars}** car.`);
  }
  if (usage.sunoGenerations > 0) parts.push(`Suno **${usage.sunoGenerations}**`);
  if (usage.imageGenerations > 0) parts.push(`Images **${usage.imageGenerations}**`);
  if (usage.googleTtsCalls > 0 || usage.googleTtsChars > 0) {
    parts.push(`Google TTS **${usage.googleTtsCalls}** appel${usage.googleTtsCalls !== 1 ? "s" : ""} / **${usage.googleTtsChars}** car.`);
  }
  if (usage.webSearches > 0) parts.push(`Recherche web **${usage.webSearches}**`);
  if (usage.youtubeResolutions > 0) parts.push(`YouTube **${usage.youtubeResolutions}**`);
  if (usage.weatherCalls > 0) parts.push(`Météo **${usage.weatherCalls}**`);
  if (usage.nominatimCalls > 0) parts.push(`Géocodage **${usage.nominatimCalls}**`);
  if (usage.dictionaryCalls > 0) parts.push(`Dictionnaire **${usage.dictionaryCalls}**`);
  if (usage.openFoodFactsCalls > 0) parts.push(`Open Food Facts **${usage.openFoodFactsCalls}**`);
  if (usage.wikipediaCalls > 0) parts.push(`Wikipédia **${usage.wikipediaCalls}**`);
  return parts.length ? parts.join(" • ") : null;
}

/**
 * One French line per non-zero month for the owner-only !status embed.
 * All-zero months are hidden: six lines of zeros told the owner nothing.
 */
export function formatMonthlyUsageHistoryFr(history: MonthlyUsage[]): string {
  return history
    .filter((entry) => !isZeroUsage(entry))
    .map((entry) => `${usageMonthLabelFr(entry.month)} : ${formatUsageProvidersFr(entry)}`)
    .join("\n");
}

/** Discord embed field values are capped at 1024 characters. */
export const EMBED_FIELD_VALUE_LIMIT = 1024;

/**
 * History as embed field values, chunked so no value exceeds Discord's
 * 1024-char field limit (24 months would overflow a single field and the
 * whole !status reply would be rejected). Every month stays visible.
 */
export function formatMonthlyUsageHistoryFieldsFr(
  history: MonthlyUsage[],
  limit: number = EMBED_FIELD_VALUE_LIMIT,
): string[] {
  const fields: string[] = [];
  let current = "";
  for (const line of formatMonthlyUsageHistoryFr(history).split("\n")) {
    if (!line) continue;
    if (current && current.length + 1 + line.length > limit) {
      fields.push(current);
      current = line;
    } else {
      current = current ? `${current}\n${line}` : line;
    }
  }
  if (current) fields.push(current);
  return fields;
}

/** Compact !status value for the Gemini session counter (count only if > 0). */
export function geminiStatusValueFr(configured: boolean, sessionCalls: number): string {
  if (!configured) return "❌ Désactivée";
  return sessionCalls > 0
    ? `✅ Active\n**${sessionCalls}** appel${sessionCalls !== 1 ? "s" : ""} cette session`
    : "✅ Active";
}

export interface UsageStatusField { name: string; value: string; inline: boolean }

/**
 * Compact session line for counters with no dedicated !status field
 * (Google TTS, web search, YouTube, weather, geocoding): Groq/Gemini/ElevenLabs/
 * Suno/Images already show their session counts in their own fields, so
 * repeating them here would bloat the embed. Null when all are zero;
 * this is also the only session visibility when MongoDB (monthly totals)
 * is absent.
 */
export function formatSessionOtherUsageFr(usage: UsageSnapshot): string | null {
  const parts: string[] = [];
  if (usage.googleTtsCalls > 0 || usage.googleTtsChars > 0) {
    parts.push(`Google TTS **${usage.googleTtsCalls}** appel${usage.googleTtsCalls !== 1 ? "s" : ""} / **${usage.googleTtsChars}** car.`);
  }
  if (usage.webSearches > 0) parts.push(`Recherche web **${usage.webSearches}**`);
  if (usage.youtubeResolutions > 0) parts.push(`YouTube **${usage.youtubeResolutions}**`);
  if (usage.weatherCalls > 0) parts.push(`Météo **${usage.weatherCalls}**`);
  if (usage.nominatimCalls > 0) parts.push(`Géocodage **${usage.nominatimCalls}**`);
  if (usage.dictionaryCalls > 0) parts.push(`Dictionnaire **${usage.dictionaryCalls}**`);
  if (usage.openFoodFactsCalls > 0) parts.push(`Open Food Facts **${usage.openFoodFactsCalls}**`);
  if (usage.wikipediaCalls > 0) parts.push(`Wikipédia **${usage.wikipediaCalls}**`);
  return parts.length ? parts.join(" • ") : null;
}

/**
 * Compact usage sections for the !status embed. The old layout always
 * showed three sections (alerts "aucun seuil atteint" twice, current month
 * all zeros, six zero history lines). Now: alerts only when a threshold is
 * actually reached, zero months hidden, and a single short line when
 * nothing was counted. Non-zero information is never dropped, whatever
 * history length was requested.
 */
export function buildUsageStatusFieldsFr(options: {
  monthly: MonthlyUsage | null;
  history: MonthlyUsage[] | null;
  historyMonths: number;
  sessionAlerts: string[];
  monthlyAlerts: string[];
  /** Session snapshot; counters without a dedicated field show if non-zero. */
  session?: UsageSnapshot;
}): UsageStatusField[] {
  const fields: UsageStatusField[] = [];
  const alertLines: string[] = [];
  if (options.sessionAlerts.length) alertLines.push(`⚠️ Session : ${options.sessionAlerts.join(", ")}`);
  if (options.monthlyAlerts.length) alertLines.push(`⚠️ Mois en cours : ${options.monthlyAlerts.join(", ")}`);
  if (alertLines.length) {
    fields.push({
      name: "📊 Alertes usage",
      value: `${alertLines.join("\n")}\n(compteurs seulement, rien n'est bloqué)`,
      inline: false,
    });
  }
  const sessionLine = options.session ? formatSessionOtherUsageFr(options.session) : null;
  if (sessionLine) {
    fields.push({ name: "📊 Autres usages (session)", value: sessionLine, inline: false });
  }
  if (!options.monthly) {
    // One line covers month + history: both need MongoDB.
    fields.push({
      name: "📅 Usage du mois",
      value: "⚠️ Indisponible (MongoDB absent) — compteurs de session seulement",
      inline: false,
    });
    return fields;
  }
  const monthlyLine = formatUsageProvidersFr(options.monthly);
  const shownMonths = (options.history ?? []).filter((entry) => !isZeroUsage(entry)).length;
  const historyFields = options.history?.length
    ? formatMonthlyUsageHistoryFieldsFr(options.history)
    : [];
  if (!monthlyLine && historyFields.length === 0) {
    fields.push({ name: "📅 Usage", value: "Aucun usage compté ce mois-ci.", inline: false });
    return fields;
  }
  fields.push({
    name: "📅 Usage du mois",
    value: monthlyLine
      ? `${monthlyLine}\n(${usageMonthLabelFr(options.monthly.month)}, persisté dans MongoDB)`
      : "Aucun usage compté ce mois-ci.",
    inline: false,
  });
  const span = shownMonths < options.historyMonths
    ? `${shownMonths}/${options.historyMonths} mois`
    : `${options.historyMonths} mois`;
  historyFields.forEach((value, index) => {
    fields.push({
      name: index === 0 ? `📆 Historique usage (${span})` : "📆 Historique usage (suite)",
      value,
      inline: false,
    });
  });
  return fields;
}

function addInto(target: UsageSnapshot, delta: UsageSnapshot): void {
  target.groqCalls += delta.groqCalls;
  target.geminiCalls += delta.geminiCalls;
  target.elevenLabsCalls += delta.elevenLabsCalls;
  target.elevenLabsChars += delta.elevenLabsChars;
  target.sunoGenerations += delta.sunoGenerations;
  target.imageGenerations += delta.imageGenerations;
  target.googleTtsCalls += delta.googleTtsCalls;
  target.googleTtsChars += delta.googleTtsChars;
  target.webSearches += delta.webSearches;
  target.youtubeResolutions += delta.youtubeResolutions;
  target.weatherCalls += delta.weatherCalls;
  target.nominatimCalls += delta.nominatimCalls;
  target.dictionaryCalls += delta.dictionaryCalls;
  target.openFoodFactsCalls += delta.openFoodFactsCalls;
  target.wikipediaCalls += delta.wikipediaCalls;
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
  /**
   * Current month + history from a single batched Mongo read (the history's
   * first entry is the current month). On failure the history degrades to
   * null and the current month falls back to the loaded cache, exactly as
   * calling current()/history() separately did.
   */
  currentAndHistory(months?: number): Promise<[MonthlyUsage | null, MonthlyUsage[] | null]>;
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

  function docToMonthly(month: string, doc: MonthlyUsageDoc | null | undefined): MonthlyUsage {
    return {
      month,
      groqCalls: doc?.groqCalls ?? 0,
      geminiCalls: doc?.geminiCalls ?? 0,
      elevenLabsCalls: doc?.elevenLabsCalls ?? 0,
      elevenLabsChars: doc?.elevenLabsChars ?? 0,
      sunoGenerations: doc?.sunoGenerations ?? 0,
      imageGenerations: doc?.imageGenerations ?? 0,
      googleTtsCalls: doc?.googleTtsCalls ?? 0,
      googleTtsChars: doc?.googleTtsChars ?? 0,
      webSearches: doc?.webSearches ?? 0,
      youtubeResolutions: doc?.youtubeResolutions ?? 0,
      weatherCalls: doc?.weatherCalls ?? 0,
      nominatimCalls: doc?.nominatimCalls ?? 0,
      dictionaryCalls: doc?.dictionaryCalls ?? 0,
      openFoodFactsCalls: doc?.openFoodFactsCalls ?? 0,
      wikipediaCalls: doc?.wikipediaCalls ?? 0,
    };
  }

  /** Persisted totals + this process's not-yet-flushed deltas for the month. */
  function withPending(persisted: MonthlyUsage): MonthlyUsage {
    const total: MonthlyUsage = { ...persisted };
    const bucket = pending.get(persisted.month);
    if (bucket) addInto(total, bucket);
    return total;
  }

  /** Last loaded current-month totals, or null when stale/unavailable. */
  function cachedCurrent(month: string): MonthlyUsage | null {
    if (loaded?.month !== month) loaded = null;
    return loaded ? withPending(loaded) : null;
  }

  async function current(): Promise<MonthlyUsage | null> {
    const month = usageMonthKey(now());
    const collection = options.getCollection();
    if (!collection) return cachedCurrent(month);
    try {
      loaded = docToMonthly(month, await collection.findOne({ _id: month }));
    } catch (error) {
      options.onError?.(error);
    }
    return cachedCurrent(month);
  }

  /**
   * One findOne per month, all started together, settled independently so
   * a failing older month does not lose the current month (and vice versa).
   */
  async function fetchHistory(
    collection: UsageMonthlyCollection,
    months: number,
  ): Promise<Array<PromiseSettledResult<MonthlyUsage>>> {
    const keys = usageMonthKeys(months, now());
    const docs = await Promise.allSettled(keys.map((month) => collection.findOne({ _id: month })));
    return docs.map((result, i) =>
      result.status === "fulfilled"
        ? { status: "fulfilled", value: docToMonthly(keys[i]!, result.value) }
        : result,
    );
  }

  async function history(months = DEFAULT_USAGE_HISTORY_MONTHS): Promise<MonthlyUsage[] | null> {
    const collection = options.getCollection();
    if (!collection) return null;
    const results = await fetchHistory(collection, months);
    const failed = results.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") {
      options.onError?.(failed.reason);
      return null;
    }
    // Include not-yet-flushed deltas (also for a previous month credited
    // just before midnight on the 1st).
    return results.map((result) => withPending((result as PromiseFulfilledResult<MonthlyUsage>).value));
  }

  function pendingSnapshot(): UsageSnapshot {
    const total = { ...ZERO };
    for (const delta of pending.values()) addInto(total, delta);
    return total;
  }

  async function currentAndHistory(
    months = DEFAULT_USAGE_HISTORY_MONTHS,
  ): Promise<[MonthlyUsage | null, MonthlyUsage[] | null]> {
    const collection = options.getCollection();
    // Without Mongo, current() can still serve the loaded cache; history
    // cannot. With Mongo, one batched read covers both: the history's
    // first entry IS the current month, so fetching it twice (the old
    // current()+history() pair) wasted a round-trip on every !status and
    // /api/stats call.
    if (!collection) return [await current().catch(() => null), null];
    const results = await fetchHistory(collection, months);
    const failed = results.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") options.onError?.(failed.reason);
    const first = results[0];
    let currentTotal: MonthlyUsage | null;
    if (first?.status === "fulfilled") {
      loaded = first.value;
      currentTotal = withPending(first.value);
    } else {
      currentTotal = cachedCurrent(usageMonthKey(now()));
    }
    const totals = failed
      ? null
      : results.map((result) => withPending((result as PromiseFulfilledResult<MonthlyUsage>).value));
    return [currentTotal, totals];
  }

  return { record, flush, current, history, currentAndHistory, pendingSnapshot };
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
  // Shutdown flushing is coordinated in bootstrap (graceful-shutdown.ts):
  // stop HTTP/Discord first, then flushMonthlyUsage(), bounded overall.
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

/**
 * Newest-first monthly totals (current month first); null without Mongo.
 * Without an explicit length, USAGE_HISTORY_MONTHS applies (default 6).
 */
/**
 * Current month + history in parallel for /api/stats and !status;
 * [null, null] without Mongo, each side null on its own failure.
 */
export function getMonthlyUsageAndHistory(
  months: number = usageHistoryMonthsFromEnv(),
): Promise<[MonthlyUsage | null, MonthlyUsage[] | null]> {
  return store.currentAndHistory(parseUsageHistoryMonths(months));
}

export function getMonthlyUsageHistory(
  months: number = usageHistoryMonthsFromEnv(),
): Promise<MonthlyUsage[] | null> {
  return store.history(parseUsageHistoryMonths(months));
}
