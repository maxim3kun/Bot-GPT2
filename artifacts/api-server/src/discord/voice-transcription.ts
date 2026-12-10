// Transcription vocale : conversion PCM → WAV, Groq Whisper et filtre anti-hallucinations.
import { logger } from "../lib/logger";
import { incrementGroqCalls } from "../lib/bot-stats.js";
import { parseWhisperVerboseTranscript, voiceWhisperPrompt } from "./voice-transcription-policy.js";

// ── PCM → WAV helper ──────────────────────────────────────────────────────────

export function pcmToWav(pcm: Buffer, sampleRate = 48000, channels = 2, bitDepth = 16): Buffer {
  const byteRate = sampleRate * channels * (bitDepth / 8);
  const blockAlign = channels * (bitDepth / 8);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitDepth, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

// ── Groq Whisper STT ──────────────────────────────────────────────────────────

const VOICE_TRANSCRIPTION_TIMEOUT_MS = 20_000;

function voiceTranscriptionSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(VOICE_TRANSCRIPTION_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export async function transcribeGroq(
  wav: Buffer,
  groqKey: string,
  language: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const body = new FormData();
  body.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "speech.wav");
  body.append("model", "whisper-large-v3-turbo");
  body.append("language", language);
  body.append("prompt", voiceWhisperPrompt(language));
  body.append("temperature", "0");
  body.append("response_format", "verbose_json");

  const res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${groqKey}` },
    body,
    signal: voiceTranscriptionSignal(signal),
  });

  if (!res.ok) {
    logger.warn({ status: res.status }, "Groq STT error");
    return null;
  }
  incrementGroqCalls();

  try {
    return parseWhisperVerboseTranscript(await res.json());
  } catch {
    logger.warn({ status: res.status }, "Groq STT returned an invalid response");
    return null;
  }
}

const PUBLIC_LIVE_AUDIO_EXTENSIONS: Record<string, string> = {
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/mp4": "mp4",
  "audio/m4a": "m4a",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
};

export async function transcribePublicLiveAudio(
  audio: Buffer,
  mimeType: string,
  signal?: AbortSignal,
): Promise<string> {
  const groqKey = process.env.GROQ_API_KEY?.trim();
  const extension = PUBLIC_LIVE_AUDIO_EXTENSIONS[mimeType];
  if (!groqKey || !extension || audio.length === 0 || audio.length > 1_500_000) {
    throw new Error("invalid_live_audio");
  }
  const body = new FormData();
  body.append("file", new Blob([new Uint8Array(audio)], { type: mimeType }), `speech.${extension}`);
  body.append("model", "whisper-large-v3-turbo");
  body.append("response_format", "text");
  const response = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${groqKey}` },
    body,
    signal: voiceTranscriptionSignal(signal),
  });
  if (!response.ok) {
    logger.warn({ status: response.status }, "Groq public live transcription failed");
    throw new Error("live_transcription_failed");
  }
  incrementGroqCalls();
  return (await response.text()).trim().slice(0, 1_600);
}

// ── Whisper hallucination denylist ────────────────────────────────────────────
// Whisper reliably outputs these phrases on near-silence or very short audio.
// We drop any transcript that matches (case-insensitive, after trimming punctuation).
const HALLUCINATION_DENYLIST = [
  /^thank you\.?$/i,
  /^thanks\.?$/i,
  /^thanks for watching\.?$/i,
  /^you\.?$/i,
  /^\.\.\.$/,
  /^bye\.?$/i,
  /^goodbye\.?$/i,
  /^see you\.?$/i,
  /^okay\.?$/i,
  /^ok\.?$/i,
  /^yes\.?$/i,
  /^no\.?$/i,
  /^um\.?$/i,
  /^uh\.?$/i,
  /^hmm\.?$/i,
  /^subscribe\.?$/i,
];

export function isHallucination(text: string): boolean {
  const t = text.trim();
  return HALLUCINATION_DENYLIST.some((re) => re.test(t));
}
