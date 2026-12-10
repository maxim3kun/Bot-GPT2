// Types partagés des graphiques de recherche (résultats, contexte de données, séries tracées).

export type ResearchChartOutcome =
  | { status: "not-requested" }
  | { status: "market-data-unlicensed" }
  | { status: "no-verified-table" }
  | { status: "render-failed" }
  | { status: "needs-measure"; selectionId: string; measures: string[] }
  | {
    status: "ready";
    buffer: Buffer;
    fileName: string;
    altText: string;
    chartType: "bars" | "line";
    dataContext: ResearchChartDataContext;
  };

export interface ResearchChartDataContext {
  title: string;
  series: Array<{
    measure: string;
    points: Array<{ label: string; value: number; rawValue: string }>;
  }>;
  sourceTitle: string;
  sourceHost: string;
  origin: "verified-source" | "provided-link" | "provided-data";
  publishedAt?: string;
  checkedAt: string;
}

export type ResearchChartSelectionOutcome =
  | { status: "expired" | "invalid" }
  | { status: "forbidden" }
  | { status: "cancelled" }
  | Extract<ResearchChartOutcome, { status: "ready" | "render-failed" }>;

export interface ChartPoint {
  label: string;
  value: number;
  rawValue: string;
}

export interface ChartSeries {
  measure: string;
  points: ChartPoint[];
}

export interface ChartData {
  kind: "bars" | "line";
  title: string;
  measure: string;
  points: ChartPoint[];
  series?: ChartSeries[];
  sourceTitle: string;
  sourceHost: string;
  origin: "verified-source" | "provided-link" | "provided-data";
  qualityScore: number;
  publishedAt?: string;
  language: string;
  checkedAt: Date;
}
