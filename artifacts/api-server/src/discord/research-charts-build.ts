// Construction des graphiques : tableaux vérifiés, lien fourni et données saisies par l'utilisateur.
import { randomUUID } from "node:crypto";
import { prepareEvidence } from "./ai-research-policy.js";
import type { WebSearchResult } from "../lib/web-search.js";
import { isExplicitResearchChartRequest, isUnlicensedMarketDataRequest } from "../lib/research-chart-intent.js";
import {
  buildDualAxisChartData, normalize, parseDateLabel, parseNumberText, parseTableMeasure,
  parseTableStructure, selectExplicitComparisonColumns, selectMeasureColumn,
} from "./research-charts-parse.js";
import { renderResearchChart } from "./research-charts-render.js";
import { MEASURE_SELECTION_TTL_MS, pendingMeasureSelections } from "./research-charts-selection.js";
import type { ChartData, ChartPoint, ResearchChartOutcome } from "./research-charts-types.js";

async function buildChartFromTables(
  prompt: string,
  reviewedSources: WebSearchResult[],
  language: string,
  now = new Date(),
  userId?: string,
  origin: ChartData["origin"] = "verified-source",
  measurePrompt = prompt,
): Promise<ResearchChartOutcome> {
  if (isUnlicensedMarketDataRequest(prompt)) return { status: "market-data-unlicensed" };
  if (!isExplicitResearchChartRequest(prompt)) return { status: "not-requested" };

  // A table parsed directly from a fetched page remains useful even when the
  // separate prose-answer audit rejects every sentence in the draft.
  const evidenceSources = prepareEvidence(reviewedSources, now.getTime(), prompt);
  const tableCandidates = evidenceSources.flatMap((source) =>
    (source.tables ?? []).map((table) => {
      const structure = parseTableStructure(prompt, source, table);
      if (!structure) return null;
      const comparison = selectExplicitComparisonColumns(measurePrompt, table.headers, structure.columns);
      const preferred = comparison ? null : selectMeasureColumn(prompt, table.headers, structure.columns);
      const columns = comparison ?? (preferred === null ? structure.columns : [preferred]);
      const measures = columns.map((column) => parseTableMeasure(prompt, source, table, column, structure.relevance, language, origin))
        .filter((candidate): candidate is { data: ChartData; relevance: number } => candidate !== null);
      return measures.length
        ? {
          relevance: structure.relevance,
          qualityScore: source.qualityScore ?? 0,
          measures,
          dualAxisRequested: comparison !== null,
        }
        : null;
    }),
  ).filter((candidate): candidate is NonNullable<typeof candidate> => candidate !== null);
  if (!tableCandidates.length) return { status: "no-verified-table" };
  tableCandidates.sort((left, right) => right.relevance - left.relevance || right.qualityScore - left.qualityScore);
  const best = tableCandidates[0]!;
  const bestData = best.measures[0]!.data;
  const equivalent = (candidate: ChartData, reference: ChartData) =>
    candidate.measure === reference.measure &&
    candidate.points.length === reference.points.length &&
    candidate.points.every((point, index) =>
      normalize(point.label) === normalize(reference.points[index]!.label) &&
      point.value === reference.points[index]!.value,
    );
  if (tableCandidates.slice(1).some((candidate) =>
    candidate.relevance === best.relevance &&
    candidate.measures.some((measure) => !best.measures.some((bestMeasure) => equivalent(measure.data, bestMeasure.data))),
  )) {
    return { status: "no-verified-table" };
  }
  if (best.dualAxisRequested && best.measures.length !== 2) return { status: "no-verified-table" };
  if (best.measures.length > 1) {
    const comparison = best.dualAxisRequested
      ? buildDualAxisChartData(best.measures.map(({ data }) => data))
      : null;
    if (comparison) return renderResearchChart({ ...comparison, language, checkedAt: now });
    if (!userId) return { status: "no-verified-table" };
    const nowMs = now.getTime();
    for (const [key, pending] of pendingMeasureSelections) {
      if (pending.expiresAt <= nowMs) pendingMeasureSelections.delete(key);
    }
    while (pendingMeasureSelections.size >= 500) {
      pendingMeasureSelections.delete(pendingMeasureSelections.keys().next().value!);
    }
    const selectionId = randomUUID();
    pendingMeasureSelections.set(selectionId, {
      userId,
      data: best.measures.map(({ data }) => ({ ...data, language, checkedAt: now })),
      expiresAt: nowMs + MEASURE_SELECTION_TTL_MS,
    });
    return {
      status: "needs-measure",
      selectionId,
      measures: best.measures.map(({ data }) => data.measure),
    };
  }
  return renderResearchChart({ ...bestData, language, checkedAt: now });
}

export function buildVerifiedResearchChart(
  prompt: string,
  reviewedSources: WebSearchResult[],
  language: string,
  now = new Date(),
  userId?: string,
): Promise<ResearchChartOutcome> {
  return buildChartFromTables(prompt, reviewedSources, language, now, userId);
}

export function buildUserProvidedLinkChart(
  prompt: string,
  source: WebSearchResult,
  language: string,
  now = new Date(),
  userId?: string,
  measurePrompt = prompt,
): Promise<ResearchChartOutcome> {
  return buildChartFromTables(prompt, [source], language, now, userId, "provided-link", measurePrompt);
}

export type UserChartParseResult =
  | { ok: true; points: ChartPoint[]; kind: "bars" | "line" }
  | { ok: false; reason: "too-few-points" | "too-many-points" | "invalid-row" | "duplicate-label" };

export function parseUserChartPoints(input: string): UserChartParseResult {
  if (input.length > 3_000) return { ok: false, reason: "too-many-points" };
  const lines = input.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length < 2) return { ok: false, reason: "too-few-points" };
  if (lines.length > 20) return { ok: false, reason: "too-many-points" };
  const points: ChartPoint[] = [];
  for (const line of lines) {
    const match = line.match(/^(.+?)\s*(?::|\||\t|;)\s*(.+)$/) ??
      line.match(/^([^,]+),\s*(.+)$/) ??
      line.match(/^(.+?)\s{2,}(.+)$/);
    if (!match) return { ok: false, reason: "invalid-row" };
    const label = match[1]!.trim();
    const rawValue = match[2]!.trim();
    const parsed = parseNumberText(rawValue);
    if (!label || label.length > 64 || !parsed) return { ok: false, reason: "invalid-row" };
    points.push({ label, value: parsed.value, rawValue });
  }
  if (new Set(points.map((point) => normalize(point.label))).size !== points.length) {
    return { ok: false, reason: "duplicate-label" };
  }
  const datePoints = points.map((point) => ({ ...point, timestamp: parseDateLabel(point.label) }));
  const kind = datePoints.length >= 3 && datePoints.every((point) => point.timestamp !== null) ? "line" : "bars";
  if (kind === "line") {
    datePoints.sort((a, b) => a.timestamp! - b.timestamp!);
    return { ok: true, points: datePoints.map(({ label, value, rawValue }) => ({ label, value, rawValue })), kind };
  }
  return { ok: true, points, kind };
}

export type UserChartOutcome =
  | Extract<ResearchChartOutcome, { status: "ready" | "render-failed" }>
  | { status: "invalid-user-data"; reason: Extract<UserChartParseResult, { ok: false }>["reason"] };

export async function buildUserProvidedChart(
  title: string,
  measure: string,
  input: string,
  language: string,
  now = new Date(),
): Promise<UserChartOutcome> {
  const parsed = parseUserChartPoints(input);
  if (!parsed.ok) return { status: "invalid-user-data", reason: parsed.reason };
  const cleanTitle = title.replace(/\s+/g, " ").trim().slice(0, 100);
  const cleanMeasure = measure.replace(/\s+/g, " ").trim().slice(0, 80);
  if (!cleanTitle || !cleanMeasure) return { status: "invalid-user-data", reason: "invalid-row" };
  return renderResearchChart({
    kind: parsed.kind,
    title: cleanTitle,
    measure: cleanMeasure,
    points: parsed.points,
    sourceTitle: "User-entered data",
    sourceHost: "",
    origin: "provided-data",
    qualityScore: 0,
    language,
    checkedAt: now,
  });
}
