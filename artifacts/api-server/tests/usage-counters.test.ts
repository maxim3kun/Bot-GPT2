import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_USAGE_THRESHOLDS,
  exceededUsageThresholds,
  getGroqCallCount,
  getUsageSnapshot,
  incrementGroqCalls,
  recordUsage,
  resetUsageCounters,
  usageThresholdsFromEnv,
} from "../src/lib/bot-stats.js";

test.beforeEach(() => resetUsageCounters());

test("usage counters track each provider, ElevenLabs in characters", () => {
  incrementGroqCalls();
  incrementGroqCalls();
  recordUsage("gemini");
  recordUsage("gemini");
  recordUsage("elevenlabs", 120);
  recordUsage("elevenlabs", 30);
  recordUsage("suno");
  recordUsage("images");
  recordUsage("images");
  recordUsage("google-tts", 80);
  recordUsage("web-search");
  recordUsage("web-search");
  recordUsage("web-search");
  recordUsage("youtube");
  recordUsage("youtube");
  recordUsage("weather");
  recordUsage("nominatim");
  recordUsage("nominatim");
  assert.deepEqual(getUsageSnapshot(), {
    groqCalls: 2,
    geminiCalls: 2,
    elevenLabsCalls: 2,
    elevenLabsChars: 150,
    sunoGenerations: 1,
    imageGenerations: 2,
    googleTtsCalls: 1,
    googleTtsChars: 80,
    webSearches: 3,
    youtubeResolutions: 2,
    weatherCalls: 1,
    nominatimCalls: 2, dictionaryCalls: 0, openFoodFactsCalls: 0, wikipediaCalls: 0,
  });
  assert.equal(getGroqCallCount(), 2);
});

test("invalid units never corrupt the counters", () => {
  recordUsage("suno", Number.NaN);
  recordUsage("images", -5);
  recordUsage("elevenlabs", 0);
  const snapshot = getUsageSnapshot();
  assert.equal(snapshot.sunoGenerations, 1);
  assert.equal(snapshot.imageGenerations, 1);
  assert.equal(snapshot.elevenLabsChars, 1);
});

test("thresholds default prudently, parse env overrides, 0 disables", () => {
  assert.deepEqual(usageThresholdsFromEnv({}), DEFAULT_USAGE_THRESHOLDS);
  const custom = usageThresholdsFromEnv({
    USAGE_ALERT_GROQ_CALLS: "10",
    USAGE_ALERT_GEMINI_CALLS: "0",
    USAGE_ALERT_SUNO_GENERATIONS: "0",
    USAGE_ALERT_IMAGE_GENERATIONS: "not-a-number",
    USAGE_ALERT_YOUTUBE_RESOLUTIONS: "42",
  });
  assert.equal(custom.groqCalls, 10);
  assert.equal(custom.geminiCalls, 0);
  assert.equal(custom.sunoGenerations, 0);
  assert.equal(custom.imageGenerations, DEFAULT_USAGE_THRESHOLDS.imageGenerations);
  assert.equal(custom.youtubeResolutions, 42);
});

test("exceeded thresholds are reported by label, disabled ones ignored", () => {
  const snapshot = {
    groqCalls: 10,
    geminiCalls: 5,
    elevenLabsCalls: 3,
    elevenLabsChars: 999,
    sunoGenerations: 500,
    imageGenerations: 1,
    googleTtsCalls: 2,
    googleTtsChars: 60_000,
    webSearches: 3,
    youtubeResolutions: 2_500,
    weatherCalls: 600,
    nominatimCalls: 700, dictionaryCalls: 0, openFoodFactsCalls: 0, wikipediaCalls: 0,
  };
  const thresholds = {
    groqCalls: 10,
    geminiCalls: 5,
    elevenLabsChars: 1_000,
    sunoGenerations: 0,
    imageGenerations: 200,
    googleTtsChars: 50_000,
    webSearches: 500,
    youtubeResolutions: 2_000,
    weatherCalls: 500,
    nominatimCalls: 500, dictionaryCalls: 0, openFoodFactsCalls: 0, wikipediaCalls: 0,
  };
  assert.deepEqual(exceededUsageThresholds(snapshot, thresholds), ["Groq", "Gemini", "Google TTS", "YouTube", "Météo", "Géocodage"]);
});

// ── Monthly Mongo persistence (fake collection, no network) ─────────────────

import { setUsageRecorder } from "../src/lib/bot-stats.js";
import {
  createUsageMonthlyStore,
  usageMonthKey,
  type UsageMonthlyCollection,
} from "../src/lib/usage-monthly.js";

function fakeCollection(seed: Record<string, Record<string, number>> = {}) {
  const docs = new Map(Object.entries(seed).map(([k, v]) => [k, { _id: k, ...v }]));
  const writes: Array<{ _id: string; inc: Record<string, number> }> = [];
  let failNext = false;
  const collection: UsageMonthlyCollection = {
    async updateOne(filter, update) {
      if (failNext) { failNext = false; throw new Error("mongo down"); }
      writes.push({ _id: filter._id, inc: { ...update.$inc } });
      const doc = docs.get(filter._id) ?? { _id: filter._id };
      for (const [key, value] of Object.entries(update.$inc)) {
        (doc as Record<string, number>)[key] = ((doc as Record<string, number>)[key] ?? 0) + value;
      }
      docs.set(filter._id, doc);
      return {};
    },
    async findOne(filter) {
      return docs.get(filter._id) ?? null;
    },
  };
  return { collection, docs, writes, failOnce: () => { failNext = true; } };
}

const DELTA = { groqCalls: 2, geminiCalls: 1, elevenLabsCalls: 1, elevenLabsChars: 40, sunoGenerations: 1, imageGenerations: 3, googleTtsCalls: 2, googleTtsChars: 90, webSearches: 4, youtubeResolutions: 6, weatherCalls: 3, nominatimCalls: 5, dictionaryCalls: 0, openFoodFactsCalls: 0, wikipediaCalls: 0 };

test("month key follows the Europe/Paris calendar", () => {
  // 2026-12-31 23:30 UTC is already 2027-01-01 in Paris.
  assert.equal(usageMonthKey(new Date("2026-12-31T23:30:00Z")), "2027-01");
  assert.equal(usageMonthKey(new Date("2026-12-10T12:00:00Z")), "2026-12");
});

test("monthly store debounces into one $inc upsert per month", async () => {
  const fake = fakeCollection({ "2026-12": { groqCalls: 10 } });
  const store = createUsageMonthlyStore({
    getCollection: () => fake.collection,
    now: () => new Date("2026-12-10T12:00:00Z"),
    flushDelayMs: 0,
  });
  store.record(DELTA);
  store.record(DELTA);
  assert.equal(fake.writes.length, 0);
  await store.flush();
  assert.equal(fake.writes.length, 1);
  assert.deepEqual(fake.writes[0], {
    _id: "2026-12",
    inc: { groqCalls: 4, geminiCalls: 2, elevenLabsCalls: 2, elevenLabsChars: 80, sunoGenerations: 2, imageGenerations: 6, googleTtsCalls: 4, googleTtsChars: 180, webSearches: 8, youtubeResolutions: 12, weatherCalls: 6, nominatimCalls: 10, dictionaryCalls: 0, openFoodFactsCalls: 0, wikipediaCalls: 0 },
  });
  const current = await store.current();
  assert.equal(current?.month, "2026-12");
  assert.equal(current?.groqCalls, 14);
  assert.equal(current?.elevenLabsChars, 80);
  assert.equal(current?.geminiCalls, 2);
});

test("current() includes not-yet-flushed deltas exactly once", async () => {
  const fake = fakeCollection({ "2026-12": { sunoGenerations: 5 } });
  const store = createUsageMonthlyStore({
    getCollection: () => fake.collection,
    now: () => new Date("2026-12-10T12:00:00Z"),
    flushDelayMs: 0,
  });
  store.record(DELTA);
  assert.equal((await store.current())?.sunoGenerations, 6);
  await store.flush();
  assert.equal((await store.current())?.sunoGenerations, 6);
});

test("without Mongo, monthly totals are unavailable and deltas are kept", async () => {
  let collection: UsageMonthlyCollection | null = null;
  const store = createUsageMonthlyStore({
    getCollection: () => collection,
    now: () => new Date("2026-12-10T12:00:00Z"),
    flushDelayMs: 0,
  });
  store.record(DELTA);
  await store.flush();
  assert.equal(await store.current(), null);
  assert.equal(store.pendingSnapshot().groqCalls, 2);
  // Mongo appears later: the kept delta is persisted, nothing lost.
  const fake = fakeCollection();
  collection = fake.collection;
  await store.flush();
  assert.equal((await store.current())?.groqCalls, 2);
});

test("a failed flush requeues the delta for the next flush", async () => {
  const fake = fakeCollection();
  const errors: unknown[] = [];
  const store = createUsageMonthlyStore({
    getCollection: () => fake.collection,
    now: () => new Date("2026-12-10T12:00:00Z"),
    flushDelayMs: 0,
    onError: (error) => errors.push(error),
  });
  store.record(DELTA);
  fake.failOnce();
  await store.flush();
  assert.equal(errors.length, 1);
  assert.equal(store.pendingSnapshot().sunoGenerations, 1);
  await store.flush();
  assert.equal(store.pendingSnapshot().sunoGenerations, 0);
  assert.equal((await store.current())?.sunoGenerations, 1);
});

test("recordUsage feeds the recorder hook and survives a throwing recorder", () => {
  const seen: unknown[] = [];
  setUsageRecorder((delta) => seen.push({ ...delta }));
  try {
    recordUsage("elevenlabs", 25);
    recordUsage("suno");
  } finally {
    setUsageRecorder(null);
  }
  assert.deepEqual(seen, [
    { groqCalls: 0, geminiCalls: 0, elevenLabsCalls: 1, elevenLabsChars: 25, sunoGenerations: 0, imageGenerations: 0, googleTtsCalls: 0, googleTtsChars: 0, webSearches: 0, youtubeResolutions: 0, weatherCalls: 0, nominatimCalls: 0, dictionaryCalls: 0, openFoodFactsCalls: 0, wikipediaCalls: 0 },
    { groqCalls: 0, geminiCalls: 0, elevenLabsCalls: 0, elevenLabsChars: 0, sunoGenerations: 1, imageGenerations: 0, googleTtsCalls: 0, googleTtsChars: 0, webSearches: 0, youtubeResolutions: 0, weatherCalls: 0, nominatimCalls: 0, dictionaryCalls: 0, openFoodFactsCalls: 0, wikipediaCalls: 0 },
  ]);
  setUsageRecorder(() => { throw new Error("boom"); });
  try {
    recordUsage("images");
  } finally {
    setUsageRecorder(null);
  }
  assert.equal(getUsageSnapshot().imageGenerations, 1);
});

// ── Monthly history (previous months) ───────────────────────────────────────

import {
  DEFAULT_USAGE_HISTORY_MONTHS,
  EMBED_FIELD_VALUE_LIMIT,
  formatMonthlyUsageHistoryFieldsFr,
  formatMonthlyUsageHistoryFr,
  parseUsageHistoryMonths,
  resolveUsageHistoryMonths,
  usageHistoryMonthsFromEnv,
  usageMonthKeys,
  usageMonthLabelFr,
} from "../src/lib/usage-monthly.js";

test("month keys walk backwards across year boundaries, newest first", () => {
  assert.deepEqual(
    usageMonthKeys(4, new Date("2027-01-15T12:00:00Z")),
    ["2027-01", "2026-12", "2026-11", "2026-10"],
  );
  assert.deepEqual(usageMonthKeys(1, new Date("2026-12-10T12:00:00Z")), ["2026-12"]);
  assert.equal(usageMonthKeys(100, new Date("2026-12-10T12:00:00Z")).length, 24);
});

test("history returns previous months, zeros for missing, pending included", async () => {
  const fake = fakeCollection({
    "2026-12": { groqCalls: 10, sunoGenerations: 1 },
    "2026-10": { groqCalls: 7, geminiCalls: 0, elevenLabsChars: 900, imageGenerations: 4 },
  });
  const store = createUsageMonthlyStore({
    getCollection: () => fake.collection,
    now: () => new Date("2026-12-10T12:00:00Z"),
    flushDelayMs: 0,
  });
  store.record(DELTA); // not flushed yet: must appear in December exactly once
  const history = await store.history(3);
  assert.deepEqual(history?.map((entry) => entry.month), ["2026-12", "2026-11", "2026-10"]);
  assert.equal(history?.[0]?.groqCalls, 12);
  assert.equal(history?.[0]?.sunoGenerations, 2);
  assert.deepEqual(history?.[1], {
    month: "2026-11", groqCalls: 0, geminiCalls: 0, elevenLabsCalls: 0,
    elevenLabsChars: 0, sunoGenerations: 0, imageGenerations: 0,
    googleTtsCalls: 0, googleTtsChars: 0, webSearches: 0, youtubeResolutions: 0, weatherCalls: 0, nominatimCalls: 0, dictionaryCalls: 0, openFoodFactsCalls: 0, wikipediaCalls: 0,
  });
  assert.equal(history?.[2]?.elevenLabsChars, 900);
  await store.flush();
  assert.equal((await store.history(1))?.[0]?.groqCalls, 12);
});

test("history is null without Mongo and on read failure", async () => {
  const noMongo = createUsageMonthlyStore({
    getCollection: () => null,
    now: () => new Date("2026-12-10T12:00:00Z"),
    flushDelayMs: 0,
  });
  assert.equal(await noMongo.history(), null);

  const errors: unknown[] = [];
  const failing = createUsageMonthlyStore({
    getCollection: () => ({
      updateOne: async () => ({}),
      findOne: async () => { throw new Error("mongo down"); },
    }),
    now: () => new Date("2026-12-10T12:00:00Z"),
    flushDelayMs: 0,
    onError: (error) => errors.push(error),
  });
  assert.equal(await failing.history(2), null);
  assert.equal(errors.length, 1);
});

test("history formats in French for !status", () => {
  assert.equal(usageMonthLabelFr("2026-12"), "déc. 2026");
  assert.equal(usageMonthLabelFr("bogus"), "bogus");
  const text = formatMonthlyUsageHistoryFr([
    { month: "2026-12", groqCalls: 12, geminiCalls: 0, elevenLabsCalls: 1, elevenLabsChars: 40, sunoGenerations: 2, imageGenerations: 3, googleTtsCalls: 0, googleTtsChars: 0, webSearches: 0, youtubeResolutions: 0, weatherCalls: 0, nominatimCalls: 0, dictionaryCalls: 0, openFoodFactsCalls: 0, wikipediaCalls: 0 },
    { month: "2026-11", groqCalls: 0, geminiCalls: 0, elevenLabsCalls: 0, elevenLabsChars: 0, sunoGenerations: 0, imageGenerations: 0, googleTtsCalls: 0, googleTtsChars: 0, webSearches: 0, youtubeResolutions: 0, weatherCalls: 0, nominatimCalls: 0, dictionaryCalls: 0, openFoodFactsCalls: 0, wikipediaCalls: 0 },
  ]);
  assert.match(text, /déc\. 2026 : Groq \*\*12\*\* • ElevenLabs \*\*1\*\* appel \/ \*\*40\*\* car\. • Suno \*\*2\*\* • Images \*\*3\*\*/);
  // All-zero months are hidden, not printed as a line of zeros.
  assert.doesNotMatch(text, /nov\. 2026/);
});

test("history length defaults to 6, parses env, clamps to 1-24", () => {
  assert.equal(DEFAULT_USAGE_HISTORY_MONTHS, 6);
  assert.equal(usageHistoryMonthsFromEnv({}), 6);
  assert.equal(usageHistoryMonthsFromEnv({ USAGE_HISTORY_MONTHS: "12" }), 12);
  assert.equal(usageHistoryMonthsFromEnv({ USAGE_HISTORY_MONTHS: " 3 " }), 3);
  assert.equal(usageHistoryMonthsFromEnv({ USAGE_HISTORY_MONTHS: "0" }), 1);
  assert.equal(usageHistoryMonthsFromEnv({ USAGE_HISTORY_MONTHS: "-4" }), 1);
  assert.equal(usageHistoryMonthsFromEnv({ USAGE_HISTORY_MONTHS: "100" }), 24);
  assert.equal(usageHistoryMonthsFromEnv({ USAGE_HISTORY_MONTHS: "7.9" }), 7);
  for (const bogus of ["", "  ", "abc", "NaN", "Infinity", "12months"]) {
    assert.equal(usageHistoryMonthsFromEnv({ USAGE_HISTORY_MONTHS: bogus }), 6, bogus);
  }
  assert.equal(parseUsageHistoryMonths(undefined), 6);
  assert.equal(parseUsageHistoryMonths(null), 6);
  assert.equal(parseUsageHistoryMonths(Number.NaN), 6);
  assert.equal(parseUsageHistoryMonths(24), 24);
});

test("per-request history length overrides env, invalid keeps env/default", () => {
  assert.equal(resolveUsageHistoryMonths("12", {}), 12);
  assert.equal(resolveUsageHistoryMonths(undefined, { USAGE_HISTORY_MONTHS: "3" }), 3);
  assert.equal(resolveUsageHistoryMonths("bogus", { USAGE_HISTORY_MONTHS: "3" }), 3);
  assert.equal(resolveUsageHistoryMonths("", {}), 6);
  assert.equal(resolveUsageHistoryMonths("999", {}), 24);
  assert.equal(resolveUsageHistoryMonths("0", {}), 1);
});

test("default history length is 6 months in the store", async () => {
  const fake = fakeCollection();
  const store = createUsageMonthlyStore({
    getCollection: () => fake.collection,
    now: () => new Date("2026-12-10T12:00:00Z"),
    flushDelayMs: 0,
  });
  assert.equal((await store.history())?.length, 6);
  assert.equal((await store.history(24))?.length, 24);
});

test("24 months of history chunk into embed fields within Discord's limit", () => {
  const history = usageMonthKeys(24, new Date("2026-12-10T12:00:00Z")).map((month) => ({
    month, groqCalls: 12345, geminiCalls: 0, elevenLabsCalls: 100, elevenLabsChars: 98765,
    sunoGenerations: 500, imageGenerations: 2000,
  }));
  assert.ok(formatMonthlyUsageHistoryFr(history).length > EMBED_FIELD_VALUE_LIMIT);
  const fields = formatMonthlyUsageHistoryFieldsFr(history);
  assert.ok(fields.length >= 2);
  for (const field of fields) assert.ok(field.length <= EMBED_FIELD_VALUE_LIMIT, field.length);
  // No month is dropped by chunking.
  assert.equal(fields.join("\n"), formatMonthlyUsageHistoryFr(history));
  assert.deepEqual(formatMonthlyUsageHistoryFieldsFr([]), []);
});

// ── Compact !status usage display ───────────────────────────────────────────

import {
  buildUsageStatusFieldsFr,
  formatSessionOtherUsageFr,
  formatUsageProvidersFr,
  isZeroUsage,
  type MonthlyUsage,
} from "../src/lib/usage-monthly.js";

const ZERO_MONTH = (month: string): MonthlyUsage => ({
  month, groqCalls: 0, geminiCalls: 0, elevenLabsCalls: 0, elevenLabsChars: 0,
  sunoGenerations: 0, imageGenerations: 0, googleTtsCalls: 0,
  googleTtsChars: 0, webSearches: 0, youtubeResolutions: 0, weatherCalls: 0, nominatimCalls: 0, dictionaryCalls: 0, openFoodFactsCalls: 0, wikipediaCalls: 0,
});

test("provider summary shows only non-zero providers, null when all zero", () => {
  assert.equal(isZeroUsage(ZERO_MONTH("2026-12")), true);
  assert.equal(formatUsageProvidersFr(ZERO_MONTH("2026-12")), null);
  assert.equal(
    formatUsageProvidersFr({ groqCalls: 5, geminiCalls: 0, elevenLabsCalls: 0, elevenLabsChars: 0, sunoGenerations: 0, imageGenerations: 2 }),
    "Groq **5** • Images **2**",
  );
  assert.equal(
    formatUsageProvidersFr({ groqCalls: 0, geminiCalls: 7, elevenLabsCalls: 0, elevenLabsChars: 0, sunoGenerations: 0, imageGenerations: 0 }),
    "Gemini **7**",
  );
  assert.equal(
    formatUsageProvidersFr({ groqCalls: 0, geminiCalls: 0, elevenLabsCalls: 1, elevenLabsChars: 40, sunoGenerations: 3, imageGenerations: 0, googleTtsCalls: 0, googleTtsChars: 0, webSearches: 0 }),
    "ElevenLabs **1** appel / **40** car. • Suno **3**",
  );
  assert.equal(
    formatUsageProvidersFr({ ...ZERO_MONTH("2026-12"), googleTtsCalls: 2, googleTtsChars: 150, webSearches: 4, youtubeResolutions: 9, weatherCalls: 2, nominatimCalls: 4, dictionaryCalls: 0, openFoodFactsCalls: 0, wikipediaCalls: 0 }),
    "Google TTS **2** appels / **150** car. • Recherche web **4** • YouTube **9** • Météo **2** • Géocodage **4**",
  );
});

test("all-zero usage collapses to one short !status line, whatever the span", () => {
  for (const months of [1, 6, 24]) {
    const history = usageMonthKeys(months, new Date("2026-12-10T12:00:00Z")).map(ZERO_MONTH);
    const fields = buildUsageStatusFieldsFr({
      monthly: ZERO_MONTH("2026-12"), history, historyMonths: months,
      sessionAlerts: [], monthlyAlerts: [],
    });
    assert.deepEqual(fields, [
      { name: "📅 Usage", value: "Aucun usage compté ce mois-ci.", inline: false },
    ]);
  }
});

test("partial usage keeps non-zero info, hides zero months and quiet alerts", () => {
  const monthly = { ...ZERO_MONTH("2026-12"), groqCalls: 12, sunoGenerations: 2 };
  const history = [
    monthly,
    ZERO_MONTH("2026-11"),
    { ...ZERO_MONTH("2026-10"), elevenLabsCalls: 4, elevenLabsChars: 900 },
    ZERO_MONTH("2026-09"), ZERO_MONTH("2026-08"), ZERO_MONTH("2026-07"),
  ];
  const fields = buildUsageStatusFieldsFr({
    monthly, history, historyMonths: 6, sessionAlerts: [], monthlyAlerts: [],
  });
  assert.equal(fields.length, 2); // month + history, no alerts section
  assert.match(fields[0]!.value, /Groq \*\*12\*\* • Suno \*\*2\*\*/);
  assert.doesNotMatch(fields[0]!.value, /ElevenLabs|Images/);
  assert.equal(fields[1]!.name, "📆 Historique usage (2/6 mois)");
  assert.match(fields[1]!.value, /déc\. 2026/);
  assert.match(fields[1]!.value, /oct\. 2026 : ElevenLabs/);
  assert.doesNotMatch(fields[1]!.value, /nov\. 2026|sept\. 2026/);
});

test("alerts section appears only when a threshold is reached", () => {
  const fields = buildUsageStatusFieldsFr({
    monthly: { ...ZERO_MONTH("2026-12"), groqCalls: 60_000 },
    history: [{ ...ZERO_MONTH("2026-12"), groqCalls: 60_000 }],
    historyMonths: 6, sessionAlerts: [], monthlyAlerts: ["Groq"],
  });
  assert.equal(fields[0]!.name, "📊 Alertes usage");
  assert.match(fields[0]!.value, /⚠️ Mois en cours : Groq/);
  assert.doesNotMatch(fields[0]!.value, /Session|aucun seuil/);
});

test("without Mongo, month+history collapse to one unavailable line", () => {
  const fields = buildUsageStatusFieldsFr({
    monthly: null, history: null, historyMonths: 6,
    sessionAlerts: [], monthlyAlerts: [],
  });
  assert.equal(fields.length, 1);
  assert.match(fields[0]!.value, /Indisponible \(MongoDB absent\)/);
});

test("session counters without a dedicated field show compactly, only if non-zero", () => {
  const zero = ZERO_MONTH("2026-12");
  assert.equal(formatSessionOtherUsageFr(zero), null);
  // Groq/Gemini/ElevenLabs/Suno/Images have their own !status fields: not repeated.
  assert.equal(formatSessionOtherUsageFr({ ...zero, groqCalls: 9, sunoGenerations: 2 }), null);
  const session = { ...zero, googleTtsCalls: 1, googleTtsChars: 40, youtubeResolutions: 7, weatherCalls: 3, nominatimCalls: 6, dictionaryCalls: 0, openFoodFactsCalls: 0, wikipediaCalls: 0 };
  assert.equal(
    formatSessionOtherUsageFr(session),
    "Google TTS **1** appel / **40** car. • YouTube **7** • Météo **3** • Géocodage **6**",
  );
  // Visible even without MongoDB (monthly totals unavailable), hidden at zero.
  const noMongo = buildUsageStatusFieldsFr({
    monthly: null, history: null, historyMonths: 6,
    sessionAlerts: [], monthlyAlerts: [], session,
  });
  assert.equal(noMongo[0]!.name, "📊 Autres usages (session)");
  assert.match(noMongo[1]!.value, /Indisponible \(MongoDB absent\)/);
  const quiet = buildUsageStatusFieldsFr({
    monthly: zero, history: [zero], historyMonths: 6,
    sessionAlerts: [], monthlyAlerts: [], session: zero,
  });
  assert.deepEqual(quiet, [
    { name: "📅 Usage", value: "Aucun usage compté ce mois-ci.", inline: false },
  ]);
});

test("Groq Whisper transcription counts as a Groq call only on success", async () => {
  const { transcribeGroq } = await import("../src/discord/voice-transcription.js");
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response(
      JSON.stringify({ text: "bonjour", segments: [{ text: "bonjour", no_speech_prob: 0.1 }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    )) as typeof fetch;
    assert.equal(await transcribeGroq(Buffer.from("wav"), "key", "fr"), "bonjour");
    assert.equal(getGroqCallCount(), 1);
    globalThis.fetch = (async () => new Response("nope", { status: 500 })) as typeof fetch;
    assert.equal(await transcribeGroq(Buffer.from("wav"), "key", "fr"), null);
    assert.equal(getGroqCallCount(), 1); // failure does not count
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ── Monthly alert thresholds ────────────────────────────────────────────────

import {
  DEFAULT_MONTHLY_USAGE_THRESHOLDS,
  exceededMonthlyUsageThresholds,
  monthlyUsageThresholdsFromEnv,
} from "../src/lib/bot-stats.js";

test("monthly thresholds default prudently, parse env, 0 disables", () => {
  assert.deepEqual(monthlyUsageThresholdsFromEnv({}), DEFAULT_MONTHLY_USAGE_THRESHOLDS);
  const custom = monthlyUsageThresholdsFromEnv({
    USAGE_ALERT_MONTHLY_GROQ_CALLS: "100",
    USAGE_ALERT_MONTHLY_GEMINI_CALLS: "42",
    USAGE_ALERT_MONTHLY_SUNO_GENERATIONS: "0",
    USAGE_ALERT_MONTHLY_IMAGE_GENERATIONS: "bogus",
  });
  assert.equal(custom.groqCalls, 100);
  assert.equal(custom.geminiCalls, 42);
  assert.equal(custom.sunoGenerations, 0);
  assert.equal(custom.imageGenerations, DEFAULT_MONTHLY_USAGE_THRESHOLDS.imageGenerations);
  // Monthly defaults sit above the session ones (a month outlasts a session).
  assert.ok(DEFAULT_MONTHLY_USAGE_THRESHOLDS.groqCalls > DEFAULT_USAGE_THRESHOLDS.groqCalls);
  assert.ok(DEFAULT_MONTHLY_USAGE_THRESHOLDS.elevenLabsChars > DEFAULT_USAGE_THRESHOLDS.elevenLabsChars);
  assert.ok(DEFAULT_MONTHLY_USAGE_THRESHOLDS.geminiCalls > DEFAULT_USAGE_THRESHOLDS.geminiCalls);
});

test("monthly alerts report labels and stay silent without Mongo", () => {
  const monthly = {
    groqCalls: 60_000, geminiCalls: 10_000, elevenLabsCalls: 10, elevenLabsChars: 10,
    sunoGenerations: 500, imageGenerations: 10,
  };
  assert.deepEqual(exceededMonthlyUsageThresholds(monthly), ["Groq", "Gemini", "Suno"]);
  assert.deepEqual(exceededMonthlyUsageThresholds(null), []);
  assert.deepEqual(
    exceededMonthlyUsageThresholds(monthly, {
      groqCalls: 0, geminiCalls: 0, elevenLabsChars: 0, sunoGenerations: 0, imageGenerations: 0,
    }),
    [],
  );
});

// Shutdown flushing is covered by tests/graceful-shutdown.test.ts.

// ── Gemini usage counter ────────────────────────────────────────────────────

test("direct Gemini counts once per successful API call, never on failure", async () => {
  const { answerDirectlyWithGemini } = await import("../src/discord/ai-gemini-multi-intent.js");
  const context = { authorName: "Maxime", createdAt: new Date("2026-12-10T12:00:00Z") };
  const clientWith = (create: () => Promise<unknown>) =>
    ({ chat: { completions: { create } } }) as never;
  const ok = await answerDirectlyWithGemini("Comment tu vas ?", context,
    clientWith(async () => ({ choices: [{ message: { content: "Bien !" } }] })), async () => []);
  assert.equal(ok.ok, true);
  assert.equal(getUsageSnapshot().geminiCalls, 1);
  // Empty answer: the API call succeeded and consumed quota, so it counts.
  const empty = await answerDirectlyWithGemini("Comment tu vas ?", context,
    clientWith(async () => ({ choices: [{ message: { content: "  " } }] })), async () => []);
  assert.deepEqual(empty, { ok: false, reason: "empty_response" });
  assert.equal(getUsageSnapshot().geminiCalls, 2);
  const failed = await answerDirectlyWithGemini("Comment tu vas ?", context,
    clientWith(async () => { throw new Error("provider down"); }), async () => []);
  assert.deepEqual(failed, { ok: false, reason: "provider_error" });
  assert.equal(getUsageSnapshot().geminiCalls, 2); // failure does not count
  const unconfigured = await answerDirectlyWithGemini("Comment tu vas ?", context, null, async () => []);
  assert.deepEqual(unconfigured, { ok: false, reason: "not_configured" });
  assert.equal(getUsageSnapshot().geminiCalls, 2);
});

test("every Gemini API call site is paired with a usage counter", async () => {
  // Guard against a future Gemini call escaping the counter (as happened
  // with 8 Groq call sites): each completions.create in the Gemini module
  // must have its own recordUsage("gemini").
  const { readFile } = await import("node:fs/promises");
  const source = await readFile("src/discord/ai-gemini-multi-intent.ts", "utf8");
  const calls = source.match(/chat\.completions\.create\(/g)?.length ?? 0;
  const counted = source.match(/recordUsage\("gemini"\)/g)?.length ?? 0;
  assert.ok(calls >= 2);
  assert.equal(counted, calls);
});

// ── Parallel current-month + history reads (/api/stats, !status) ────────────

test("currentAndHistory reads each month once, all started before any resolves", async () => {
  const started: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const store = createUsageMonthlyStore({
    getCollection: () => ({
      updateOne: async () => ({}),
      findOne: async (filter) => {
        started.push(filter._id);
        await gate; // nothing resolves until every read has started
        return filter._id === "2026-12" ? { _id: filter._id, groqCalls: 3, geminiCalls: 2 } : null;
      },
    }),
    now: () => new Date("2026-12-10T12:00:00Z"),
    flushDelayMs: 0,
  });
  const pending = store.currentAndHistory(3);
  await new Promise((resolve) => setImmediate(resolve));
  // Sequential awaits would have started only the current-month read here;
  // the old current()+history() pair read 2026-12 twice.
  assert.deepEqual([...started].sort(), ["2026-10", "2026-11", "2026-12"]);
  release();
  const [current, history] = await pending;
  assert.equal(current?.groqCalls, 3);
  assert.equal(current?.geminiCalls, 2);
  assert.deepEqual(history?.map((entry) => entry.month), ["2026-12", "2026-11", "2026-10"]);
  assert.equal(history?.[0]?.groqCalls, 3);
});

test("currentAndHistory degrades each side independently, like sequential catches", async () => {
  const store = createUsageMonthlyStore({
    getCollection: () => ({
      updateOne: async () => ({}),
      findOne: async (filter) => {
        if (filter._id === "2026-11") throw new Error("mongo down");
        return { _id: filter._id, sunoGenerations: 4 };
      },
    }),
    now: () => new Date("2026-12-10T12:00:00Z"),
    flushDelayMs: 0,
  });
  const [current, history] = await store.currentAndHistory(3);
  assert.equal(current?.sunoGenerations, 4); // history failure does not lose the month
  assert.equal(history, null);

  const noMongo = createUsageMonthlyStore({
    getCollection: () => null,
    now: () => new Date("2026-12-10T12:00:00Z"),
    flushDelayMs: 0,
  });
  assert.deepEqual(await noMongo.currentAndHistory(3), [null, null]);
});

test("!status Gemini field is compact: count only when non-zero", async () => {
  const { geminiStatusValueFr } = await import("../src/lib/usage-monthly.js");
  assert.equal(geminiStatusValueFr(false, 12), "❌ Désactivée");
  assert.equal(geminiStatusValueFr(true, 0), "✅ Active");
  assert.equal(geminiStatusValueFr(true, 1), "✅ Active\n**1** appel cette session");
  assert.equal(geminiStatusValueFr(true, 12), "✅ Active\n**12** appels cette session");
});

// ── Dictionary usage counter ────────────────────────────────────────────────

test("dictionary counts only successful API answers, never 404/errors", async () => {
  const { handleDefine } = await import("../src/discord/define.js");
  const originalFetch = globalThis.fetch;
  const replies: unknown[] = [];
  const reply = async (opts: unknown) => { replies.push(opts); };
  try {
    globalThis.fetch = (async () => new Response(JSON.stringify([{
      word: "ephemeral", phonetic: "/ɪˈfɛm(ə)rəl/",
      meanings: [{ partOfSpeech: "adjective", definitions: [{ definition: "Lasting a very short time." }] }],
    }]), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
    await handleDefine("ephemeral", "en", reply);
    assert.equal(getUsageSnapshot().dictionaryCalls, 1);
    globalThis.fetch = (async () => new Response("not found", { status: 404 })) as typeof fetch;
    await handleDefine("zzzzqq", "en", reply);
    assert.equal(getUsageSnapshot().dictionaryCalls, 1); // 404 does not count
    globalThis.fetch = (async () => new Response("boom", { status: 500 })) as typeof fetch;
    await handleDefine("ephemeral", "en", reply);
    assert.equal(getUsageSnapshot().dictionaryCalls, 1); // failure does not count
    await handleDefine("   ", "en", reply);
    assert.equal(getUsageSnapshot().dictionaryCalls, 1); // no word: no API call
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("dictionary thresholds, monthly flush and compact display", async () => {
  assert.equal(DEFAULT_USAGE_THRESHOLDS.dictionaryCalls, 500);
  assert.equal(DEFAULT_MONTHLY_USAGE_THRESHOLDS.dictionaryCalls, 5_000);
  assert.equal(usageThresholdsFromEnv({ USAGE_ALERT_DICTIONARY_CALLS: "7" }).dictionaryCalls, 7);
  assert.equal(usageThresholdsFromEnv({ USAGE_ALERT_DICTIONARY_CALLS: "0" }).dictionaryCalls, 0);
  assert.equal(monthlyUsageThresholdsFromEnv({ USAGE_ALERT_MONTHLY_DICTIONARY_CALLS: "9" }).dictionaryCalls, 9);
  const snapshot = { ...ZERO_MONTH("2026-12"), dictionaryCalls: 500, openFoodFactsCalls: 0, wikipediaCalls: 0 };
  assert.deepEqual(exceededUsageThresholds(snapshot), ["Dictionnaire"]);
  assert.deepEqual(exceededMonthlyUsageThresholds({ ...snapshot, dictionaryCalls: 5_000, openFoodFactsCalls: 0, wikipediaCalls: 0 }), ["Dictionnaire"]);
  // Compact display: hidden at zero, shown in monthly line and "Autres usages".
  assert.equal(formatUsageProvidersFr(ZERO_MONTH("2026-12")), null);
  assert.equal(formatSessionOtherUsageFr(ZERO_MONTH("2026-12")), null);
  assert.equal(formatUsageProvidersFr({ ...ZERO_MONTH("2026-12"), dictionaryCalls: 3, openFoodFactsCalls: 0, wikipediaCalls: 0 }), "Dictionnaire **3**");
  assert.equal(formatSessionOtherUsageFr({ ...ZERO_MONTH("2026-12"), dictionaryCalls: 3, openFoodFactsCalls: 0, wikipediaCalls: 0 }), "Dictionnaire **3**");
  assert.equal(isZeroUsage({ ...ZERO_MONTH("2026-12"), dictionaryCalls: 1, openFoodFactsCalls: 0, wikipediaCalls: 0 }), false);
  // Monthly Mongo: $inc flush, old documents without the field read as 0.
  const fake = fakeCollection({ "2026-12": { groqCalls: 2 } });
  const store = createUsageMonthlyStore({
    getCollection: () => fake.collection,
    now: () => new Date("2026-12-10T12:00:00Z"),
    flushDelayMs: 0,
  });
  assert.equal((await store.current())?.dictionaryCalls, 0);
  store.record({ ...ZERO_MONTH("2026-12"), dictionaryCalls: 4, openFoodFactsCalls: 0, wikipediaCalls: 0 });
  await store.flush();
  assert.equal(fake.writes[0]?.inc["dictionaryCalls"], 4);
  assert.equal((await store.current())?.dictionaryCalls, 4);
});

// ── Open Food Facts usage counter ───────────────────────────────────────────

test("Open Food Facts counts successful barcode/search answers only", async () => {
  const { fetchByBarcode, smartSearch } = await import("../src/discord/food-off.js");
  const originalFetch = globalThis.fetch;
  const json = (body: unknown, status = 200) => (async () => new Response(
    JSON.stringify(body), { status, headers: { "content-type": "application/json" } })) as typeof fetch;
  try {
    globalThis.fetch = json({ status: 1, product: { code: "3017620422003", product_name: "Nutella" } });
    assert.equal((await fetchByBarcode("3017620422003"))?.product_name, "Nutella");
    assert.equal(getUsageSnapshot().openFoodFactsCalls, 1);
    // Product unknown: the API answered successfully, so it counts.
    globalThis.fetch = json({ status: 0 });
    assert.equal(await fetchByBarcode("0000000000000"), null);
    assert.equal(getUsageSnapshot().openFoodFactsCalls, 2);
    globalThis.fetch = json({ error: "boom" }, 500);
    assert.equal(await fetchByBarcode("3017620422003"), null);
    assert.equal(getUsageSnapshot().openFoodFactsCalls, 2); // HTTP failure: no count
    globalThis.fetch = json({ products: [{ code: "1", product_name: "Haribo" }] });
    assert.equal((await smartSearch("Haribo"))?.product_name, "Haribo");
    assert.equal(getUsageSnapshot().openFoodFactsCalls, 3);
    // HTML instead of JSON (OFF error page): not a successful answer.
    globalThis.fetch = (async () => new Response("<html>down</html>", { status: 200 })) as typeof fetch;
    assert.equal(await smartSearch("Haribo"), null);
    assert.equal(getUsageSnapshot().openFoodFactsCalls, 3);
    // Empty result set still consumed a successful search call.
    globalThis.fetch = json({ products: [] });
    assert.equal(await smartSearch("Haribo"), null);
    assert.equal(getUsageSnapshot().openFoodFactsCalls, 4);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Open Food Facts thresholds, monthly flush and compact display", async () => {
  assert.equal(DEFAULT_USAGE_THRESHOLDS.openFoodFactsCalls, 1_000);
  assert.equal(DEFAULT_MONTHLY_USAGE_THRESHOLDS.openFoodFactsCalls, 10_000);
  assert.equal(usageThresholdsFromEnv({ USAGE_ALERT_OPEN_FOOD_FACTS_CALLS: "7" }).openFoodFactsCalls, 7);
  assert.equal(usageThresholdsFromEnv({ USAGE_ALERT_OPEN_FOOD_FACTS_CALLS: "0" }).openFoodFactsCalls, 0);
  assert.equal(monthlyUsageThresholdsFromEnv({ USAGE_ALERT_MONTHLY_OPEN_FOOD_FACTS_CALLS: "9" }).openFoodFactsCalls, 9);
  const snapshot = { ...ZERO_MONTH("2026-12"), openFoodFactsCalls: 1_000 };
  assert.deepEqual(exceededUsageThresholds(snapshot), ["Open Food Facts"]);
  assert.deepEqual(exceededMonthlyUsageThresholds({ ...snapshot, openFoodFactsCalls: 10_000 }), ["Open Food Facts"]);
  assert.equal(formatUsageProvidersFr(ZERO_MONTH("2026-12")), null);
  assert.equal(formatSessionOtherUsageFr(ZERO_MONTH("2026-12")), null);
  assert.equal(formatUsageProvidersFr({ ...ZERO_MONTH("2026-12"), openFoodFactsCalls: 3 }), "Open Food Facts **3**");
  assert.equal(formatSessionOtherUsageFr({ ...ZERO_MONTH("2026-12"), openFoodFactsCalls: 3 }), "Open Food Facts **3**");
  assert.equal(isZeroUsage({ ...ZERO_MONTH("2026-12"), openFoodFactsCalls: 1 }), false);
  const fake = fakeCollection({ "2026-12": { groqCalls: 2 } });
  const store = createUsageMonthlyStore({
    getCollection: () => fake.collection,
    now: () => new Date("2026-12-10T12:00:00Z"),
    flushDelayMs: 0,
  });
  assert.equal((await store.current())?.openFoodFactsCalls, 0); // old doc: default 0
  store.record({ ...ZERO_MONTH("2026-12"), openFoodFactsCalls: 4 });
  await store.flush();
  assert.equal(fake.writes[0]?.inc["openFoodFactsCalls"], 4);
  assert.equal((await store.current())?.openFoodFactsCalls, 4);
});


// ── Wikipedia usage counter ─────────────────────────────────────────────────

test("Wikipedia counts successful summary answers only", async () => {
  const { fetchLandmarkImage } = await import("../src/games-geoguessr.js");
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response(
      JSON.stringify({ thumbnail: { source: "https://upload.wikimedia.org/eiffel.jpg" } }),
      { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
    assert.equal(await fetchLandmarkImage("Eiffel_Tower"), "https://upload.wikimedia.org/eiffel.jpg");
    assert.equal(getUsageSnapshot().wikipediaCalls, 1);
    // Answered without a thumbnail: still a successful API call.
    globalThis.fetch = (async () => new Response(JSON.stringify({}),
      { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
    assert.equal(await fetchLandmarkImage("Nowhere"), null);
    assert.equal(getUsageSnapshot().wikipediaCalls, 2);
    globalThis.fetch = (async () => new Response("not found", { status: 404 })) as typeof fetch;
    assert.equal(await fetchLandmarkImage("Nope"), null);
    assert.equal(getUsageSnapshot().wikipediaCalls, 2); // HTTP failure: no count
    globalThis.fetch = (async () => new Response("<html>down</html>", { status: 200 })) as typeof fetch;
    assert.equal(await fetchLandmarkImage("Eiffel_Tower"), null);
    assert.equal(getUsageSnapshot().wikipediaCalls, 2); // unparseable: no count
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Wikipedia thresholds, monthly flush and compact display", async () => {
  assert.equal(DEFAULT_USAGE_THRESHOLDS.wikipediaCalls, 500);
  assert.equal(DEFAULT_MONTHLY_USAGE_THRESHOLDS.wikipediaCalls, 5_000);
  assert.equal(usageThresholdsFromEnv({ USAGE_ALERT_WIKIPEDIA_CALLS: "7" }).wikipediaCalls, 7);
  assert.equal(usageThresholdsFromEnv({ USAGE_ALERT_WIKIPEDIA_CALLS: "0" }).wikipediaCalls, 0);
  assert.equal(monthlyUsageThresholdsFromEnv({ USAGE_ALERT_MONTHLY_WIKIPEDIA_CALLS: "9" }).wikipediaCalls, 9);
  const snapshot = { ...ZERO_MONTH("2026-12"), wikipediaCalls: 500 };
  assert.deepEqual(exceededUsageThresholds(snapshot), ["Wikipédia"]);
  assert.deepEqual(exceededMonthlyUsageThresholds({ ...snapshot, wikipediaCalls: 5_000 }), ["Wikipédia"]);
  assert.equal(formatUsageProvidersFr(ZERO_MONTH("2026-12")), null);
  assert.equal(formatSessionOtherUsageFr(ZERO_MONTH("2026-12")), null);
  assert.equal(formatUsageProvidersFr({ ...ZERO_MONTH("2026-12"), wikipediaCalls: 3 }), "Wikipédia **3**");
  assert.equal(formatSessionOtherUsageFr({ ...ZERO_MONTH("2026-12"), wikipediaCalls: 3 }), "Wikipédia **3**");
  assert.equal(isZeroUsage({ ...ZERO_MONTH("2026-12"), wikipediaCalls: 1 }), false);
  const fake = fakeCollection({ "2026-12": { groqCalls: 2 } });
  const store = createUsageMonthlyStore({
    getCollection: () => fake.collection,
    now: () => new Date("2026-12-10T12:00:00Z"),
    flushDelayMs: 0,
  });
  assert.equal((await store.current())?.wikipediaCalls, 0); // old doc: default 0
  store.record({ ...ZERO_MONTH("2026-12"), wikipediaCalls: 4 });
  await store.flush();
  assert.equal(fake.writes[0]?.inc["wikipediaCalls"], 4);
  assert.equal((await store.current())?.wikipediaCalls, 4);
});
