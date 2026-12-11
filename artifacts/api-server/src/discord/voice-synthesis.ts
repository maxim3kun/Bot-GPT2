// Synthèse vocale : Google Translate TTS, ElevenLabs (avec cache de salutations) et Piper local.
import { logger } from "../lib/logger";
import { recordUsage } from "../lib/bot-stats.js";
import { downloadBoundedBuffer } from "../lib/http-fetch.js";
import { piper, DEFAULT_VOICE } from "./piper-tts.js";
import { getElevenLabsCacheIdentity, isElevenLabsConfigured, supportsElevenLabsLanguage, synthesizeElevenLabs } from "./elevenlabs-tts.js";
import { reduceClonedVoiceAirNoise } from "./voice-audio-processing.js";
import { recordModuleSuccess, recordModuleFailureState } from "./module-technician.js";
import { frenchMultiplicationSpeech } from "./ai-calculator.js";
import {
  getCachedFrenchVoiceGreeting,
  matchFrenchVoiceGreeting,
} from "./voice-greeting-cache.js";

// ── Google Translate TTS ──────────────────────────────────────────────────────

async function fetchTtsChunk(text: string, lang: string): Promise<Buffer> {
  const url =
    `https://translate.google.com/translate_tts?ie=UTF-8` +
    `&q=${encodeURIComponent(text)}&tl=${lang}&client=tw-ob`;
  try {
    const audio = await downloadBoundedBuffer(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36",
        Referer: "https://translate.google.com/",
      },
      timeoutMs: 15_000,
      maxBytes: 5 * 1024 * 1024,
    });
    // Unofficial endpoint: count successful chunks (calls + chars) so the
    // owner sees fallback volume before Google starts rate-limiting.
    recordUsage("google-tts", text.length);
    return audio;
  } catch (err) {
    throw new Error(`Google TTS failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function textToSpeech(text: string, lang = "en"): Promise<Buffer> {
  const MAX = 200;
  const chunks: string[] = [];
  let rem = text.trim();
  while (rem.length > 0) {
    if (rem.length <= MAX) { chunks.push(rem); break; }
    const slice = rem.slice(0, MAX);
    const cut = Math.max(
      slice.lastIndexOf(". "), slice.lastIndexOf("? "),
      slice.lastIndexOf("! "), slice.lastIndexOf(", "),
    );
    const end = cut > 0 ? cut + 1 : MAX;
    chunks.push(rem.slice(0, end).trim());
    rem = rem.slice(end).trim();
  }
  const buffers = await Promise.all(chunks.map((c) => fetchTtsChunk(c, lang)));
  return Buffer.concat(buffers);
}

export async function speechAudio(text: string, lang: string, voice: string, useElevenLabs = true): Promise<Buffer> {
  const isFrench = /^fr(?:[-_]|$)/i.test(lang);
  if (isFrench) text = frenchMultiplicationSpeech(text);
  const generateElevenLabsAudio = async (spokenText: string): Promise<Buffer> => {
    const generatedAudio = await synthesizeElevenLabs(spokenText);
    if (!isFrench) return generatedAudio;
    try {
      return await reduceClonedVoiceAirNoise(generatedAudio);
    } catch (error) {
      logger.warn(
        { errorName: error instanceof Error ? error.name : "Error" },
        "Local cleanup unavailable; keeping original cloned voice audio",
      );
      return generatedAudio;
    }
  };
  if (useElevenLabs && isElevenLabsConfigured() && supportsElevenLabsLanguage(lang)) {
    try {
      const greeting = isFrench ? matchFrenchVoiceGreeting(text) : null;
      const cacheIdentity = getElevenLabsCacheIdentity();
      const audio = greeting && cacheIdentity
        ? await getCachedFrenchVoiceGreeting(greeting, cacheIdentity, generateElevenLabsAudio)
        : await generateElevenLabsAudio(text);
      recordModuleSuccess("feature:elevenlabs");
      return audio;
    } catch (error) {
      recordModuleFailureState("feature:elevenlabs", new Error("ElevenLabs multilingual synthesis failed"));
      logger.warn(
        { errorName: error instanceof Error ? error.name : "Error" },
        "ElevenLabs voice unavailable; using the language fallback",
      );
    }
  }
  if (!isFrench) return textToSpeech(text, lang);
  try {
    const audio = await piper.synthesize(text, voice);
    recordModuleSuccess("feature:piper");
    return audio;
  }
  catch (error) {
    recordModuleFailureState("feature:piper", new Error("Local Piper synthesis failed"));
    logger.warn({ errorName: error instanceof Error ? error.name : "Error" }, "Local French voice failed");
    if (voice !== DEFAULT_VOICE) {
      try {
        const audio = await piper.synthesize(text, DEFAULT_VOICE);
        recordModuleSuccess("feature:piper");
        return audio;
      } catch (fallbackError) {
        recordModuleFailureState("feature:piper", new Error("Local Piper synthesis failed"));
        logger.error({ errorName: fallbackError instanceof Error ? fallbackError.name : "Error" }, "Masculine French voice retry failed");
      }
    }
    // Google Translate TTS uses a feminine French voice. Do not silently ignore
    // the user's explicit request for a masculine default voice.
    throw new Error("Local masculine French voice unavailable");
  }
}
