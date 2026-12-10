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
