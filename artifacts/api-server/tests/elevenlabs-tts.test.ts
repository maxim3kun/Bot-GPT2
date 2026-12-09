import test from "node:test";
import assert from "node:assert/strict";
import {
  isElevenLabsConfigured,
  getElevenLabsCacheIdentity,
  supportsElevenLabsLanguage,
  synthesizeElevenLabs,
} from "../src/discord/elevenlabs-tts.js";

test("ElevenLabs is enabled only when both the key and voice ID are present", () => {
  assert.equal(isElevenLabsConfigured({ apiKey: "key", voiceId: "voice" }), true);
  assert.equal(getElevenLabsCacheIdentity({ apiKey: "key", voiceId: "voice" }), "eleven_multilingual_v2:voice");
  assert.equal(isElevenLabsConfigured({ apiKey: "key" }), false);
  assert.equal(getElevenLabsCacheIdentity({ apiKey: "key" }), null);
  assert.equal(isElevenLabsConfigured({ voiceId: "voice" }), false);
});

test("ElevenLabs multilingual support matches the bot's configured languages", () => {
  assert.equal(supportsElevenLabsLanguage("en"), true);
  assert.equal(supportsElevenLabsLanguage("ja-JP"), true);
  assert.equal(supportsElevenLabsLanguage("fr_CA"), true);
  assert.equal(supportsElevenLabsLanguage("zh"), false);
  assert.equal(supportsElevenLabsLanguage(""), false);
});

test("Multilingual voice synthesis sends the cloned voice ID and returns audio bytes", async () => {
  let requestUrl = "";
  let requestInit: RequestInit | undefined;
  const audio = Buffer.from([0x49, 0x44, 0x33, 0x04]);
  const fetcher: typeof fetch = async (input, init) => {
    requestUrl = String(input);
    requestInit = init;
    return new Response(audio, { status: 200, headers: { "content-type": "audio/mpeg" } });
  };

  const result = await synthesizeElevenLabs("こんにちは、マキシム。", {
    config: { apiKey: "test-secret", voiceId: "voice-test-id" },
    fetcher,
  });
  assert.equal(result.toString("hex"), audio.toString("hex"));
  assert.equal(requestUrl, "https://api.elevenlabs.io/v1/text-to-speech/voice-test-id?output_format=mp3_44100_128");
  assert.equal(new Headers(requestInit?.headers).get("xi-api-key"), "test-secret");
  assert.deepEqual(JSON.parse(String(requestInit?.body)), {
    text: "こんにちは、マキシム。",
    model_id: "eleven_multilingual_v2",
  });
  assert.ok(requestInit?.signal instanceof AbortSignal);
});

test("Unavailable or invalid ElevenLabs responses fail safely for the voice fallback", async () => {
  await assert.rejects(
    synthesizeElevenLabs("Bonjour", {
      config: {},
      fetcher: async () => { throw new Error("must not fetch"); },
    }),
    /not configured/,
  );
  await assert.rejects(
    synthesizeElevenLabs("Bonjour", {
      config: { apiKey: "test-secret", voiceId: "voice-test-id" },
      fetcher: async () => new Response("unavailable", { status: 503 }),
    }),
    /HTTP 503/,
  );
  await assert.rejects(
    synthesizeElevenLabs("Bonjour", {
      config: { apiKey: "test-secret", voiceId: "voice-test-id" },
      fetcher: async () => new Response("{\"error\":\"bad\"}", {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    }),
    /non-audio response/,
  );
});
