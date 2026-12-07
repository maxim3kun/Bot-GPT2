import { parse as parseCsv } from "csv-parse/sync";
import { strFromU8, unzipSync } from "fflate";
import type { WebSearchResult, WebSearchTable } from "../lib/web-search.js";
import { isExplicitResearchChartRequest, isUnlicensedMarketDataRequest } from "../lib/research-chart-intent.js";

const WORLD_BANK_API = "https://api.worldbank.org/v2/country/FRA/indicator";
const INSEE_CIVIL_UNION_DATA = "https://api.insee.fr/melodi/file/DS_MAR_PACS_DIV_SERIES/DS_MAR_PACS_DIV_SERIES_CSV_FR";
const INSEE_CIVIL_UNION_PAGE = "https://www.insee.fr/fr/statistiques/2381498";
const MAX_CHART_YEARS = 20;

interface WorldBankObservation {
  date?: unknown;
  value?: unknown;
  indicator?: { value?: unknown };
}

interface ChartIndicator {
  code: string;
  header: string;
  description: string;
}

interface InseeCivilUnionRow {
  GEO?: string;
  FREQ?: string;
  EC_MEASURE?: string;
  UNIT_MEASURE?: string;
  MARSTA?: string;
  OBS_STATUS_FR?: string;
  TIME_PERIOD?: string;
  OBS_VALUE?: string;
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

async function fetchFrenchMarriagePacsEvidence(
  query: string,
  fetcher: typeof fetch,
): Promise<WebSearchResult[] | null> {
  const normalizedQuery = normalized(query);
  const asksMarriage = /\b(?:mariage|mariages|marriage|marriages|wedding|weddings)\b/.test(normalizedQuery);
  const asksPacs = /\b(?:pacs|registered partnerships?)\b/.test(normalizedQuery);
  if (!asksMarriage && !asksPacs) return null;

  const response = await fetcher(INSEE_CIVIL_UNION_DATA, {
    signal: AbortSignal.timeout(7_000),
  });
  if (!response.ok) return null;

  const zipBytes = new Uint8Array(await response.arrayBuffer());
  const files = unzipSync(zipBytes, {
    filter: (file) => file.name.split("/").at(-1) === "DS_MAR_PACS_DIV_SERIES_data.csv",
  });
  const csvBytes = Object.values(files)[0];
  if (!csvBytes) return null;

  const rows = parseCsv(strFromU8(csvBytes), {
    bom: true,
    columns: true,
    delimiter: ";",
    skip_empty_lines: true,
  }) as InseeCivilUnionRow[];
  const series = new Map<string, Map<string, number>>();
  for (const row of rows) {
    if (
      row.GEO !== "F" ||
      row.FREQ !== "A" ||
      row.UNIT_MEASURE !== "NR" ||
      row.OBS_STATUS_FR !== "D" ||
      !/^(?:19|20)\d{2}$/.test(row.TIME_PERIOD ?? "")
    ) continue;

    const key = row.EC_MEASURE === "MAR_REG" && row.MARSTA === "MAR"
      ? "marriage"
      : row.EC_MEASURE === "PACS" && row.MARSTA === "REP"
        ? "pacs"
        : null;
    if (!key) continue;
    const value = Number(row.OBS_VALUE);
    if (!Number.isFinite(value)) continue;
    const values = series.get(key) ?? new Map<string, number>();
    values.set(row.TIME_PERIOD!, value);
    series.set(key, values);
  }

  const requested = [
    ...(asksMarriage ? [{ key: "marriage", header: "Mariages enregistrés (nombre)", description: "mariages enregistrés" }] : []),
    ...(asksPacs ? [{ key: "pacs", header: "PACS (nombre)", description: "PACS" }] : []),
  ];
  const requestedSeries = requested.map((item) => ({
    ...item,
    values: series.get(item.key),
  }));
  if (requestedSeries.some((item) => !item.values || item.values.size < 2)) return null;

  const available = requestedSeries as Array<(typeof requestedSeries)[number] & { values: Map<string, number> }>;
  const years = [...available[0]!.values.keys()]
    .filter((year) => available.every((item) => item.values.has(year)))
    .sort((left, right) => Number(left) - Number(right))
    .slice(-MAX_CHART_YEARS);
  if (years.length < 2) return null;

  const table: WebSearchTable = {
    caption: `France : ${available.map((item) => item.description).join(" et ")} par année (nombres)`,
    headers: ["Année", ...available.map((item) => item.header)],
    rows: years.map((year) => [
      year,
      ...available.map((item) => String(item.values.get(year)!)),
    ]),
  };
  const latestYear = years.at(-1)!;
  const sourceTitle = "INSEE — Mariages et Pacs : séries longues";
  return [{
    title: sourceTitle,
    url: INSEE_CIVIL_UNION_PAGE,
    snippet: `Séries annuelles officielles pour la France. Valeurs définitives uniquement, de ${years[0]} à ${latestYear}; aucune valeur provisoire ni extrapolation.`,
    content: [
      "Données officielles de l’Insee sur les mariages enregistrés et les pactes civils de solidarité (Pacs). La série provisoire est exclue.",
      `Fichier de données utilisé : ${INSEE_CIVIL_UNION_DATA}`,
      sourceTableContent(table),
    ].join("\n\n"),
    tables: [table],
    qualityScore: 18,
  }];
}

/**
 * Use official public data for common French population, GDP, marriage, and
 * PACS charts. Returns null for unsupported subjects or unavailable data so
 * normal web research can still try other sources.
 */
export async function fetchFrenchChartEvidence(
  query: string,
  now = new Date(),
  fetcher: typeof fetch = fetch,
): Promise<WebSearchResult[] | null> {
  if (!isExplicitResearchChartRequest(query) || isUnlicensedMarketDataRequest(query)) return null;
  const normalizedQuery = normalized(query);
  if (!/\b(?:france|francais|francaise)\b/.test(normalizedQuery)) return null;

  if (/\b(?:mariage|mariages|marriage|marriages|wedding|weddings|pacs|registered partnerships?)\b/.test(normalizedQuery)) {
    try {
      const civilUnionEvidence = await fetchFrenchMarriagePacsEvidence(query, fetcher);
      if (civilUnionEvidence?.length) return civilUnionEvidence;
    } catch {
      // Keep the general web-search fallback available if INSEE is unavailable.
    }
  }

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
