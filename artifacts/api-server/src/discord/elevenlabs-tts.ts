import { recordUsage } from "../lib/bot-stats.js";

const ELEVENLABS_ENDPOINT = "https://api.elevenlabs.io/v1/text-to-speech";
const ELEVENLABS_MODEL = "eleven_multilingual_v2";
const MAX_SPEECH_TEXT_LENGTH = 3_000;
const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
const MULTILINGUAL_LANGUAGE_CODES = new Set(["en", "fr", "es", "de", "pt", "it", "ja", "nl", "ru", "pl", "tr"]);

export interface ElevenLabsConfig {
  apiKey?: string;
  voiceId?: string;
}

export interface ElevenLabsTtsDependencies {
  config?: ElevenLabsConfig;
  fetcher?: typeof fetch;
}

export function getElevenLabsConfig(): ElevenLabsConfig {
  return {
    apiKey: process.env.ELEVENLABS_API_KEY?.trim(),
    voiceId: process.env.ELEVENLABS_VOICE_ID?.trim(),
  };
}

export function isElevenLabsConfigured(config = getElevenLabsConfig()): boolean {
  return Boolean(config.apiKey && config.voiceId);
}

export function supportsElevenLabsLanguage(language: string): boolean {
  const code = /^([a-z]{2})(?:[-_]|$)/i.exec(language.trim())?.[1]?.toLowerCase();
  return !!code && MULTILINGUAL_LANGUAGE_CODES.has(code);
}

/** Stable cache identity without exposing the API key. */
export function getElevenLabsCacheIdentity(config = getElevenLabsConfig()): string | null {
  const apiKey = config.apiKey?.trim();
  const voiceId = config.voiceId?.trim();
  return apiKey && voiceId ? `${ELEVENLABS_MODEL}:${voiceId}` : null;
}

export async function synthesizeElevenLabs(
  text: string,
  dependencies: ElevenLabsTtsDependencies = {},
): Promise<Buffer> {
  const config = dependencies.config ?? getElevenLabsConfig();
  const apiKey = config.apiKey?.trim();
  const voiceId = config.voiceId?.trim();
  if (!apiKey || !voiceId) throw new Error("ElevenLabs is not configured");
  if (!text.trim() || text.length > MAX_SPEECH_TEXT_LENGTH) throw new Error("Invalid ElevenLabs speech request");

  const url = `${ELEVENLABS_ENDPOINT}/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`;
  const response = await (dependencies.fetcher ?? fetch)(url, {
    method: "POST",
    headers: {
      "xi-api-key": apiKey,
      "Content-Type": "application/json",
      Accept: "audio/mpeg",
    },
    body: JSON.stringify({
      text,
      model_id: ELEVENLABS_MODEL,
    }),
    signal: AbortSignal.timeout(20_000),
  });

  if (!response.ok) throw new Error(`ElevenLabs TTS HTTP ${response.status}`);
  const contentType = response.headers.get("content-type")?.toLowerCase();
  if (contentType && !contentType.startsWith("audio/") && !contentType.includes("application/octet-stream")) {
    throw new Error("ElevenLabs returned a non-audio response");
  }

  const audio = Buffer.from(await response.arrayBuffer());
  if (!audio.length || audio.length > MAX_AUDIO_BYTES) throw new Error("Invalid ElevenLabs audio response");
  recordUsage("elevenlabs", text.length);
  return audio;
}
