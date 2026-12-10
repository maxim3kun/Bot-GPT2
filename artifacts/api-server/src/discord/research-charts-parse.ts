// Analyse des tableaux sources : pertinence, nombres/unités, choix de mesure, double axe.
import type { WebSearchResult, WebSearchTable } from "../lib/web-search.js";
import { DUAL_AXIS_MEASURE_COPY, DUAL_AXIS_TITLE_COPY } from "./research-charts-copy.js";
import type { ChartData } from "./research-charts-types.js";

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "by", "can", "chart", "compare", "create", "data", "de", "des", "du", "en",
  "et", "for", "from", "graph", "how", "i", "in", "la", "le", "les", "make", "me", "of", "on", "or", "par", "please",
  "pour", "show", "the", "to", "un", "une", "vers", "what", "with", "year", "years", "sur", "dans", "donne", "fais",
  "montre", "affiche", "graphe", "graphique", "courbe", "diagramme", "histogramme", "grafico", "grafica", "grafik",
  "wykres", "график", "グラフ", "チャート",
]);

export function normalize(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function queryTerms(query: string): string[] {
  return [...new Set(normalize(query).match(/[\p{L}\p{N}]{3,}/gu) ?? [])]
    .filter((term) => !STOP_WORDS.has(term) && !/^(?:19|20)\d{2}$/.test(term))
    .slice(0, 24);
}

function tableEvidenceIsPresent(source: WebSearchResult, table: WebSearchTable): boolean {
  const content = source.content ?? "";
  return content.includes(table.headers.join(" | ")) &&
    table.rows.every((row) => content.includes(row.join(" | ")));
}

function tableMatchesQuery(query: string, source: WebSearchResult, table: WebSearchTable): number {
  const terms = queryTerms(query);
  const context = normalize([
    source.title,
    source.snippet,
    table.caption,
    ...table.headers,
    ...table.rows.slice(0, 5).map((row) => row[0] ?? ""),
  ].join(" "));
  return terms.filter((term) => context.includes(term)).length;
}

function unitTokens(text: string): string[] {
  const value = normalize(text);
  const units = new Set<string>();
  if (/%|\bpercent(?:age)?\b/.test(value)) units.add("%");
  for (const currency of ["usd", "eur", "gbp", "cad", "aud", "jpy", "cny", "krw", "chf"]) {
    if (new RegExp(`\\b${currency}\\b`, "i").test(value)) units.add(currency.toUpperCase());
  }
  if (value.includes("€")) units.add("€");
  if (value.includes("£")) units.add("£");
  if (value.includes("$")) units.add("$");
  if (/[¥￥]/.test(text)) units.add("¥");
  if (value.includes("₩")) units.add("₩");
  if (/\b(?:billion|billions|bn)\b/.test(value)) units.add("billion");
  if (/\b(?:million|millions)\b/.test(value)) units.add("million");
  if (/\b(?:thousand|thousands)\b/.test(value)) units.add("thousand");
  if (/\b(?:km|kilometers?|kilometres?)\b/.test(value)) units.add("km");
  if (/\b(?:kg|kilograms?)\b/.test(value)) units.add("kg");
  if (/\b(?:°c|celsius)\b/.test(value)) units.add("°C");
  if (/\b(?:°f|fahrenheit)\b/.test(value)) units.add("°F");
  return [...units];
}

export function parseNumberText(input: string): { value: number; units: string[] } | null {
  let text = input.normalize("NFKC").replace(/[−–]/g, "-").replace(/\[[^\]]*\]|\(\s*(?:est\.?|approx\.?|estimated|provisional)\s*\)/gi, "").trim();
  const negativeParens = /^\(.*\)$/.test(text);
  if (negativeParens) text = text.slice(1, -1).trim();
  const units = unitTokens(text);
  text = text
    .replace(/(?:USD|EUR|GBP|CAD|AUD|JPY|CNY|KRW|CHF)\b/gi, " ")
    .replace(/[%€£$¥￥₩]/g, " ")
    .replace(/\b(?:percent(?:age)?|billion|billions|bn|million|millions|thousand|thousands|km|kilometers?|kilometres?|kg|kilograms?|celsius|fahrenheit)\b/gi, " ")
    .trim();
  if (!/^[+-]?\d[\d\s\u00a0\u202f'’.,]*$/.test(text)) return null;
  text = text.replace(/[\s\u00a0\u202f'’]/g, "");
  const commas = [...text.matchAll(/,/g)].length;
  const dots = [...text.matchAll(/\./g)].length;
  if (commas && dots) {
    const decimal = text.lastIndexOf(",") > text.lastIndexOf(".") ? "," : ".";
    const grouping = decimal === "," ? /\./g : /,/g;
    text = text.replace(grouping, "").replace(decimal, ".");
  } else if (commas || dots) {
    const separator = commas ? "," : ".";
    const parts = text.split(separator);
    if (parts.length > 2) {
      if (parts.slice(1).every((part) => part.length === 3)) {
        text = parts.join("");
      } else {
        const fraction = parts.pop()!;
        if (fraction.length === 3 && parts[0]!.length <= 3) return null;
        text = `${parts.join("")}.${fraction}`;
      }
    } else {
      const [whole, fraction] = parts;
      if (fraction!.length === 3 && whole!.length <= 3) return null;
      text = `${whole}.${fraction}`;
    }
  }
  let value = Number(text);
  if (negativeParens) value = -Math.abs(value);
  return Number.isFinite(value) ? { value, units } : null;
}

function measureColumns(headers: string[], rows: string[][]): number[] {
  const candidates: number[] = [];
  for (let column = 1; column < headers.length; column++) {
    if (rows.every((row) => !!parseNumberText(row[column] ?? ""))) candidates.push(column);
  }
  return candidates;
}

export function selectMeasureColumn(prompt: string, headers: string[], candidates: number[]): number | null {
  if (!candidates.length) return null;
  const requestedYears = [...new Set(normalize(prompt).match(/\b(?:19|20)\d{2}\b/g) ?? [])];
  if (requestedYears.length) {
    const matching = candidates.filter((column) => requestedYears.some((year) => headers[column]!.includes(year)));
    return matching.length === 1 ? matching[0]! : null;
  }
  if (candidates.length === 1) return candidates[0]!;
  const allYearColumns = candidates.every((column) => /(?:19|20)\d{2}/.test(headers[column]!));
  if (allYearColumns) {
    return candidates.sort((a, b) =>
      Number(headers[b]!.match(/(?:19|20)\d{2}/)?.[0]) - Number(headers[a]!.match(/(?:19|20)\d{2}/)?.[0]),
    )[0]!;
  }
  const terms = queryTerms(prompt);
  const scores = candidates.map((column) => ({
    column,
    score: terms.filter((term) => normalize(headers[column]!).includes(term)).length,
  }));
  const maximum = Math.max(...scores.map((item) => item.score));
  const matching = scores.filter((item) => item.score === maximum && maximum > 0);
  return matching.length === 1 ? matching[0]!.column : null;
}

export function selectExplicitComparisonColumns(prompt: string, headers: string[], candidates: number[]): number[] | null {
  if (candidates.length < 2 || candidates.length > 8) return null;
  const value = normalize(prompt);
  const connector = /,|&|\b(?:and|both|et|und|y|e|with|avec|con|och|и|oraz|ve|los dos|les deux|ambos)\b|両方|と/.test(value);
  const singleOnly = /\b(?:only|just|seulement|uniquement|solo|nur|alleen|tylko|только)\b/.test(value);
  if (!connector || singleOnly) return null;
  const terms = queryTerms(prompt);
  const matching = candidates.filter((column) =>
    terms.some((term) => normalize(headers[column]!).includes(term)),
  );
  return matching.length === 2 ? matching : null;
}

export function parseDateLabel(label: string): number | null {
  const value = label.trim();
  if (/^(?:19|20)\d{2}$/.test(value)) return Date.UTC(Number(value), 0, 1);
  if (/^(?:19|20)\d{2}[-/]\d{1,2}(?:[-/]\d{1,2})?$/.test(value)) {
    const timestamp = Date.parse(value.replace(/\//g, "-"));
    return Number.isFinite(timestamp) ? timestamp : null;
  }
  if (/^(?:q[1-4]\s*(?:19|20)\d{2}|(?:19|20)\d{2}\s*q[1-4])$/i.test(value)) {
    const match = value.match(/(q[1-4])?\s*((?:19|20)\d{2})/i)!;
    const quarter = Number(match[1]?.[1] ?? value.match(/q([1-4])/i)?.[1] ?? "1");
    return Date.UTC(Number(match[2]), (quarter - 1) * 3, 1);
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && /\b(?:19|20)\d{2}\b/.test(value) ? parsed : null;
}

export function parseTableStructure(prompt: string, source: WebSearchResult, table: WebSearchTable): {
  relevance: number;
  columns: number[];
} | null {
  if (!tableEvidenceIsPresent(source, table) || table.headers.length < 2 || table.rows.length < 2 || table.rows.length > 20) return null;
  const relevance = tableMatchesQuery(prompt, source, table);
  if (relevance === 0) return null;
  if (table.rows.some((row) => row.length !== table.headers.length || !row[0]?.trim())) return null;
  const labels = table.rows.map((row) => row[0]!.trim());
  if (new Set(labels.map(normalize)).size !== labels.length) return null;
  const columns = measureColumns(table.headers, table.rows);
  if (!columns.length) return null;
  return { relevance, columns };
}

export function parseTableMeasure(
  prompt: string,
  source: WebSearchResult,
  table: WebSearchTable,
  column: number,
  relevance: number,
  language: string,
  origin: ChartData["origin"] = "verified-source",
): { data: ChartData; relevance: number } | null {
  const measure = table.headers[column]!.trim();
  const headerUnits = unitTokens(measure);
  const parsed: { value: number; units: string[] }[] = [];
  for (const row of table.rows) {
    const cell = parseNumberText(row[column]!);
    if (!cell) return null;
    if (headerUnits.length && cell.units.length && cell.units.some((unit) => !headerUnits.includes(unit))) return null;
    parsed.push(cell);
  }
  const unitSignature = parsed.map((item) => item.units.filter((unit) => !headerUnits.includes(unit)).join("|"));
  if (new Set(unitSignature).size > 1) return null;
  const points = table.rows.map((row, index) => ({
    label: row[0]!.trim(),
    value: parsed[index]!.value,
    rawValue: row[column]!.trim(),
  }));
  const datePoints = points.map((point) => ({ ...point, timestamp: parseDateLabel(point.label) }));
  const kind = datePoints.length >= 3 && datePoints.every((point) => point.timestamp !== null) ? "line" : "bars";
  let chartPoints = points;
  if (kind === "line") {
    datePoints.sort((left, right) => left.timestamp! - right.timestamp!);
    if (datePoints.some((point, index) => index > 0 && point.timestamp === datePoints[index - 1]!.timestamp)) return null;
    chartPoints = datePoints.map(({ label, value, rawValue }) => ({ label, value, rawValue }));
  }
  let sourceHost = "";
  try {
    const url = new URL(source.url);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    sourceHost = url.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
  return {
    relevance,
    data: {
      kind,
      title: (table.caption || source.title).replace(/\s+/g, " ").trim().slice(0, 100),
      measure,
      points: chartPoints,
      sourceTitle: source.title.slice(0, 120),
      sourceHost,
      origin,
      qualityScore: source.qualityScore ?? 0,
      publishedAt: source.publishedAt,
      language,
      checkedAt: new Date(),
    },
  };
}

export function buildDualAxisChartData(measures: ChartData[]): ChartData | null {
  if (measures.length !== 2 || measures.some((item) => item.kind !== "line" || item.points.length < 3)) return null;
  const first = measures[0]!;
  const second = measures[1]!;
  if (
    first.points.length !== second.points.length ||
    first.points.some((point, index) => normalize(point.label) !== normalize(second.points[index]!.label))
  ) return null;
  const copy = DUAL_AXIS_TITLE_COPY[first.language] ?? DUAL_AXIS_TITLE_COPY.en!;
  const location = first.title.match(/^(.{1,34}?)\s*[:：]/)?.[1]?.trim();
  const shortName = (measure: string) => clip(measure.replace(/\s*\([^)]*\)/g, "").trim(), 24);
  return {
    ...first,
    title: `${location ? `${location}: ` : ""}${shortName(first.measure)} ${copy.join} ${shortName(second.measure)} ${copy.byYear}`,
    measure: DUAL_AXIS_MEASURE_COPY[first.language] ?? DUAL_AXIS_MEASURE_COPY.en!,
    series: measures.map((item) => ({ measure: item.measure, points: item.points })),
  };
}

export function clip(value: string, limit: number): string {
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
}
