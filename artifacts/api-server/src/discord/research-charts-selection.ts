// Sélections de mesure en attente : enregistrement borné, complétion et annulation par le demandeur.
import { renderResearchChart } from "./research-charts-render.js";
import type { ChartData, ResearchChartSelectionOutcome } from "./research-charts-types.js";

export const MEASURE_SELECTION_TTL_MS = 5 * 60_000;
export const pendingMeasureSelections = new Map<string, { userId: string; data: ChartData[]; expiresAt: number }>();

export async function completeResearchChartMeasureSelection(
  selectionId: string,
  userId: string,
  measureIndex: number,
  now = new Date(),
): Promise<ResearchChartSelectionOutcome> {
  const pending = pendingMeasureSelections.get(selectionId);
  if (!pending) return { status: "expired" };
  if (pending.userId !== userId) return { status: "forbidden" };
  pendingMeasureSelections.delete(selectionId);
  if (pending.expiresAt <= now.getTime()) return { status: "expired" };
  const data = pending.data[measureIndex];
  if (!data) return { status: "invalid" };
  return renderResearchChart({ ...data, checkedAt: now });
}

export function cancelResearchChartMeasureSelection(
  selectionId: string,
  userId: string,
  now = new Date(),
): "cancelled" | "expired" | "forbidden" {
  const pending = pendingMeasureSelections.get(selectionId);
  if (!pending || pending.expiresAt <= now.getTime()) {
    pendingMeasureSelections.delete(selectionId);
    return "expired";
  }
  if (pending.userId !== userId) return "forbidden";
  pendingMeasureSelections.delete(selectionId);
  return "cancelled";
}
