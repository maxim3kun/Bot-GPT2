import { leadingVoiceWakeWord, voiceWakeWordMatch } from "./voice-audio-policy.js";

export interface WhisperVerboseSegment {
  text?: unknown;
  avg_logprob?: unknown;
  no_speech_prob?: unknown;
  compression_ratio?: unknown;
}

export interface WhisperVerboseResponse {
  text?: unknown;
  segments?: unknown;
}

export function voiceWhisperPrompt(language: string): string {
  return /^fr(?:[-_]|$)/i.test(language) ? "MaximeGPT, Maxime Duquette." : "MaximeGPT.";
}

const NO_SPEECH_THRESHOLD = 0.6;
const LOW_LOG_PROB_THRESHOLD = -1;
const COMPRESSION_RATIO_THRESHOLD = 2.4;

function isUnreliableSegment(segment: WhisperVerboseSegment): boolean {
  const noSpeech = typeof segment.no_speech_prob === "number" ? segment.no_speech_prob : null;
  const logProbability = typeof segment.avg_logprob === "number" ? segment.avg_logprob : null;
  const compression = typeof segment.compression_ratio === "number" ? segment.compression_ratio : null;
  return (noSpeech !== null && logProbability !== null
      && noSpeech > NO_SPEECH_THRESHOLD && logProbability < LOW_LOG_PROB_THRESHOLD)
    || (compression !== null && compression > COMPRESSION_RATIO_THRESHOLD);
}

function normalizeTranscript(text: string): string {
  return text
    .replace(/\s+([,.;!?])/gu, "$1")
    .replace(/\s+/gu, " ")
    .trim();
}

/**
 * Return a transcript only when Whisper produced usable speech segments.
 * Its standard no-speech/log-probability and compression signals help reject
 * hallucinations from silence, room noise, and tiny fragments.
 */
export function parseWhisperVerboseTranscript(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const response = value as WhisperVerboseResponse;
  const fullText = typeof response.text === "string" ? normalizeTranscript(response.text) : "";
  if (!Array.isArray(response.segments) || response.segments.length === 0) return fullText || null;

  const segments = response.segments.filter(
    (segment): segment is WhisperVerboseSegment => Boolean(segment) && typeof segment === "object",
  );
  if (segments.length === 0) return fullText || null;

  const unreliableSegments = segments.filter(isUnreliableSegment);
  const hasUnclearSpeech = unreliableSegments.some((segment) => {
    if (typeof segment.text !== "string") return true;
    const wakeWord = leadingVoiceWakeWord(segment.text);
    if (!wakeWord) return true;
    const remainder = segment.text.slice(segment.text.indexOf(wakeWord) + wakeWord.length);
    return remainder.replace(/[\s,;:.!?-]/gu, "").length > 0;
  });
  if (hasUnclearSpeech) return null;

  const usableSegments = segments.filter((segment) =>
    !isUnreliableSegment(segment)
    && typeof segment.text === "string"
    && segment.text.trim().length > 0,
  );
  if (usableSegments.length === 0) return null;
  if (usableSegments.length === segments.length) return fullText || null;

  const text = usableSegments
    .map((segment) => (segment.text as string).trim())
    .join(" ");
  const normalizedText = normalizeTranscript(text);
  const leadingWakeWord = leadingVoiceWakeWord(fullText);
  if (leadingWakeWord && !voiceWakeWordMatch(normalizedText)) {
    return normalizeTranscript(`${leadingWakeWord} ${normalizedText}`) || null;
  }
  return normalizedText || null;
}
