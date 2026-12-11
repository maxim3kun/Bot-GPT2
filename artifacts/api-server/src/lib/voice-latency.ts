import { logger } from "./logger.js";

export type VoiceLatencyStage =
  | "capture"
  | "transcription"
  | "generation"
  | "synthesis"
  | "playback"
  | "first_response";
export type VoiceLatencyOutcome = "ok" | "empty" | "short" | "error";

const MAX_WINDOW_SAMPLES = 500;
const SUMMARY_INTERVAL = 10;
const samplesByStage = new Map<VoiceLatencyStage, number[]>();
const totalSamplesByStage = new Map<VoiceLatencyStage, number>();

export function calculateVoiceLatencyPercentiles(values: readonly number[]): {
  p50Ms: number;
  p95Ms: number;
} | null {
  if (!values.length) return null;
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const nearestRank = (percentile: number) =>
    sorted[Math.max(0, Math.ceil(percentile * sorted.length) - 1)]!;
  return {
    p50Ms: Math.round(nearestRank(0.5)),
    p95Ms: Math.round(nearestRank(0.95)),
  };
}

/** Record timing only; never pass transcript, prompt, audio, or identity data here. */
export function recordVoiceLatency(
  stage: VoiceLatencyStage,
  durationMs: number,
  outcome: VoiceLatencyOutcome = "ok",
): void {
  if (!Number.isFinite(durationMs) || durationMs < 0) return;
  const roundedDuration = Math.round(durationMs);
  const samples = samplesByStage.get(stage) ?? [];
  samples.push(roundedDuration);
  if (samples.length > MAX_WINDOW_SAMPLES) samples.shift();
  samplesByStage.set(stage, samples);

  const total = (totalSamplesByStage.get(stage) ?? 0) + 1;
  totalSamplesByStage.set(stage, total);
  logger.info(
    { metric: "voice_latency", stage, durationMs: roundedDuration, outcome },
    "Voice stage duration",
  );

  if (total % SUMMARY_INTERVAL !== 0) return;
  const percentiles = calculateVoiceLatencyPercentiles(samples);
  if (!percentiles) return;
  logger.info(
    {
      metric: "voice_latency_percentiles",
      stage,
      sampleCount: samples.length,
      totalSamples: total,
      ...percentiles,
    },
    "Voice stage latency percentiles",
  );
}

export function createFirstAudibleLatencyRecorder(
  speechEndedAt: number,
  now: () => number = () => performance.now(),
  record: typeof recordVoiceLatency = recordVoiceLatency,
): () => boolean {
  let recorded = false;
  return () => {
    if (recorded) return false;
    recorded = true;
    record("first_response", now() - speechEndedAt);
    return true;
  };
}

export async function measureVoiceLatency<T>(
  stage: Exclude<VoiceLatencyStage, "capture">,
  operation: () => Promise<T>,
): Promise<T> {
  const startedAt = performance.now();
  try {
    const result = await operation();
    recordVoiceLatency(stage, performance.now() - startedAt, result == null ? "empty" : "ok");
    return result;
  } catch (error) {
    recordVoiceLatency(stage, performance.now() - startedAt, "error");
    throw error;
  }
}

export interface VoiceLatencyStageSummary {
  stage: VoiceLatencyStage;
  samples: number;
  p50Ms: number;
  p95Ms: number;
}

/** Compact per-stage summary; stages without samples are omitted entirely. */
export function getVoiceLatencySummary(): VoiceLatencyStageSummary[] {
  const order: VoiceLatencyStage[] = [
    "first_response", "transcription", "generation", "synthesis", "playback", "capture",
  ];
  return order.flatMap((stage) => {
    const samples = samplesByStage.get(stage) ?? [];
    const percentiles = calculateVoiceLatencyPercentiles(samples);
    return percentiles ? [{ stage, samples: samples.length, ...percentiles }] : [];
  });
}

const STAGE_LABELS_FR: Record<VoiceLatencyStage, string> = {
  first_response: "1re voix", transcription: "transcription", generation: "IA",
  synthesis: "voix", playback: "lecture", capture: "capture",
};

/** One compact French line for !status, or null when nothing was measured. */
export function formatVoiceLatencySummaryFr(
  summary: readonly VoiceLatencyStageSummary[] = getVoiceLatencySummary(),
): string | null {
  if (!summary.length) return null;
  return summary
    .map((item) => `${STAGE_LABELS_FR[item.stage]} p50 **${item.p50Ms} ms** · p95 ${item.p95Ms} ms (${item.samples})`)
    .join("\n");
}
