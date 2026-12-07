import type { WebSearchResult, WebSearchTable } from "../lib/web-search.js";
import { isExplicitResearchChartRequest, isUnlicensedMarketDataRequest } from "../lib/research-chart-intent.js";

const WORLD_BANK_API = "https://api.worldbank.org/v2/country/FRA/indicator";
const MAX_CHART_YEARS = 20;

interface WorldBankObservation {
  date?: unknown;
  value?: unknown;
  indicator?: { value?: unknown };
}

interface WorldBankPayload {
  metadata: { lastupdated?: string };
  observations: WorldBankObservation[];
}

interface ChartIndicator {
  code: string;
  header: string;
  description: string;
}

const GDP: ChartIndicator = {
  code: "NY.GDP.MKTP.CN",
  header: "PIB (EUR courants)",
  description: "PIB en monnaie locale courante (EUR pour la France)",
};

const POPULATION: ChartIndicator = {
  code: "SP.POP.TOTL",
  header: "Population (habitants)",
  description: "Population totale",
};

function normalized(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

async function fetchIndicator(
  indicator: ChartIndicator,
  fromYear: number,
  toYear: number,
  fetcher: typeof fetch,
): Promise<{ indicator: ChartIndicator; values: Map<string, number>; sourceUrl: string; updatedAt?: string } | null> {
  const endpoint = new URL(`${WORLD_BANK_API}/${indicator.code}`);
  endpoint.searchParams.set("format", "json");
  endpoint.searchParams.set("date", `${fromYear}:${toYear}`);
  endpoint.searchParams.set("per_page", String(MAX_CHART_YEARS + 1));

  const response = await fetcher(endpoint.toString(), {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(7_000),
  });
  if (!response.ok) return null;
  const payload: unknown = await response.json();
  if (!Array.isArray(payload) || !payload[0] || !Array.isArray(payload[1])) return null;

  const metadata = payload[0] as { lastupdated?: unknown };
  const values = new Map<string, number>();
  for (const entry of payload[1] as WorldBankObservation[]) {
    if (typeof entry.date !== "string" || typeof entry.value !== "number" || !Number.isFinite(entry.value)) continue;
    if (!/^(?:19|20)\d{2}$/.test(entry.date)) continue;
    values.set(entry.date, entry.value);
  }
  if (values.size < 2) return null;

  return {
    indicator,
    values,
    sourceUrl: endpoint.toString(),
    updatedAt: typeof metadata.lastupdated === "string" ? metadata.lastupdated : undefined,
  };
}

function sourceTableContent(table: WebSearchTable): string {
  return [
    table.caption,
    table.headers.join(" | "),
    ...table.rows.map((row) => row.join(" | ")),
  ].join("\n");
}

/**
 * Use the World Bank's public API for common French population and GDP charts.
 * Returns null for unsupported subjects or unavailable data so normal web
 * research can still try other sources.
 */
export async function fetchFrenchChartEvidence(
  query: string,
  now = new Date(),
  fetcher: typeof fetch = fetch,
): Promise<WebSearchResult[] | null> {
  if (!isExplicitResearchChartRequest(query) || isUnlicensedMarketDataRequest(query)) return null;
  const normalizedQuery = normalized(query);
  if (!/\b(?:france|francais|francaise)\b/.test(normalizedQuery)) return null;

  const indicators: ChartIndicator[] = [];
  if (/\b(?:pib|gdp|produit interieur brut)\b/.test(normalizedQuery)) indicators.push(GDP);
  if (/\bpopulation\b/.test(normalizedQuery)) indicators.push(POPULATION);
  if (!indicators.length) return null;

  const toYear = now.getUTCFullYear();
  const fromYear = Math.max(2002, toYear - MAX_CHART_YEARS);
  try {
    const data = await Promise.all(indicators.map((indicator) =>
      fetchIndicator(indicator, fromYear, toYear, fetcher)));
    if (data.some((item) => !item)) return null;
    const available = data as NonNullable<(typeof data)[number]>[];
    const years = [...available[0]!.values.keys()]
      .filter((year) => available.every((item) => item.values.has(year)))
      .sort((left, right) => Number(left) - Number(right))
      .slice(-MAX_CHART_YEARS);
    if (years.length < 2) return null;

    const caption = `France : ${indicators.map((item) => item.description).join(" et ")} par année`;
    const table: WebSearchTable = {
      caption,
      headers: ["Année", ...indicators.map((item) => item.header)],
      rows: years.map((year) => [
        year,
        ...available.map((item) => String(item.values.get(year)!)),
      ]),
    };
    const dataUpdatedAt = available
      .map((item) => item.updatedAt)
      .filter((value): value is string => !!value)
      .sort()
      .at(-1);
    const publishedAt = dataUpdatedAt && Number.isFinite(Date.parse(dataUpdatedAt))
      ? new Date(dataUpdatedAt).toISOString()
      : undefined;
    const sourceTitle = "World Bank Open Data — France";
    const mainSource = available[0]!;
    const content = [
      "Annual official World Bank indicator values for France. Values are joined by year; GDP uses current local currency, which is EUR for France.",
      `Indicator endpoint: ${mainSource.sourceUrl}`,
      sourceTableContent(table),
    ].join("\n\n");
    const results: WebSearchResult[] = [{
      title: sourceTitle,
      url: mainSource.sourceUrl,
      snippet: `Annual French data for ${indicators.map((item) => item.description).join(" and ")}. Years ${years[0]}–${years.at(-1)}.`,
      content,
      ...(publishedAt ? { publishedAt } : {}),
      tables: [table],
      qualityScore: 18,
    }];

    for (const item of available.slice(1)) {
      const sourceOnlyTable: WebSearchTable = {
        caption: item.indicator.description,
        headers: ["Année", item.indicator.header],
        rows: years.map((year) => [year, String(item.values.get(year)!)]),
      };
      results.push({
        title: `${sourceTitle} — ${item.indicator.description}`,
        url: item.sourceUrl,
        snippet: `${item.indicator.description} for France, ${years[0]}–${years.at(-1)}.`,
        content: `Official indicator ${item.indicator.code}. ${sourceTableContent(sourceOnlyTable)}`,
        ...(publishedAt ? { publishedAt } : {}),
        qualityScore: 18,
      });
    }
    return results;
  } catch {
    return null;
  }
}
