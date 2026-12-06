import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type {
  AiRequestTraceMode,
  AiRequestTraceOutcome,
  AiRequestTraceStage,
} from "./ai-observability-policy.js";

interface AiRequestTraceContext {
  traceId: string;
  mode: AiRequestTraceMode;
}

const requestTrace = new AsyncLocalStorage<AiRequestTraceContext>();
type TraceRecorder = (
  traceId: string,
  mode: AiRequestTraceMode,
  stage: AiRequestTraceStage,
  outcome: AiRequestTraceOutcome,
  durationMs: number,
  error?: unknown,
) => void;
let recordTrace: TraceRecorder = () => {};

export function setAiRequestTraceRecorder(recorder: TraceRecorder): void {
  recordTrace = recorder;
}

function recordSafely(
  traceId: string,
  mode: AiRequestTraceMode,
  stage: AiRequestTraceStage,
  outcome: AiRequestTraceOutcome,
  durationMs: number,
  error?: unknown,
): void {
  try {
    recordTrace(traceId, mode, stage, outcome, durationMs, error);
  } catch {
    // Telemetry must never delay or break the user's response.
  }
}

export function currentAiRequestTraceId(): string | null {
  return requestTrace.getStore()?.traceId ?? null;
}

export async function withAiRequestTrace<T>(
  mode: AiRequestTraceMode,
  operation: () => Promise<T>,
): Promise<T> {
  if (requestTrace.getStore()) return operation();

  const traceId = randomUUID();
  return requestTrace.run({ traceId, mode }, async () => {
    const startedAt = performance.now();
    recordSafely(traceId, mode, "intake", "ok", 0);
    try {
      const result = await operation();
      recordSafely(traceId, mode, "request", "ok", performance.now() - startedAt);
      return result;
    } catch (error) {
      recordSafely(traceId, mode, "request", "error", performance.now() - startedAt, error);
      throw error;
    }
  });
}

export async function measureAiRequestStage<T>(
  stage: Exclude<AiRequestTraceStage, "intake" | "request">,
  operation: () => T | Promise<T>,
  failureFromResult?: (result: T) => unknown | undefined,
  shouldRecordResult: (result: T) => boolean = () => true,
): Promise<T> {
  const context = requestTrace.getStore();
  if (!context) return operation();

  const startedAt = performance.now();
  try {
    const result = await operation();
    if (!shouldRecordResult(result)) return result;
    const failure = failureFromResult?.(result);
    recordSafely(
      context.traceId, context.mode, stage, failure ? "error" : "ok", performance.now() - startedAt, failure,
    );
    return result;
  } catch (error) {
    recordSafely(context.traceId, context.mode, stage, "error", performance.now() - startedAt, error);
    throw error;
  }
}
