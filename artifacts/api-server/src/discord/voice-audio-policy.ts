export const RADIO_DUCK_VOLUME = 0.22;
function boundedEnvMs(name: string, fallback: number, min: number, max: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0
    ? Math.max(min, Math.min(max, Math.floor(parsed)))
    : fallback;
}

/** Silence before a spoken turn is sent to transcription (default 1000 ms).
 *  Lower feels snappier but can cut slow speakers; bounded 400–3000. */
export const VOICE_END_OF_SPEECH_MS = boundedEnvMs("VOICE_END_OF_SPEECH_MS", 1_000, 400, 3_000);
export const VOICE_FOLLOW_UP_WINDOW_MS = 2 * 60_000;

const VOICE_WAKE_WORD_PATTERN =
  /(?<![\p{Letter}\p{Number}])maxime?[\s,;:.!?-]*g[\s,;:.!?-]*p[\s,;:.!?-]*[td](?:[\s,;:.!?-]*4)?(?![\p{Letter}\p{Number}])/iu;
const VOICE_NAME_PATTERN =
  /(?<![\p{Letter}\p{Number}])(?:maxime?|massime)(?:[\s,;:.!?-]*(?:g[\s,;:.!?-]*p[\s,;:.!?-]*[td](?:[\s,;:.!?-]*4)?|duquette))?(?![\p{Letter}\p{Number}])/iu;
const QUESTION_START_PATTERN =
  /^(?:(?:est[\s-]ce\s+que|qu\s+est[\s-]ce\s+que|peux[\s-]tu|pourrais[\s-]tu|sais[\s-]tu|tu\s+peux|tu\s+pourrais|dis\s+moi|explique\s+moi|raconte\s+moi|aide\s+moi|donne\s+moi|cherche\s+moi|tell\s+me|help\s+me|show\s+me|find\s+me|où|quand|comment|pourquoi|qui|que|quoi|quel(?:le)?s?|combien|what|when|where|why|who|whom|whose|which|how|can\s+you|could\s+you|would\s+you|do\s+you|does\s+it|is\s+it|are\s+you|qué|cuándo|dónde|por\s+qué|quién|cuál(?:es)?|cómo|cuánto(?:s)?|puedes|sabes)\b)/iu;
const QUESTION_END_PATTERN =
  /\b(?:quoi|qui|où|quand|comment|pourquoi|lequel|laquelle|lesquels|lesquelles|combien|what|when|where|why|who|whom|whose|which|how|qué|cuándo|dónde|quién|cuál|cuáles|cómo|cuánto|cuántos|cuánta|cuántas)\s*[.!?؟]*$/iu;

export function isVoiceOperationalError(text: string): boolean {
  return /^\s*(?:⚠️|❌|⛔)/u.test(text)
    || /\b(?:n['’]a pas pu terminer la demande|n['’]a pas pu être terminée|une erreur m['’]empêche de répondre|je n['’]ai pas réussi à formuler une réponse|could not complete the request|something went wrong|couldn['’]t come up with a response)\b/iu.test(text);
}

function normalizeVoiceCommand(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase("fr")
    .replace(/[’']/g, " ")
    .replace(/[^\p{Letter}\p{Number}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export interface PreparedVoiceInput {
  transcript: string;
  wakeWordDetected: boolean;
  directlyAddressed: boolean;
  shouldProcess: boolean;
}

export function voiceWakeWordMatch(text: string): string | null {
  return text.match(VOICE_WAKE_WORD_PATTERN)?.[0] ?? null;
}

function isQuestionLike(text: string): boolean {
  return /[?؟]\s*$/u.test(text.trim()) || QUESTION_START_PATTERN.test(normalizeVoiceCommand(text));
}

export function isVoiceQuestion(text: string): boolean {
  const normalized = normalizeVoiceCommand(text);
  return isQuestionLike(text) || QUESTION_END_PATTERN.test(normalized);
}

function removeMatchedName(text: string, match: string): string {
  const index = text.toLocaleLowerCase("fr").indexOf(match.toLocaleLowerCase("fr"));
  if (index < 0) return text;
  const endingQuestion = text.match(/[?؟]\s*$/u)?.[0]?.trim() ?? "";
  const withoutName = `${text.slice(0, index)} ${text.slice(index + match.length)}`
    .replace(/\s+([,;:.!?])/gu, "$1")
    .replace(/([,;:])\s*([,;:])/gu, "$2")
    .replace(/^[\s,;:!?-]+|[\s,;:!?-]+$/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  return endingQuestion && withoutName ? `${withoutName}${endingQuestion}` : withoutName;
}

export function leadingVoiceWakeWord(text: string): string | null {
  const wakeWord = voiceWakeWordMatch(text);
  if (!wakeWord) return null;
  const prefix = text.slice(0, text.indexOf(wakeWord)).trim();
  return prefix === "" || /^(?:hey|hi|eh|salut|yo|dis|dit)[,;:.!?-]*$/iu.test(prefix) ? wakeWord : null;
}

function isVocativeQuestionName(text: string, match: string): boolean {
  const index = text.toLocaleLowerCase("fr").indexOf(match.toLocaleLowerCase("fr"));
  if (index < 0) return false;
  const prefix = text.slice(0, index).trim();
  const suffix = text.slice(index + match.length).trim();
  const greetingBeforeName = Boolean(prefix) && /^(?:hey|hi|eh|salut|yo|dis|dit)[,;:.!?-]*$/iu.test(prefix);
  const nameAtEnd = !suffix || /^[,;:.!?؟-]*$/u.test(suffix);
  const directRequestAfterName = /^[,;:.!?-]?\s*(?:tu\s+peux|peux[\s-]tu|tu\s+pourrais|pourrais[\s-]tu|dis[\s-]moi|explique[\s-]moi|aide[\s-]moi|donne[\s-]moi|cherche[\s-]moi|comment|combien|où|quand|pourquoi|what|when|where|why|who|how|can\s+you|could\s+you)\b/iu.test(suffix);
  return greetingBeforeName || nameAtEnd || (!prefix && directRequestAfterName);
}

export function prepareVoiceInput(text: string): PreparedVoiceInput {
  const leadingWakeWord = leadingVoiceWakeWord(text);
  const possibleQuestionName = !leadingWakeWord ? text.match(VOICE_NAME_PATTERN)?.[0] ?? null : null;
  const questionName = possibleQuestionName
    && isVocativeQuestionName(text, possibleQuestionName)
    && isQuestionLike(removeMatchedName(text, possibleQuestionName))
    ? possibleQuestionName
    : null;
  const wakeWord = leadingWakeWord ?? questionName;
  const wakeWordDetected = Boolean(wakeWord);
  const transcript = (leadingWakeWord
    ? text.slice(text.indexOf(leadingWakeWord) + leadingWakeWord.length)
    : questionName
      ? removeMatchedName(text, questionName)
      : text)
    .replace(/\s+([,;:.])/gu, "$1")
    .replace(/^[\s,;:!?-]+/gu, "")
    .replace(/[,;:]\s*[!?]+\s*$/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  const normalized = normalizeVoiceCommand(transcript);
  const directAddress = /^(?:(?:hey|hi|he|eh|salut|yo)\s+)?(?:bot|assistant)\b/.test(normalized);
  const directRequest = /^(?:tu peux|peux tu|tu pourrais|pourrais tu|tu sais|dis moi|explique moi|raconte moi|aide moi|donne moi|cherche moi|can you|could you|would you|will you|do you know|tell me|help me|explain|show me|find me|puedes|podrias|sabes|dime|explicame|ayudame|dame|kannst du|konntest du|weisst du|sag mir|erklar mir|hilf mir|puoi|potresti|sai|dimmi|aiutami|dammi|voce pode|podes|poderia|sabe|diga me|me diga)\b/.test(normalized);
  const directVoiceAction = /^(?:(?:lance|demarre|mets|cree|programme|start|set)\s+(?:moi\s+)?(?:un\s+)?(?:minuteur|timer)\b|(?:annule|supprime|arrete|cancel|delete)\b.{0,50}\b(?:minuteur|timer)\b|(?:envoie|envoyer|poste|publie|ecris|ecrire|send|post)\b.{0,70}\b(?:message|texte|annonce|mp|dm)\b|(?:rappelle(?:\s+moi)?|remind\s+me|ajoute\s+(?:dans|a)\s+(?:mon\s+)?agenda)\b)/.test(normalized);
  const directlyAddressed = wakeWordDetected || directAddress || directRequest || directVoiceAction;
  return {
    transcript,
    wakeWordDetected,
    directlyAddressed,
    shouldProcess: directlyAddressed,
  };
}

export function isVoiceConversationFollowUp(
  lastTurnAt: number | undefined,
  now = Date.now(),
): boolean {
  return lastTurnAt !== undefined
    && now >= lastTurnAt
    && now - lastTurnAt <= VOICE_FOLLOW_UP_WINDOW_MS;
}

export function isSpokenStopCommand(text: string): boolean {
  const normalized = normalizeVoiceCommand(text);
  return /^(?:stop|arrete|arrete toi|arrete de parler|tais toi|silence|coupe|coupe le son|stop ca|arrete ca|shut up|stop talking)$/.test(normalized);
}

export function spokenRadioStationCommand(
  text: string,
  stations: Array<{ key: string; name: string }>,
): string | null {
  const normalized = normalizeVoiceCommand(text);
  const action = /^(?:(?:mets?|mettez|mettre|lance(?:r)?|joue(?:r)?|ecoute(?:r)?|passe(?:r)?|change(?:r)? pour|put on|play|switch to)(?: moi)?|la radio|radio)\s+/;
  const stationPhrase = normalized
    .replace(action, "")
    .replace(/\s+(?:s il te plait|stp|merci)$/, "")
    .replace(/^la radio\s+/, "")
    .trim();
  if (!stationPhrase || stationPhrase === normalized) return null;

  const orderedStations = [...stations].sort((a, b) => b.name.length - a.name.length);
  const match = orderedStations.find(({ key, name }) => {
    const normalizedKey = normalizeVoiceCommand(key);
    const normalizedName = normalizeVoiceCommand(name);
    return stationPhrase === normalizedKey
      || stationPhrase === normalizedName
      || stationPhrase === `la ${normalizedName}`;
  });
  return match?.key ?? null;
}

export function sanitizeSpeechText(text: string): string {
  return text
    .replace(/(?:\*{1,2}|\[|\()\s*(?:sourit|sourire|rit|rire|rires|laughs?|smiles?|laughing)\s*(?:\*{1,2}|\]|\))/gi, " ")
    .replace(/https?:\/\/\S+/gi, " lien ")
    .replace(/<@!?[\d]+>|<#\d+>|<@&\d+>/g, " ")
    .replace(/\p{Extended_Pictographic}/gu, " ")
    .replace(/[\u200D\uFE0E\uFE0F]/g, "")
    .replace(/[*_`~#>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function buildRadioSpeechMixArgs(stationUrl: string, musicVolume = 1): string[] {
  const parsed = new URL(stationUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Radio speech mixing supports HTTP streams only");
  }
  const duckedVolume = Math.max(0, Math.min(2, musicVolume)) * RADIO_DUCK_VOLUME;
  return [
    "-hide_banner", "-loglevel", "error",
    "-rw_timeout", "8000000",
    "-i", parsed.href,
    "-i", "pipe:0",
    "-filter_complex",
    `[0:a]volume=${duckedVolume},aresample=48000,aformat=channel_layouts=stereo[music];[1:a]aresample=48000,aformat=channel_layouts=stereo[voice];[music][voice]amix=inputs=2:duration=shortest:dropout_transition=0:normalize=0[mix]`,
    "-map", "[mix]",
    "-f", "s16le", "-ar", "48000", "-ac", "2",
    "pipe:1",
  ];
}

export function createVoiceActivationChime(): Buffer {
  const sampleRate = 48_000;
  const durationSeconds = 0.27;
  const sampleCount = Math.floor(sampleRate * durationSeconds);
  const pcm = Buffer.alloc(sampleCount * 2);
  const notes = [
    { start: 0, end: 0.07, frequency: 392 },
    { start: 0.085, end: 0.155, frequency: 494 },
    { start: 0.17, end: 0.255, frequency: 587 },
  ];
  for (let index = 0; index < sampleCount; index++) {
    const time = index / sampleRate;
    const note = notes.find(({ start, end }) => time >= start && time < end);
    if (!note) continue;
    const progress = (time - note.start) / (note.end - note.start);
    const envelope = Math.min(1, progress * 16, (1 - progress) * 10);
    const value = Math.sin(2 * Math.PI * note.frequency * time) * envelope * 0.025;
    pcm.writeInt16LE(Math.round(value * 32_767), index * 2);
  }
  const header = Buffer.alloc(44);
  const channels = 1;
  const bitDepth = 16;
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * (bitDepth / 8), 28);
  header.writeUInt16LE(channels * (bitDepth / 8), 32);
  header.writeUInt16LE(bitDepth, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}
