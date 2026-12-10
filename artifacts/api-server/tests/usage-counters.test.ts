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
  recordUsage("elevenlabs", 120);
  recordUsage("elevenlabs", 30);
  recordUsage("suno");
  recordUsage("images");
  recordUsage("images");
  assert.deepEqual(getUsageSnapshot(), {
    groqCalls: 2,
    elevenLabsCalls: 2,
    elevenLabsChars: 150,
    sunoGenerations: 1,
    imageGenerations: 2,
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
    USAGE_ALERT_SUNO_GENERATIONS: "0",
    USAGE_ALERT_IMAGE_GENERATIONS: "not-a-number",
  });
  assert.equal(custom.groqCalls, 10);
  assert.equal(custom.sunoGenerations, 0);
  assert.equal(custom.imageGenerations, DEFAULT_USAGE_THRESHOLDS.imageGenerations);
});

test("exceeded thresholds are reported by label, disabled ones ignored", () => {
  const snapshot = {
    groqCalls: 10,
    elevenLabsCalls: 3,
    elevenLabsChars: 999,
    sunoGenerations: 500,
    imageGenerations: 1,
  };
  const thresholds = {
    groqCalls: 10,
    elevenLabsChars: 1_000,
    sunoGenerations: 0,
    imageGenerations: 200,
  };
  assert.deepEqual(exceededUsageThresholds(snapshot, thresholds), ["Groq"]);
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

const DELTA = { groqCalls: 2, elevenLabsCalls: 1, elevenLabsChars: 40, sunoGenerations: 1, imageGenerations: 3 };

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
    inc: { groqCalls: 4, elevenLabsCalls: 2, elevenLabsChars: 80, sunoGenerations: 2, imageGenerations: 6 },
  });
  const current = await store.current();
  assert.equal(current?.month, "2026-12");
  assert.equal(current?.groqCalls, 14);
  assert.equal(current?.elevenLabsChars, 80);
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
    { groqCalls: 0, elevenLabsCalls: 1, elevenLabsChars: 25, sunoGenerations: 0, imageGenerations: 0 },
    { groqCalls: 0, elevenLabsCalls: 0, elevenLabsChars: 0, sunoGenerations: 1, imageGenerations: 0 },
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
    "2026-10": { groqCalls: 7, elevenLabsChars: 900, imageGenerations: 4 },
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
    month: "2026-11", groqCalls: 0, elevenLabsCalls: 0,
    elevenLabsChars: 0, sunoGenerations: 0, imageGenerations: 0,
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
    { month: "2026-12", groqCalls: 12, elevenLabsCalls: 1, elevenLabsChars: 40, sunoGenerations: 2, imageGenerations: 3 },
    { month: "2026-11", groqCalls: 0, elevenLabsCalls: 0, elevenLabsChars: 0, sunoGenerations: 0, imageGenerations: 0 },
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
    month, groqCalls: 12345, elevenLabsCalls: 100, elevenLabsChars: 98765,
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
  formatUsageProvidersFr,
  isZeroUsage,
  type MonthlyUsage,
} from "../src/lib/usage-monthly.js";

const ZERO_MONTH = (month: string): MonthlyUsage => ({
  month, groqCalls: 0, elevenLabsCalls: 0, elevenLabsChars: 0,
  sunoGenerations: 0, imageGenerations: 0,
});

test("provider summary shows only non-zero providers, null when all zero", () => {
  assert.equal(isZeroUsage(ZERO_MONTH("2026-12")), true);
  assert.equal(formatUsageProvidersFr(ZERO_MONTH("2026-12")), null);
  assert.equal(
    formatUsageProvidersFr({ groqCalls: 5, elevenLabsCalls: 0, elevenLabsChars: 0, sunoGenerations: 0, imageGenerations: 2 }),
    "Groq **5** • Images **2**",
  );
  assert.equal(
    formatUsageProvidersFr({ groqCalls: 0, elevenLabsCalls: 1, elevenLabsChars: 40, sunoGenerations: 3, imageGenerations: 0 }),
    "ElevenLabs **1** appel / **40** car. • Suno **3**",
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
    USAGE_ALERT_MONTHLY_SUNO_GENERATIONS: "0",
    USAGE_ALERT_MONTHLY_IMAGE_GENERATIONS: "bogus",
  });
  assert.equal(custom.groqCalls, 100);
  assert.equal(custom.sunoGenerations, 0);
  assert.equal(custom.imageGenerations, DEFAULT_MONTHLY_USAGE_THRESHOLDS.imageGenerations);
  // Monthly defaults sit above the session ones (a month outlasts a session).
  assert.ok(DEFAULT_MONTHLY_USAGE_THRESHOLDS.groqCalls > DEFAULT_USAGE_THRESHOLDS.groqCalls);
  assert.ok(DEFAULT_MONTHLY_USAGE_THRESHOLDS.elevenLabsChars > DEFAULT_USAGE_THRESHOLDS.elevenLabsChars);
});

test("monthly alerts report labels and stay silent without Mongo", () => {
  const monthly = {
    groqCalls: 60_000, elevenLabsCalls: 10, elevenLabsChars: 10,
    sunoGenerations: 500, imageGenerations: 10,
  };
  assert.deepEqual(exceededMonthlyUsageThresholds(monthly), ["Groq", "Suno"]);
  assert.deepEqual(exceededMonthlyUsageThresholds(null), []);
  assert.deepEqual(
    exceededMonthlyUsageThresholds(monthly, {
      groqCalls: 0, elevenLabsChars: 0, sunoGenerations: 0, imageGenerations: 0,
    }),
    [],
  );
});

// ── Flush on clean shutdown (fake emitter/exit, process never killed) ──────

import { EventEmitter } from "node:events";
import {
  createUsageShutdownHandler,
  installUsageMonthlyShutdownFlush,
} from "../src/lib/usage-monthly.js";

test("shutdown handler flushes once, then exits 0", async () => {
  let flushes = 0;
  const exits: number[] = [];
  const handler = createUsageShutdownHandler({
    flush: async () => { flushes += 1; },
    exit: (code) => exits.push(code),
  });
  await handler("SIGTERM");
  assert.equal(flushes, 1);
  assert.deepEqual(exits, [0]);
});

test("a hanging flush cannot block shutdown past the timeout", async () => {
  const exits: number[] = [];
  const handler = createUsageShutdownHandler({
    flush: () => new Promise<void>(() => {}), // never settles
    timeoutMs: 20,
    exit: (code) => exits.push(code),
  });
  await handler("SIGTERM");
  assert.deepEqual(exits, [0]);
});

test("a failing flush still exits, and a second signal exits at once", async () => {
  const errors: unknown[] = [];
  const exits: number[] = [];
  let release: () => void = () => {};
  const handler = createUsageShutdownHandler({
    flush: () => new Promise<void>((resolve) => { release = resolve; }),
    timeoutMs: 60_000,
    exit: (code) => exits.push(code),
    onError: (error) => errors.push(error),
  });
  const first = handler("SIGINT");
  await handler("SIGINT"); // second signal while flushing: immediate exit
  assert.deepEqual(exits, [0]);
  release();
  await first;
  assert.deepEqual(exits, [0, 0]);
  assert.equal(errors.length, 0);

  const failingExits: number[] = [];
  const failing = createUsageShutdownHandler({
    flush: async () => { throw new Error("mongo down"); },
    exit: (code) => failingExits.push(code),
    onError: (error) => errors.push(error),
  });
  await failing("SIGTERM");
  assert.deepEqual(failingExits, [0]);
  assert.equal(errors.length, 1);
});

test("install registers SIGTERM/SIGINT and uninstall removes them", async () => {
  const emitter = new EventEmitter();
  let flushes = 0;
  const exits: number[] = [];
  const uninstall = installUsageMonthlyShutdownFlush(emitter, {
    flush: async () => { flushes += 1; },
    exit: (code) => exits.push(code),
  });
  assert.equal(emitter.listenerCount("SIGTERM"), 1);
  assert.equal(emitter.listenerCount("SIGINT"), 1);
  emitter.emit("SIGTERM", "SIGTERM");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(flushes, 1);
  assert.deepEqual(exits, [0]);
  uninstall();
  assert.equal(emitter.listenerCount("SIGTERM"), 0);
  assert.equal(emitter.listenerCount("SIGINT"), 0);
});
