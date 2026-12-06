import assert from "node:assert/strict";
import test from "node:test";
import { createVoiceActivationChime } from "../src/discord/voice-audio-policy.js";
import { reduceClonedVoiceAirNoise } from "../src/discord/voice-audio-processing.js";

test("cloned-voice cleanup returns playable WAV and accepts no external service", async () => {
  const cleaned = await reduceClonedVoiceAirNoise(createVoiceActivationChime());
  assert.equal(cleaned.toString("ascii", 0, 4), "RIFF");
  assert.equal(cleaned.toString("ascii", 8, 12), "WAVE");
  assert.ok(cleaned.length > 44);
});
