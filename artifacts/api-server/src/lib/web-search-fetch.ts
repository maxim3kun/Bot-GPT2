import { logger } from "./logger.js";
import { recordUsage } from "./bot-stats.js";
import { isExplicitResearchChartRequest } from "./research-chart-intent.js";
import { relevantPageText } from "../discord/ai-research-policy.js";
import {
  MAX_PAGE_CHARS,
  MAX_RESULTS,
  MAX_SEARCH_CANDIDATES,
  PAGE_TIMEOUT_MS,
  SEARCH_TIMEOUT_MS,
  canonicalUrl,
  isSafeUrl,
  type WebSearchOptions,
  type WebSearchResult,
} from "./web-search-shared.js";
import {
  decodeHtml,
  extractHtmlDataTables,
  extractPageDescriptions,
  extractPublishedAt,
  stripHtml,
} from "./web-search-html.js";

function parseResults(html: string): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  const linkPattern = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  for (const match of html.matchAll(linkPattern)) {
    const attributes = match[1];
    if (!/\bclass=['"][^'"]*\bresult-link\b[^'"]*['"]/i.test(attributes)) continue;
    const href = attributes.match(/\bhref=['"]([^'"]+)['"]/i)?.[1];
    if (!href) continue;
    let url = decodeHtml(href);
    if (url.startsWith("//")) url = `https:${url}`;
    try {
      const redirect = new URL(url);
      const destination = redirect.searchParams.get("uddg");
      if (destination) url = destination;
    } catch {
      continue;
    }
    if (!isSafeUrl(url)) continue;
    const afterLink = html.slice((match.index ?? 0) + match[0].length);
    const snippetMatch = afterLink.match(/<td[^>]*class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/i);
    results.push({
      title: stripHtml(match[2]),
      url,
      snippet: snippetMatch ? stripHtml(snippetMatch[1]) : "",
    });
    if (results.length >= MAX_RESULTS) break;
  }
  return results;
}

export async function fetchText(url: string, timeoutMs: number): Promise<string> {
  const response = await fetch(url, {
    headers: {
      "User-Agent": "MaximeGPT/1.0 (Discord web research)",
      Accept: "text/html,application/xhtml+xml",
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

export async function readPage(result: WebSearchResult, query: string): Promise<boolean> {
  try {
    const html = await fetchText(result.url, PAGE_TIMEOUT_MS);
    const main = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1]
      ?? html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1] ?? html;
    const text = stripHtml(main);
    const description = extractPageDescriptions(html).slice(0, 500);
    if (!text && !description) return false;
    if (isExplicitResearchChartRequest(query)) result.tables = extractHtmlDataTables(main);
    const contentBudget = Math.max(200, MAX_PAGE_CHARS - description.length - (text ? 1 : 0));
    const pageText = text ? relevantPageText(text, query, contentBudget) : "";
    result.content = [description, pageText].filter(Boolean).join("\n").slice(0, MAX_PAGE_CHARS);
    result.publishedAt = extractPublishedAt(html);
    return true;
  } catch (err) {
    logger.debug({ err, url: result.url }, "Web result page unavailable");
    return false;
  }
}

export async function fetchSearchResults(query: string, timeLimit?: "d" | "w" | "m"): Promise<WebSearchResult[]> {
  const endpoint = new URL("https://lite.duckduckgo.com/lite/");
  endpoint.searchParams.set("q", query);
  if (timeLimit) endpoint.searchParams.set("df", timeLimit);
  const html = await fetchText(endpoint.toString(), SEARCH_TIMEOUT_MS);
  // Free but rate-limit-prone: count successful DuckDuckGo queries.
  recordUsage("web-search");
  return parseResults(html);
}

export function reportProviderError(error: unknown, options: WebSearchOptions): void {
  const failure = error as { status?: unknown; code?: unknown; message?: unknown; name?: unknown };
  const message = typeof failure?.message === "string" ? failure.message : "";
  const statusMatch = message.match(/\bHTTP\s+(\d{3})\b/i);
  const status = typeof failure?.status === "number"
    ? failure.status
    : statusMatch ? Number(statusMatch[1]) : undefined;
  const code = typeof failure?.code === "string"
    ? failure.code.slice(0, 60)
    : typeof failure?.name === "string" ? failure.name.slice(0, 60) : undefined;
  options.onProviderError?.({ status, code });
}

export function mergeResults(primary: WebSearchResult[], additional: WebSearchResult[]): WebSearchResult[] {
  const seen = new Set<string>();
  const merged: WebSearchResult[] = [];
  for (const result of [...primary, ...additional]) {
    const key = canonicalUrl(result.url);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(result);
  }
  return merged.slice(0, MAX_SEARCH_CANDIDATES);
}
