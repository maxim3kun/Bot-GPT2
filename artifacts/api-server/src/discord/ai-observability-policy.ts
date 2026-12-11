export type FeedbackVote = 1 | -1;

/** Defer work until after assignment, including an initially empty flush. */
export function createSerializedFlush() {
  let pending: Promise<void> | null = null;
  return (work: () => Promise<void>): Promise<void> => {
    if (pending) return pending;
    pending = Promise.resolve().then(work).finally(() => { pending = null; });
    return pending;
  };
}

/** Queue gateway events before asynchronous user/metadata lookups can reorder them. */
export function createOrderedEventQueue() {
  const pending = new Map<string, Promise<void>>();
  return (key: string, work: () => Promise<void>): Promise<void> => {
    const next = (pending.get(key) ?? Promise.resolve()).catch(() => {}).then(work);
    pending.set(key, next);
    const cleanup = () => { if (pending.get(key) === next) pending.delete(key); };
    void next.then(cleanup, cleanup);
    return next;
  };
}

export function reactionVote(emoji: string | null): FeedbackVote | null {
  return emoji === "👍" ? 1 : emoji === "👎" ? -1 : null;
}

export function diagnosticCategory(error: unknown): string {
  if (!error || typeof error !== "object") return "unknown";
  const value = error as { name?: unknown; status?: unknown; code?: unknown };
  if (value.name === "GenerationLimit") return "generation_limit";
  if (value.name === "EmptyAiResponse") return "empty_response";
  if (value.name === "RejectedCalculation") return "calculation_rejected";
  if (value.name === "DiscordDeliveryIncomplete") return "delivery_partial";
  if (value.status === 429) return "rate_limit";
  if (value.status === 401 || value.status === 403 || value.code === 50013 || value.code === 50007) return "permissions";
  if (typeof value.status === "number" && value.status >= 500 && value.status < 600) return "provider_unavailable";
  if (typeof value.name === "string" && /mongo/i.test(value.name)) return "storage";
  if (typeof value.name === "string" && /timeout|abort/i.test(value.name)) return "timeout";
  if (typeof value.name === "string" && /connect|network/i.test(value.name)) return "network";
  return "operation_failed";
}

export type AiRequestTraceMode = "mention" | "dm" | "command" | "voice";
export type AiRequestTraceStage = "intake" | "routing" | "research" | "action" | "provider" |
  "delivery" | "delivery_initial" | "delivery_followup" | "request";
export type AiRequestTraceOutcome = "ok" | "error";

export interface AiRequestTraceMetadata {
  eventType: "request_trace";
  traceId: string;
  mode: AiRequestTraceMode;
  stage: AiRequestTraceStage;
  outcome: AiRequestTraceOutcome;
  durationMs: number;
  category?: string;
  at: Date;
}

const TRACE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TRACE_MODES = new Set<AiRequestTraceMode>(["mention", "dm", "command", "voice"]);
const TRACE_STAGES = new Set<AiRequestTraceStage>([
  "intake", "routing", "research", "action", "provider", "delivery", "delivery_initial", "delivery_followup", "request",
]);

export function buildAiRequestTraceMetadata(
  traceId: string,
  mode: AiRequestTraceMode,
  stage: AiRequestTraceStage,
  outcome: AiRequestTraceOutcome,
  durationMs: number,
  error?: unknown,
  at = new Date(),
): AiRequestTraceMetadata | null {
  if (!TRACE_ID_PATTERN.test(traceId) || !TRACE_MODES.has(mode) || !TRACE_STAGES.has(stage)) return null;
  if (outcome !== "ok" && outcome !== "error") return null;
  if (!Number.isFinite(durationMs) || durationMs < 0) return null;
  const category = outcome === "error" ? diagnosticCategory(error) : undefined;
  return {
    eventType: "request_trace",
    traceId,
    mode,
    stage,
    outcome,
    durationMs: Math.min(Math.round(durationMs), 24 * 60 * 60_000),
    ...(category ? { category } : {}),
    at: new Date(at),
  };
}

export function formatAiRequestTraceSummary(
  events: readonly AiRequestTraceMetadata[],
): string {
  const stageLabels: Record<AiRequestTraceStage, string> = {
    intake: "Réception",
    routing: "Routage",
    research: "Recherche",
    action: "Action",
    provider: "Réponse IA",
    delivery: "Envoi Discord",
    delivery_initial: "Premier message Discord",
    delivery_followup: "Messages Discord suivants",
    request: "Demande complète",
  };
  const categoryLabels: Record<string, string> = {
    rate_limit: "limite du fournisseur",
    permissions: "permissions/accès",
    timeout: "délai dépassé",
    network: "réseau",
    provider_unavailable: "fournisseur indisponible",
    storage: "stockage",
    generation_limit: "limite de génération",
    empty_response: "réponse vide",
    calculation_rejected: "calcul refusé",
    delivery_partial: "livraison partielle",
    operation_failed: "échec d’opération",
    unknown: "catégorie inconnue",
  };
  const requestIds = new Set(events.filter(event => event.stage === "request").map(event => event.traceId));
  const measuredStages = new Map<AiRequestTraceStage, AiRequestTraceMetadata[]>();
  for (const event of events) {
    if (event.stage === "intake" || event.stage === "request") continue;
    const samples = measuredStages.get(event.stage) ?? [];
    samples.push(event);
    measuredStages.set(event.stage, samples);
  }
  const stageOrder: AiRequestTraceStage[] = [
    "routing", "research", "action", "provider", "delivery", "delivery_initial", "delivery_followup",
  ];
  const hasDeliverySamples = measuredStages.has("delivery");
  const hasDeliveryBreakdown = measuredStages.has("delivery_initial") || measuredStages.has("delivery_followup");
  const lines = stageOrder.flatMap(stage => {
    // "delivery" is the aggregate of initial + follow-up sends for the same
    // requests. Showing it next to its own breakdown double-counts the same
    // wait and made p95 values look contradictory (aggregate over more,
    // older samples than the breakdown). Keep the aggregate only for traces
    // recorded before the breakdown existed.
    if (stage === "delivery" && hasDeliveryBreakdown) return [];
    const samples = measuredStages.get(stage);
    if (!samples?.length) {
      if (hasDeliverySamples && (stage === "delivery_initial" || stage === "delivery_followup")) {
        return [`• ${stageLabels[stage]} : aucune mesure`];
      }
      return [];
    }
    const durations = samples.map(sample => sample.durationMs).sort((a, b) => a - b);
    const percentile = (ratio: number) =>
      durations[Math.max(0, Math.ceil(durations.length * ratio) - 1)] ?? 0;
    const failures = samples.filter(sample => sample.outcome === "error").length;
    // p50 next to p95: on small samples p95 is close to the worst case, so
    // p95 alone made a single slow Discord send look like the norm.
    return [`• ${stageLabels[stage]} : p50 ${percentile(0.5)} ms · p95 ${percentile(0.95)} ms · ${failures} échec(s) / ${samples.length}`];
  });
  const seenFailures = new Set<string>();
  const failures = [...events]
    .filter(event => event.outcome === "error")
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .filter(event => {
      const key = `${event.traceId}:${event.stage}`;
      if (seenFailures.has(key)) return false;
      seenFailures.add(key);
      return true;
    })
    .slice(0, 4)
    .map(event => {
      const reference = TRACE_ID_PATTERN.test(event.traceId) ? event.traceId.slice(0, 8) : "inconnu";
      const time = event.at.toLocaleTimeString("fr-FR", {
        timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit",
      });
      const category = categoryLabels[event.category ?? ""] ?? "autre";
      return `• \`${reference}\` · ${stageLabels[event.stage]} · ${category} · ${event.durationMs} ms · ${time}`;
    });
  if (requestIds.size === 0 && lines.length === 0 && failures.length === 0) {
    return "\n\n**Parcours des demandes IA**\nAucune trace disponible sur cette période.";
  }
  return `\n\n**Parcours des demandes IA (${requestIds.size})**\n${lines.join("\n") || "Aucune étape mesurée."}` +
    `${failures.length ? `\n**Derniers échecs**\n${failures.join("\n")}` : ""}`;
}

/** Latest active emoji per voter and entire answer, not per message chunk. */
export function feedbackSummaryPipeline(since: Date, until: Date, now = new Date()) {
  return [
    { $match: { expiresAt: { $gt: now } } },
    { $sort: { at: -1, _id: 1 } },
    { $group: { _id: { responseId: "$responseId", voterKey: "$voterKey" }, kind: { $first: "$kind" }, vote: { $first: "$vote" }, at: { $first: "$at" } } },
    { $match: { at: { $gte: since, $lt: until } } },
    { $group: { _id: { kind: "$kind", vote: "$vote" }, count: { $sum: 1 } } },
  ];
}

function parisParts(now: Date) {
  return Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
  }).formatToParts(now).map((part) => [part.type, part.value]));
}

function parisTime(date: string, hour: number): Date {
  const [year, month, day] = date.split("-").map(Number);
  for (const offset of [1, 2]) {
    const candidate = new Date(Date.UTC(year!, month! - 1, day!, hour - offset));
    const parts = parisParts(candidate);
    if (`${parts.year}-${parts.month}-${parts.day}` === date && Number(parts.hour) === hour) return candidate;
  }
  throw new Error("Unable to resolve Paris diagnostic schedule");
}

const DIAGNOSTIC_INTERVAL_MS = 48 * 60 * 60_000;

export interface DiagnosticDeliveryHistory {
  lastAttemptAt?: Date | null;
  lastAttemptSince?: Date | null;
  lastSentUntil?: Date | null;
}

function isValidDate(value: Date | null | undefined): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime());
}

export function dueDiagnosticSlot(
  now: Date,
  history: DiagnosticDeliveryHistory = {},
) {
  const parts = parisParts(now);
  const hour = Number(parts.hour);
  if (hour < 9) return null;
  const scheduledHour = 9;
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const scheduledAt = parisTime(date, scheduledHour);
  // No old-report spam on startup after an extended outage.
  const elapsedInWindow = now.getTime() - scheduledAt.getTime();
  if (elapsedInWindow < 0 || elapsedInWindow > 15 * 60_000) return null;
  if (isValidDate(history.lastAttemptAt)
    && now.getTime() - history.lastAttemptAt.getTime() < DIAGNOSTIC_INTERVAL_MS) return null;
  const since = isValidDate(history.lastSentUntil)
    ? history.lastSentUntil
    : isValidDate(history.lastAttemptSince)
      ? history.lastAttemptSince
      : isValidDate(history.lastAttemptAt)
        ? new Date(history.lastAttemptAt.getTime() - DIAGNOSTIC_INTERVAL_MS)
        : new Date(now.getTime() - DIAGNOSTIC_INTERVAL_MS);
  return {
    key: `${date}:9`,
    since,
    until: now,
  };
}

/** Durable slot claim precedes sending: failed/uncertain sends never spam retries. */
export async function deliverDiagnosticOnce(
  claim: () => Promise<boolean>,
  send: () => Promise<string>,
  finish: (status: "sent" | "failed", messageId?: string) => Promise<void>,
): Promise<"skipped" | "sent" | "failed"> {
  if (!await claim()) return "skipped";
  let messageId: string;
  try { messageId = await send(); }
  catch { await finish("failed"); return "failed"; }
  await finish("sent", messageId);
  return "sent";
}
