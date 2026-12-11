import assert from "node:assert/strict";
import test from "node:test";
import { calculateVoiceLatencyPercentiles, createFirstAudibleLatencyRecorder } from "../src/lib/voice-latency.js";

test("Voice latency percentiles use nearest-rank p50 and p95", () => {
  assert.deepEqual(calculateVoiceLatencyPercentiles([100, 10, 30, 20, 40, 50, 60, 70, 80, 90]), {
    p50Ms: 50,
    p95Ms: 100,
  });
});

test("Voice latency percentiles ignore invalid samples and handle empty input", () => {
  assert.deepEqual(calculateVoiceLatencyPercentiles([20, Number.NaN, 10]), {
    p50Ms: 10,
    p95Ms: 20,
  });
  assert.equal(calculateVoiceLatencyPercentiles([Number.NaN]), null);
  assert.equal(calculateVoiceLatencyPercentiles([]), null);
});

test("First-audible latency is recorded once from the end-of-speech timestamp", () => {
  const events: Array<{ stage: string; durationMs: number }> = [];
  let now = 1_250;
  const recordFirstAudible = createFirstAudibleLatencyRecorder(
    1_000,
    () => now,
    (stage, durationMs) => events.push({ stage, durationMs }),
  );

  assert.equal(recordFirstAudible(), true);
  now = 2_000;
  assert.equal(recordFirstAudible(), false);
  assert.deepEqual(events, [{ stage: "first_response", durationMs: 250 }]);
});

import { formatVoiceLatencySummaryFr, getVoiceLatencySummary, recordVoiceLatency } from "../src/lib/voice-latency.js";

test("Voice latency summary omits unmeasured stages and formats compactly", () => {
  assert.equal(formatVoiceLatencySummaryFr([]), null);
  recordVoiceLatency("generation", 800);
  recordVoiceLatency("generation", 1_200);
  const summary = getVoiceLatencySummary();
  const generation = summary.find((item) => item.stage === "generation");
  assert.ok(generation);
  assert.equal(generation.samples, 2);
  assert.match(formatVoiceLatencySummaryFr(summary) ?? "", /IA p50/);
});
