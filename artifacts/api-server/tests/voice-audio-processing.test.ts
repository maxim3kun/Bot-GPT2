import assert from "node:assert/strict";
import test from "node:test";
import { createVoiceActivationChime } from "../src/discord/voice-audio-policy.js";
import {
  createVoiceAmbienceLoop,
  VOICE_AMBIENCE_CHANNELS,
  VOICE_AMBIENCE_SAMPLE_RATE,
  VOICE_AMBIENCE_SECONDS,
  loopVoiceAmbience,
} from "../src/discord/voice-ambience.js";
import { reduceClonedVoiceAirNoise } from "../src/discord/voice-audio-processing.js";

test("cloned-voice cleanup returns playable WAV and accepts no external service", async () => {
  const cleaned = await reduceClonedVoiceAirNoise(createVoiceActivationChime());
  assert.equal(cleaned.toString("ascii", 0, 4), "RIFF");
  assert.equal(cleaned.toString("ascii", 8, 12), "WAVE");
  assert.ok(cleaned.length > 44);
});

test("ambient pad is quiet, stereo, seamless and looped locally", async () => {
  const pcm = createVoiceAmbienceLoop();
  const bytesPerFrame = VOICE_AMBIENCE_CHANNELS * 2;
  assert.equal(pcm.length, VOICE_AMBIENCE_SAMPLE_RATE * VOICE_AMBIENCE_SECONDS * bytesPerFrame);

  let peak = 0;
  for (let offset = 0; offset < pcm.length; offset += 2) {
    peak = Math.max(peak, Math.abs(pcm.readInt16LE(offset)));
  }
  assert.ok(peak > 100 && peak < 600, `expected quiet pad peak, got ${peak}`);

  for (let channel = 0; channel < VOICE_AMBIENCE_CHANNELS; channel++) {
    const first = pcm.readInt16LE(channel * 2);
    const last = pcm.readInt16LE(pcm.length - bytesPerFrame + channel * 2);
    assert.ok(Math.abs(first - last) <= 10, "loop boundary should not click");
  }

  const loop = loopVoiceAmbience(pcm);
  assert.equal((await loop.next()).value, pcm);
  assert.equal((await loop.next()).value, pcm);
  await loop.return(undefined);
});
