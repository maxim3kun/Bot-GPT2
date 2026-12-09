import test from "node:test";
import assert from "node:assert/strict";
import { selectVoice, handleBotVoiceSelection, getBotVoice, getBotTtsProvider, setBotTtsProvider, personaVoiceSelection } from "../src/discord/voice-settings.js";
import { DEFAULT_VOICE, PiperSynthesizer, PROJECT_ROOT } from "../src/discord/piper-tts.js";
import { f } from "./fixtures/voice-settings.js";
import type { Message } from "discord.js";
import { resolve } from "node:path";

const originalElevenLabsKey = process.env.ELEVENLABS_API_KEY;
const originalElevenLabsVoiceId = process.env.ELEVENLABS_VOICE_ID;
test.before(() => {
  delete process.env.ELEVENLABS_API_KEY;
  delete process.env.ELEVENLABS_VOICE_ID;
});
test.after(() => {
  if (originalElevenLabsKey === undefined) delete process.env.ELEVENLABS_API_KEY;
  else process.env.ELEVENLABS_API_KEY = originalElevenLabsKey;
  if (originalElevenLabsVoiceId === undefined) delete process.env.ELEVENLABS_VOICE_ID;
  else process.env.ELEVENLABS_VOICE_ID = originalElevenLabsVoiceId;
});

function fixture(userId = "owner") {
  const replies: any[] = [], updates: any[] = [], handlers = new Map<string, any>();
  const sent = {
    edit: async (payload: any) => { updates.push(payload); },
    createMessageComponentCollector: () => ({ on: (event: string, handler: any) => { handlers.set(event, handler); } }),
  };
  const message = {
    guildId: "guild", author: { id: userId },
    guild: { members: { fetch: async () => ({ permissions: { has: () => f.admin } }) } },
    reply: async (payload: any) => { replies.push(payload); return sent; },
  } as unknown as Message;
  return { message, replies, updates, handlers };
}

test("Bot always uses masculine Gilles and only server managers can confirm its setting", async () => {
  const x = fixture();
  f.guilds.guild = { ttsVoiceId: "siwis" };
  assert.equal(await getBotVoice("guild"), DEFAULT_VOICE);
  f.admin = false;
  await handleBotVoiceSelection(x.message, "gilles");
  assert.match(x.replies.pop(), /permission/);
  assert.equal(f.writes, 0);
  f.admin = true;
  await handleBotVoiceSelection(x.message, "gilles");
  assert.match(x.replies.pop(), /confirmée/);
  assert.equal(await getBotVoice("guild"), "gilles");
  f.fail = true;
  await handleBotVoiceSelection(x.message, "gilles");
  assert.match(x.replies.pop(), /MongoDB/);
  assert.equal(await getBotVoice("guild"), "gilles");
  f.fail = false;
  const writesBeforeSiuvis = f.writes;
  await handleBotVoiceSelection(x.message, "siwis");
  assert.match(x.replies.pop(), /réservée aux personas/);
  assert.equal(f.writes, writesBeforeSiuvis);
  await handleBotVoiceSelection(x.message, "unknown");
  assert.match(x.replies.pop(), /inconnue/);
  assert.equal(await getBotVoice("guild"), "gilles");
  await handleBotVoiceSelection(x.message, "default");
  assert.equal(await getBotVoice("guild"), "gilles");
});

test("Voice status explains French and other-language fallback providers", async () => {
  const x = fixture();
  await handleBotVoiceSelection(x.message, "status");
  const payload = x.replies.at(-1);
  assert.match(payload.embeds[0].toJSON().description, /Gilles, voix masculine locale/);
  assert.match(payload.embeds[0].toJSON().description, /Google TTS/);
  assert.match(payload.embeds[0].toJSON().description, /Autres langues prises en charge/);
  assert.match(payload.embeds[0].toJSON().description, /Personas/);
  assert.equal(payload.allowedMentions.parse.length, 0);
});

test("Persona voices are owner-only, isolated and resettable without changing memories or bot settings", async () => {
  const x = fixture();
  await selectVoice(x.message, personaVoiceSelection(x.message, f.personas.azumi), "gilles");
  assert.equal(f.personas.azumi.ttsVoiceId, "gilles");
  assert.equal(f.personas.azumi.profile, "Keep this profile");
  assert.equal(f.personas.other.ttsVoiceId, "siwis");
  assert.equal(await getBotVoice("guild"), "gilles");
  const attacker = fixture("intruder");
  await selectVoice(attacker.message, personaVoiceSelection(attacker.message, f.personas.azumi), "siwis");
  assert.match(attacker.replies.pop(), /permission/);
  assert.equal(f.personas.azumi.ttsVoiceId, "gilles");
  // Ownership is rechecked by the write itself, not just by menu rendering.
  await assert.rejects(personaVoiceSelection(attacker.message, f.personas.azumi).save("siwis"), /denied/);
  await selectVoice(x.message, personaVoiceSelection(x.message, f.personas.azumi), "default");
  assert.equal(f.personas.azumi.ttsVoiceId, undefined);
});

test("Legacy voice list is now a read-only status without a voice-selection menu", async () => {
  const x = fixture();
  await handleBotVoiceSelection(x.message);
  const payload = x.replies[0];
  assert.match(payload.embeds[0].toJSON().title, /MaximeGPT/);
  assert.match(payload.embeds[0].toJSON().description, /Gilles, voix masculine locale/);
  assert.equal(payload.components, undefined);
});

test("Voice status names ElevenLabs as primary and Gilles as the automatic fallback", async () => {
  const key = process.env.ELEVENLABS_API_KEY;
  const voiceId = process.env.ELEVENLABS_VOICE_ID;
  process.env.ELEVENLABS_API_KEY = "test-secret";
  process.env.ELEVENLABS_VOICE_ID = "test-voice";
  try {
    const x = fixture();
    await handleBotVoiceSelection(x.message, "status");
    const description = x.replies.at(-1).embeds[0].toJSON().description;
    assert.match(description, /voix clonée ElevenLabs/);
    assert.match(description, /ta voix clonée; Google TTS prend le relais/);
  } finally {
    if (key === undefined) delete process.env.ELEVENLABS_API_KEY;
    else process.env.ELEVENLABS_API_KEY = key;
    if (voiceId === undefined) delete process.env.ELEVENLABS_VOICE_ID;
    else process.env.ELEVENLABS_VOICE_ID = voiceId;
  }
});

test("Owner voice setting can choose cloned or local speech per server", async () => {
  const key = process.env.ELEVENLABS_API_KEY;
  const voiceId = process.env.ELEVENLABS_VOICE_ID;
  process.env.ELEVENLABS_API_KEY = "test-secret";
  process.env.ELEVENLABS_VOICE_ID = "test-voice";
  try {
    f.guilds.voiceTest = {};
    assert.equal(await getBotTtsProvider("voiceTest"), "elevenlabs");
    await setBotTtsProvider("voiceTest", "gilles");
    assert.equal(await getBotTtsProvider("voiceTest"), "gilles");
    await setBotTtsProvider("voiceTest", "elevenlabs");
    assert.equal(await getBotTtsProvider("voiceTest"), "elevenlabs");
    await setBotTtsProvider("voiceTest", "default");
    assert.equal(await getBotTtsProvider("voiceTest"), "elevenlabs");
    f.fail = true;
    assert.equal(await getBotTtsProvider("voiceTest"), "gilles");
  } finally {
    f.fail = false;
    delete f.guilds.voiceTest;
    if (key === undefined) delete process.env.ELEVENLABS_API_KEY;
    else process.env.ELEVENLABS_API_KEY = key;
    if (voiceId === undefined) delete process.env.ELEVENLABS_VOICE_ID;
    else process.env.ELEVENLABS_VOICE_ID = voiceId;
  }
});

test("Piper validates voices, bounds the queue and produces real WAV through its worker", async () => {
  const worker = new PiperSynthesizer();
  try {
    await assert.rejects(worker.synthesize("Bonjour", "../../model"), /Invalid/);
    const requests = Array.from({ length: 4 }, () => worker.synthesize("Bonjour, voici la voix locale.", "siwis"));
    await assert.rejects(worker.synthesize("Bonjour", "siwis"), /queue is full/);
    for (const audio of await Promise.all(requests)) {
      assert.equal(audio.toString("ascii", 0, 4), "RIFF");
      assert.ok(audio.length > 1000);
    }
  } finally { worker.stop(); }
  const unavailable = new PiperSynthesizer(resolve(PROJECT_ROOT, "scripts/does-not-exist.py"), 3000, 10);
  try { await assert.rejects(unavailable.synthesize("Bonjour", "siwis"), /stopped|unavailable/); }
  finally { unavailable.stop(); }
});
