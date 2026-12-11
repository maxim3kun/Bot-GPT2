// Shared types, constants and small helpers for the web-search modules.

export interface WebSearchTable {
  caption: string;
  headers: string[];
  rows: string[][];
}

export interface WebSearchFailureDiagnostic {
  status?: number;
  code?: string;
}

export interface WebSearchOptions {
  verify?: boolean;
  onProviderError?: (diagnostic: WebSearchFailureDiagnostic) => void;
}

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
  content?: string;
  publishedAt?: string;
  tables?: WebSearchTable[];
  qualityScore?: number;
  duplicateOf?: string;
}

export const SEARCH_TIMEOUT_MS = 8_000;
export const PAGE_TIMEOUT_MS = 6_000;
export const NEWS_FEED_TIMEOUT_MS = 6_000;
export const MAX_RESULTS = 6;
export const MAX_SEARCH_CANDIDATES = MAX_RESULTS * 2;
export const MAX_NEWS_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const NEWS_RSS_FEEDS = [
  { name: "Le Monde", url: "https://www.lemonde.fr/rss/une.xml" },
  { name: "franceinfo", url: "https://www.francetvinfo.fr/titres.rss" },
  { name: "France 24", url: "https://www.france24.com/fr/rss" },
  { name: "20 Minutes", url: "https://www.20minutes.fr/feeds/rss-une.xml" },
];
// Keep the evidence compact enough for the LLM context window. The search
// result list remains available in full through the private sources button.
export const MAX_PAGE_CHARS = 2_000;
export const MAX_CONTEXT_CHARS = 9_000;

export function isSafeUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

export function normalizedQuery(query: string): string {
  return query
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[’']/g, " ");
}

export function normalizeNewsText(value: string): string {
  return normalizedQuery(value).replace(/[’']/g, " ").replace(/\s+/g, " ").trim();
}

export function domainOf(result: WebSearchResult): string {
  try {
    return new URL(result.url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

export function canonicalUrl(value: string): string {
  try {
    const url = new URL(value);
    url.hash = "";
    return url.toString().replace(/\/$/, "");
  } catch {
    return value;
  }
}
