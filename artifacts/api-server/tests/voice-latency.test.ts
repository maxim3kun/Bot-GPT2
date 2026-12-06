import assert from "node:assert/strict";
import test from "node:test";
import { calculateVoiceLatencyPercentiles } from "../src/lib/voice-latency.js";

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
