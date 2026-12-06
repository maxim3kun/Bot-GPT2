import assert from "node:assert/strict";
import test from "node:test";
import {
  createVoiceGreetingAudioCache,
  getRandomFrenchVoiceGreeting,
  matchFrenchVoiceGreeting,
  VOICE_GREETING_VARIANTS,
  type VoiceGreetingAudioStore,
} from "../src/discord/voice-greeting-cache.js";

function memoryStore() {
  const docs = new Map<string, { audioBase64: string; createdAt: Date; expiresAt: Date }>();
  const store: VoiceGreetingAudioStore = {
    async get(key) {
      return docs.get(key)?.audioBase64 ?? null;
    },
    async put(key, audioBase64, createdAt, expiresAt) {
      docs.set(key, { audioBase64, createdAt, expiresAt });
    },
  };
  return { docs, store };
}

test("The French voice greeting bank has ten fixed variants and rejects personal text", () => {
  assert.equal(VOICE_GREETING_VARIANTS.length, 10);
  assert.ok(matchFrenchVoiceGreeting(VOICE_GREETING_VARIANTS[0]!.text));
  assert.equal(matchFrenchVoiceGreeting("Bonjour Maxime, ton rendez-vous est à 15 h."), null);
  assert.equal(getRandomFrenchVoiceGreeting(() => 0).id, VOICE_GREETING_VARIANTS[0]!.id);
  assert.equal(getRandomFrenchVoiceGreeting(() => 0.999).id, VOICE_GREETING_VARIANTS[9]!.id);
});

test("A greeting is synthesized once, saved, and the remaining fixed clips warm in sequence", async () => {
  const { docs, store } = memoryStore();
  const cache = createVoiceGreetingAudioCache(() => store, () => 1_000);
  let generated = 0;
  const synthesize = async (text: string) => {
    generated++;
    return Buffer.from(`mp3:${text}`);
  };

  const first = await cache.getOrCreate(VOICE_GREETING_VARIANTS[0]!, "voice-a", synthesize);
  assert.equal(first.audio.toString(), "mp3:Bonjour ! Je suis là.");
  assert.equal(first.stored, true);
  await cache.warmAll("voice-a", synthesize);
  assert.equal(generated, 10);
  assert.equal(docs.size, 10);
  assert.ok([...docs.keys()].every((key) => /^[a-f0-9]{64}$/.test(key)));
  assert.ok([...docs.values()].every((doc) => doc.expiresAt.getTime() === 1_000 + 180 * 24 * 60 * 60 * 1_000));

  const replay = await cache.getOrCreate(VOICE_GREETING_VARIANTS[0]!, "voice-a", synthesize);
  assert.equal(replay.audio.toString(), first.audio.toString());
  await cache.warmAll("voice-a", synthesize);
  assert.equal(generated, 10, "cached greetings should not consume more synthesis credits");

  await cache.warmAll("voice-b", synthesize);
  assert.equal(generated, 20, "a different cloned voice needs its own audio clips");
});

test("Concurrent requests for the same greeting share one synthesis call", async () => {
  const { store } = memoryStore();
  const cache = createVoiceGreetingAudioCache(() => store);
  let generated = 0;
  const synthesize = async () => {
    generated++;
    await Promise.resolve();
    return Buffer.from("audio");
  };

  const [first, second] = await Promise.all([
    cache.getOrCreate(VOICE_GREETING_VARIANTS[2]!, "voice-a", synthesize),
    cache.getOrCreate(VOICE_GREETING_VARIANTS[2]!, "voice-a", synthesize),
  ]);
  assert.equal(first.audio.toString(), "audio");
  assert.equal(second.audio.toString(), "audio");
  assert.equal(generated, 1);
});

test("Without MongoDB, speech can proceed but the paid batch is not warmed", async () => {
  const cache = createVoiceGreetingAudioCache(() => null);
  let generated = 0;
  const synthesize = async () => {
    generated++;
    return Buffer.from("audio");
  };

  const result = await cache.getOrCreate(VOICE_GREETING_VARIANTS[0]!, "voice-a", synthesize);
  await cache.warmAll("voice-a", synthesize);
  assert.equal(result.stored, false);
  assert.equal(generated, 1);
});
