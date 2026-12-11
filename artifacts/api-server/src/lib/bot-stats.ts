export interface BotStats {
  guildCount: number;
  startedAt: number;
  botTag: string;
  botAvatarUrl: string | null;
  botId: string;
}

const stats: BotStats = {
  guildCount: 0,
  startedAt: Date.now(),
  botTag: "Bot",
  botAvatarUrl: null,
  botId: "",
};

export function setBotStats(patch: Partial<BotStats>): void {
  Object.assign(stats, patch);
}

export function getBotStats(): Readonly<BotStats> {
  return stats;
}

export function getUptimeSeconds(): number {
  return Math.floor((Date.now() - stats.startedAt) / 1000);
}

// ── Provider usage counters (this process/session only) ─────────────────────
//
// Groq calls were already counted; ElevenLabs, Suno, image generation and
// Gemini were not, so the owner had no visibility on the paid/quota-limited
// providers between restarts. Counters only: nothing is blocked here.
// Optional alert thresholds (per session) are surfaced in !status and
// /api/stats; they never stop a request.

export type UsageProvider = "groq" | "gemini" | "elevenlabs" | "suno" | "images" | "google-tts" | "web-search" | "youtube" | "weather" | "nominatim" | "dictionary" | "open-food-facts" | "wikipedia";

export interface UsageSnapshot {
  groqCalls: number;
  geminiCalls: number;
  elevenLabsCalls: number;
  /** Characters sent to ElevenLabs TTS (its billing unit). */
  elevenLabsChars: number;
  sunoGenerations: number;
  imageGenerations: number;
  /** Google Translate TTS fallback calls (unofficial endpoint, rate-limited). */
  googleTtsCalls: number;
  googleTtsChars: number;
  /** DuckDuckGo web searches (free, but rate-limit-prone). */
  webSearches: number;
  /** Successful yt-dlp resolutions (info/search/stream start; bot-check risk). */
  youtubeResolutions: number;
  /** Successful weather-provider calls (MET Norway; cache hits excluded). */
  weatherCalls: number;
  /** Successful Nominatim geocoding calls (cache hits excluded; 1 req/s policy). */
  nominatimCalls: number;
  /** Successful Free Dictionary API calls (dictionaryapi.dev; 404/failures excluded). */
  dictionaryCalls: number;
  /** Successful Open Food Facts calls (barcode + search variants; failures excluded). */
  openFoodFactsCalls: number;
  /** Successful Wikipedia summary calls (GeoGuessr landmark images; failures excluded). */
  wikipediaCalls: number;
}

const usage: UsageSnapshot = {
  groqCalls: 0,
  geminiCalls: 0,
  elevenLabsCalls: 0,
  elevenLabsChars: 0,
  sunoGenerations: 0,
  imageGenerations: 0,
  googleTtsCalls: 0,
  googleTtsChars: 0,
  webSearches: 0,
  youtubeResolutions: 0,
  weatherCalls: 0,
  nominatimCalls: 0,
  dictionaryCalls: 0,
  openFoodFactsCalls: 0,
  wikipediaCalls: 0,
};

export type UsageRecorder = (delta: UsageSnapshot) => void;

let usageRecorder: UsageRecorder | null = null;

/**
 * Optional persistence hook (monthly Mongo totals, see usage-monthly.ts).
 * Kept as a callback so this module stays dependency-free for its many
 * importers; a throwing recorder must never break the provider call.
 */
export function setUsageRecorder(recorder: UsageRecorder | null): void {
  usageRecorder = recorder;
}

/** Record one successful provider use. `units` is characters for ElevenLabs. */
export function recordUsage(provider: UsageProvider, units = 1): void {
  const amount = Number.isFinite(units) && units > 0 ? Math.floor(units) : 1;
  const delta: UsageSnapshot = {
    groqCalls: 0, geminiCalls: 0, elevenLabsCalls: 0, elevenLabsChars: 0,
    sunoGenerations: 0, imageGenerations: 0, googleTtsCalls: 0,
    googleTtsChars: 0, webSearches: 0, youtubeResolutions: 0, weatherCalls: 0, nominatimCalls: 0, dictionaryCalls: 0, openFoodFactsCalls: 0, wikipediaCalls: 0,
  };
  switch (provider) {
    case "groq": usage.groqCalls += amount; delta.groqCalls = amount; break;
    case "gemini": usage.geminiCalls += amount; delta.geminiCalls = amount; break;
    case "elevenlabs":
      usage.elevenLabsCalls += 1;
      usage.elevenLabsChars += amount;
      delta.elevenLabsCalls = 1;
      delta.elevenLabsChars = amount;
      break;
    case "suno": usage.sunoGenerations += amount; delta.sunoGenerations = amount; break;
    case "images": usage.imageGenerations += amount; delta.imageGenerations = amount; break;
    case "google-tts":
      usage.googleTtsCalls += 1;
      usage.googleTtsChars += amount;
      delta.googleTtsCalls = 1;
      delta.googleTtsChars = amount;
      break;
    case "web-search": usage.webSearches += amount; delta.webSearches = amount; break;
    case "youtube": usage.youtubeResolutions += amount; delta.youtubeResolutions = amount; break;
    case "weather": usage.weatherCalls += amount; delta.weatherCalls = amount; break;
    case "nominatim": usage.nominatimCalls += amount; delta.nominatimCalls = amount; break;
    case "dictionary": usage.dictionaryCalls += amount; delta.dictionaryCalls = amount; break;
    case "open-food-facts": usage.openFoodFactsCalls += amount; delta.openFoodFactsCalls = amount; break;
    case "wikipedia": usage.wikipediaCalls += amount; delta.wikipediaCalls = amount; break;
  }
  try { usageRecorder?.(delta); } catch { /* counters only: never break callers */ }
}

/** Backwards-compatible Groq wrappers (existing call sites). */
export function incrementGroqCalls(): void { recordUsage("groq"); }
export function getGroqCallCount(): number { return usage.groqCalls; }

export function getUsageSnapshot(): UsageSnapshot {
  return { ...usage };
}

/** Test helper: counters are process-global, so suites reset them first. */
export function resetUsageCounters(): void {
  usage.groqCalls = 0;
  usage.geminiCalls = 0;
  usage.elevenLabsCalls = 0;
  usage.elevenLabsChars = 0;
  usage.sunoGenerations = 0;
  usage.imageGenerations = 0;
  usage.googleTtsCalls = 0;
  usage.googleTtsChars = 0;
  usage.webSearches = 0;
  usage.youtubeResolutions = 0;
  usage.weatherCalls = 0;
  usage.nominatimCalls = 0;
  usage.dictionaryCalls = 0;
  usage.openFoodFactsCalls = 0;
  usage.wikipediaCalls = 0;
}

export interface UsageThresholds {
  groqCalls: number;
  geminiCalls: number;
  elevenLabsChars: number;
  sunoGenerations: number;
  imageGenerations: number;
  googleTtsChars: number;
  webSearches: number;
  youtubeResolutions: number;
  weatherCalls: number;
  nominatimCalls: number;
  dictionaryCalls: number;
  openFoodFactsCalls: number;
  wikipediaCalls: number;
}

/** Prudent per-session defaults; override via USAGE_ALERT_* (0 disables). */
export const DEFAULT_USAGE_THRESHOLDS: UsageThresholds = {
  groqCalls: 5_000,
  geminiCalls: 1_000,
  elevenLabsChars: 50_000,
  sunoGenerations: 50,
  imageGenerations: 200,
  googleTtsChars: 50_000,
  webSearches: 500,
  youtubeResolutions: 2_000,
  weatherCalls: 500,
  nominatimCalls: 500,
  dictionaryCalls: 500,
  openFoodFactsCalls: 1_000,
  wikipediaCalls: 500,
};

function parseThreshold(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

export function usageThresholdsFromEnv(
  env: Record<string, string | undefined> = process.env,
): UsageThresholds {
  return {
    groqCalls: parseThreshold(env["USAGE_ALERT_GROQ_CALLS"], DEFAULT_USAGE_THRESHOLDS.groqCalls),
    geminiCalls: parseThreshold(env["USAGE_ALERT_GEMINI_CALLS"], DEFAULT_USAGE_THRESHOLDS.geminiCalls),
    elevenLabsChars: parseThreshold(env["USAGE_ALERT_ELEVENLABS_CHARS"], DEFAULT_USAGE_THRESHOLDS.elevenLabsChars),
    sunoGenerations: parseThreshold(env["USAGE_ALERT_SUNO_GENERATIONS"], DEFAULT_USAGE_THRESHOLDS.sunoGenerations),
    imageGenerations: parseThreshold(env["USAGE_ALERT_IMAGE_GENERATIONS"], DEFAULT_USAGE_THRESHOLDS.imageGenerations),
    googleTtsChars: parseThreshold(env["USAGE_ALERT_GOOGLE_TTS_CHARS"], DEFAULT_USAGE_THRESHOLDS.googleTtsChars),
    webSearches: parseThreshold(env["USAGE_ALERT_WEB_SEARCHES"], DEFAULT_USAGE_THRESHOLDS.webSearches),
    youtubeResolutions: parseThreshold(env["USAGE_ALERT_YOUTUBE_RESOLUTIONS"], DEFAULT_USAGE_THRESHOLDS.youtubeResolutions),
    weatherCalls: parseThreshold(env["USAGE_ALERT_WEATHER_CALLS"], DEFAULT_USAGE_THRESHOLDS.weatherCalls),
    nominatimCalls: parseThreshold(env["USAGE_ALERT_NOMINATIM_CALLS"], DEFAULT_USAGE_THRESHOLDS.nominatimCalls),
    dictionaryCalls: parseThreshold(env["USAGE_ALERT_DICTIONARY_CALLS"], DEFAULT_USAGE_THRESHOLDS.dictionaryCalls),
    openFoodFactsCalls: parseThreshold(env["USAGE_ALERT_OPEN_FOOD_FACTS_CALLS"], DEFAULT_USAGE_THRESHOLDS.openFoodFactsCalls),
    wikipediaCalls: parseThreshold(env["USAGE_ALERT_WIKIPEDIA_CALLS"], DEFAULT_USAGE_THRESHOLDS.wikipediaCalls),
  };
}

/** Labels of counters at/over their alert threshold (0 = disabled). */
export function exceededUsageThresholds(
  snapshot: UsageSnapshot = getUsageSnapshot(),
  thresholds: UsageThresholds = usageThresholdsFromEnv(),
): string[] {
  const exceeded: string[] = [];
  if (thresholds.groqCalls > 0 && snapshot.groqCalls >= thresholds.groqCalls) exceeded.push("Groq");
  if (thresholds.geminiCalls > 0 && snapshot.geminiCalls >= thresholds.geminiCalls) exceeded.push("Gemini");
  if (thresholds.elevenLabsChars > 0 && snapshot.elevenLabsChars >= thresholds.elevenLabsChars) exceeded.push("ElevenLabs");
  if (thresholds.sunoGenerations > 0 && snapshot.sunoGenerations >= thresholds.sunoGenerations) exceeded.push("Suno");
  if (thresholds.imageGenerations > 0 && snapshot.imageGenerations >= thresholds.imageGenerations) exceeded.push("Images");
  if (thresholds.googleTtsChars > 0 && snapshot.googleTtsChars >= thresholds.googleTtsChars) exceeded.push("Google TTS");
  if (thresholds.webSearches > 0 && snapshot.webSearches >= thresholds.webSearches) exceeded.push("Recherche web");
  if (thresholds.youtubeResolutions > 0 && snapshot.youtubeResolutions >= thresholds.youtubeResolutions) exceeded.push("YouTube");
  if (thresholds.weatherCalls > 0 && snapshot.weatherCalls >= thresholds.weatherCalls) exceeded.push("Météo");
  if (thresholds.nominatimCalls > 0 && snapshot.nominatimCalls >= thresholds.nominatimCalls) exceeded.push("Géocodage");
  if (thresholds.dictionaryCalls > 0 && snapshot.dictionaryCalls >= thresholds.dictionaryCalls) exceeded.push("Dictionnaire");
  if (thresholds.openFoodFactsCalls > 0 && snapshot.openFoodFactsCalls >= thresholds.openFoodFactsCalls) exceeded.push("Open Food Facts");
  if (thresholds.wikipediaCalls > 0 && snapshot.wikipediaCalls >= thresholds.wikipediaCalls) exceeded.push("Wikipédia");
  return exceeded;
}

// ── Monthly alert thresholds ────────────────────────────────────────────────
//
// Session thresholds reset on every restart, so a slow monthly drift on a
// paid provider stayed invisible. These apply to the persisted current-month
// totals (usage-monthly.ts); same rules: counters only, 0 disables, nothing
// is ever blocked. Defaults are ~10x the session ones, except ElevenLabs
// characters (100k/month is already well past small paid plans).

export const DEFAULT_MONTHLY_USAGE_THRESHOLDS: UsageThresholds = {
  groqCalls: 50_000,
  geminiCalls: 10_000,
  elevenLabsChars: 100_000,
  sunoGenerations: 500,
  imageGenerations: 2_000,
  googleTtsChars: 500_000,
  webSearches: 5_000,
  youtubeResolutions: 20_000,
  weatherCalls: 5_000,
  nominatimCalls: 5_000,
  dictionaryCalls: 5_000,
  openFoodFactsCalls: 10_000,
  wikipediaCalls: 5_000,
};

export function monthlyUsageThresholdsFromEnv(
  env: Record<string, string | undefined> = process.env,
): UsageThresholds {
  return {
    groqCalls: parseThreshold(env["USAGE_ALERT_MONTHLY_GROQ_CALLS"], DEFAULT_MONTHLY_USAGE_THRESHOLDS.groqCalls),
    geminiCalls: parseThreshold(env["USAGE_ALERT_MONTHLY_GEMINI_CALLS"], DEFAULT_MONTHLY_USAGE_THRESHOLDS.geminiCalls),
    elevenLabsChars: parseThreshold(env["USAGE_ALERT_MONTHLY_ELEVENLABS_CHARS"], DEFAULT_MONTHLY_USAGE_THRESHOLDS.elevenLabsChars),
    sunoGenerations: parseThreshold(env["USAGE_ALERT_MONTHLY_SUNO_GENERATIONS"], DEFAULT_MONTHLY_USAGE_THRESHOLDS.sunoGenerations),
    imageGenerations: parseThreshold(env["USAGE_ALERT_MONTHLY_IMAGE_GENERATIONS"], DEFAULT_MONTHLY_USAGE_THRESHOLDS.imageGenerations),
    googleTtsChars: parseThreshold(env["USAGE_ALERT_MONTHLY_GOOGLE_TTS_CHARS"], DEFAULT_MONTHLY_USAGE_THRESHOLDS.googleTtsChars),
    webSearches: parseThreshold(env["USAGE_ALERT_MONTHLY_WEB_SEARCHES"], DEFAULT_MONTHLY_USAGE_THRESHOLDS.webSearches),
    youtubeResolutions: parseThreshold(env["USAGE_ALERT_MONTHLY_YOUTUBE_RESOLUTIONS"], DEFAULT_MONTHLY_USAGE_THRESHOLDS.youtubeResolutions),
    weatherCalls: parseThreshold(env["USAGE_ALERT_MONTHLY_WEATHER_CALLS"], DEFAULT_MONTHLY_USAGE_THRESHOLDS.weatherCalls),
    nominatimCalls: parseThreshold(env["USAGE_ALERT_MONTHLY_NOMINATIM_CALLS"], DEFAULT_MONTHLY_USAGE_THRESHOLDS.nominatimCalls),
    dictionaryCalls: parseThreshold(env["USAGE_ALERT_MONTHLY_DICTIONARY_CALLS"], DEFAULT_MONTHLY_USAGE_THRESHOLDS.dictionaryCalls),
    openFoodFactsCalls: parseThreshold(env["USAGE_ALERT_MONTHLY_OPEN_FOOD_FACTS_CALLS"], DEFAULT_MONTHLY_USAGE_THRESHOLDS.openFoodFactsCalls),
    wikipediaCalls: parseThreshold(env["USAGE_ALERT_MONTHLY_WIKIPEDIA_CALLS"], DEFAULT_MONTHLY_USAGE_THRESHOLDS.wikipediaCalls),
  };
}

/** Labels of monthly counters at/over their threshold; [] when unavailable. */
export function exceededMonthlyUsageThresholds(
  monthly: UsageSnapshot | null,
  thresholds: UsageThresholds = monthlyUsageThresholdsFromEnv(),
): string[] {
  return monthly ? exceededUsageThresholds(monthly, thresholds) : [];
}
