import { resolve4 } from "node:dns/promises";
import https from "node:https";
import { isIP } from "node:net";
import { parse as parseCsv } from "csv-parse/sync";
import { extractHtmlDataTables, type WebSearchResult, type WebSearchTable } from "../lib/web-search.js";

const MAX_RESPONSE_BYTES = 1_500_000;
const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 7_000;

export type ChartUrlEvidence =
  | { status: "ready"; source: WebSearchResult; chartPrompt: string }
  | { status: "no-table" | "blocked" | "unavailable" };

export function chartUrlsInText(text: string): string[] {
  return [...text.matchAll(/https?:\/\/[^\s<>()]+/gi)]
    .map((match) => match[0]!.replace(/[.,!?;:)>}\]]+$/g, ""))
    .filter(Boolean);
}

function inNetwork(address: string, network: number, prefix: number): boolean {
  const value = address.split(".").reduce((current, part) => (current * 256) + Number(part), 0);
  return Math.floor(value / 2 ** (32 - prefix)) === Math.floor(network / 2 ** (32 - prefix));
}

export function isPublicChartIPv4(address: string): boolean {
  if (isIP(address) !== 4) return false;
  const blocked: Array<[number, number]> = [
    [0x00000000, 8], [0x0a000000, 8], [0x64400000, 10], [0x7f000000, 8],
    [0xa9fe0000, 16], [0xac100000, 12], [0xc0000000, 24], [0xc0000200, 24],
    [0xc0586300, 24], [0xc0a80000, 16], [0xc6120000, 15], [0xc6336400, 24],
    [0xcb007100, 24], [0xe0000000, 4], [0xf0000000, 4],
  ];
  return !blocked.some(([network, prefix]) => inNetwork(address, network, prefix));
}

function validateUrl(url: URL): boolean {
  const hasCredentialQuery = [...url.searchParams.keys()].some((key) =>
    /(?:api[_-]?key|access[_-]?token|(?:^|[_-])(?:key|token|secret|signature|sig|auth|password|session|credential)(?:$|[_-]))/i.test(key),
  );
  return url.protocol === "https:" &&
    !url.username && !url.password &&
    (!url.port || url.port === "443") &&
    isIP(url.hostname) === 0 &&
    !hasCredentialQuery &&
    !/(?:^|\.)(?:localhost|local|internal|test|invalid)$/i.test(url.hostname);
}

export function isAllowedChartImportUrl(value: string | URL): boolean {
  try {
    return validateUrl(typeof value === "string" ? new URL(value) : value);
  } catch {
    return false;
  }
}

async function resolvePublicAddress(hostname: string): Promise<string> {
  const addresses = await resolve4(hostname);
  if (!addresses.length || addresses.some((address) => !isPublicChartIPv4(address))) {
    throw new Error("URL host does not resolve only to public IPv4 addresses");
  }
  return addresses[0]!;
}

export interface ChartUrlFetchResponse {
  status: number;
  location?: string;
  contentType: string;
  body: Buffer;
}

export interface ChartUrlFetchResult {
  finalUrl: string;
  response: ChartUrlFetchResponse;
}

function requestPinnedHttps(url: URL, address: string): Promise<ChartUrlFetchResponse> {
  return new Promise((resolve, reject) => {
    const request = https.request(url, {
      method: "GET",
      agent: false,
      servername: url.hostname,
      lookup: (_hostname, _options, callback) => callback(null, address, 4),
      headers: {
        Accept: "text/html,application/xhtml+xml,text/csv,application/csv,text/plain;q=0.8",
        "User-Agent": "MaximeGPT/1.0 (public chart table import)",
      },
    }, (response) => {
      const status = response.statusCode ?? 0;
      const location = response.headers.location;
      const contentType = response.headers["content-type"]?.toLowerCase() ?? "";
      if (status >= 300 && status < 400 && location) {
        response.resume();
        resolve({ status, location, contentType, body: Buffer.alloc(0) });
        return;
      }
      const declaredLength = Number(response.headers["content-length"] ?? 0);
      if (declaredLength > MAX_RESPONSE_BYTES) {
        response.destroy(new Error("URL response is too large"));
        reject(new Error("URL response is too large"));
        return;
      }
      const chunks: Buffer[] = [];
      let length = 0;
      response.on("data", (chunk: Buffer | string) => {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        length += bytes.length;
        if (length > MAX_RESPONSE_BYTES) {
          response.destroy(new Error("URL response is too large"));
          return;
        }
        chunks.push(bytes);
      });
      response.on("end", () => resolve({ status, contentType, body: Buffer.concat(chunks) }));
      response.on("error", reject);
    });
    request.setTimeout(FETCH_TIMEOUT_MS, () => request.destroy(new Error("URL request timed out")));
    request.on("error", reject);
    request.end();
  });
}

async function fetchPublicHttps(urlText: string): Promise<ChartUrlFetchResult> {
  let current: URL;
  try {
    current = new URL(urlText);
  } catch {
    throw new Error("invalid URL");
  }
  for (let redirects = 0; ; redirects += 1) {
    if (!validateUrl(current)) throw new Error("URL is not an allowed public HTTPS address");
    const address = await resolvePublicAddress(current.hostname);
    const response = await requestPinnedHttps(current, address);
    if (response.status >= 300 && response.status < 400 && response.location) {
      if (redirects >= MAX_REDIRECTS) throw new Error("too many redirects");
      current = new URL(response.location, current);
      continue;
    }
    return { finalUrl: current.toString(), response };
  }
}

function parseCsvTable(text: string): WebSearchTable | null {
  let records: string[][];
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  let quoted = false;
  const delimiterCounts = new Map([ [",", 0], [";", 0], ["\t", 0] ]);
  for (let index = 0; index < firstLine.length; index += 1) {
    const character = firstLine[index]!;
    if (character === '"' && firstLine[index + 1] === '"') {
      index += 1;
    } else if (character === '"') {
      quoted = !quoted;
    } else if (!quoted && delimiterCounts.has(character)) {
      delimiterCounts.set(character, delimiterCounts.get(character)! + 1);
    }
  }
  const delimiter = [...delimiterCounts].sort((left, right) => right[1] - left[1])[0]![0];
  try {
    records = parseCsv(text, {
      bom: true,
      delimiter,
      columns: false,
      skip_empty_lines: true,
      relax_column_count: false,
      trim: true,
      max_record_size: 10_000,
    }) as string[][];
  } catch {
    return null;
  }
  if (records.length < 3 || records.length > 21) return null;
  const headers = records[0]!;
  const rows = records.slice(1);
  if (headers.length < 2 || headers.length > 8 ||
    rows.some((row) => row.length !== headers.length || row.some((cell) => !cell || cell.length > 120))) return null;
  return { caption: "", headers, rows };
}

function pageTitle(html: string, fallback: string): string {
  return html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]
    ?.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 120) || fallback;
}

function serializeTables(tables: WebSearchTable[]): string {
  return tables.map((table) => [
    table.caption,
    table.headers.join(" | "),
    ...table.rows.map((row) => row.join(" | ")),
  ].join("\n")).join("\n\n");
}

export async function fetchUserChartUrlEvidence(
  prompt: string,
  url: string,
  now = new Date(),
  fetcher: (url: string) => Promise<ChartUrlFetchResult> = fetchPublicHttps,
): Promise<ChartUrlEvidence> {
  let fetched: ChartUrlFetchResult;
  try {
    if (!validateUrl(new URL(url))) return { status: "blocked" };
    fetched = await fetcher(url);
    if (fetched.response.status < 200 || fetched.response.status >= 300) return { status: "unavailable" };
    if (!/^(?:text\/html|application\/xhtml\+xml|text\/csv|application\/csv|text\/plain)\b/.test(fetched.response.contentType)) {
      return { status: "unavailable" };
    }
  } catch (error) {
    return /not an allowed public|public IPv4|invalid URL|too many redirects/.test(
      error instanceof Error ? error.message : "",
    ) ? { status: "blocked" } : { status: "unavailable" };
  }

  const text = fetched.response.body.toString("utf8");
  const isHtml = /^(?:text\/html|application\/xhtml\+xml)\b/.test(fetched.response.contentType);
  const tables = isHtml
    ? extractHtmlDataTables(text)
    : [parseCsvTable(text)].filter((table): table is WebSearchTable => !!table);
  if (!tables.length) return { status: "no-table" };

  const title = isHtml ? pageTitle(text, fetched.finalUrl) : fetched.finalUrl;
  const metricPrompt = prompt.replace(/https?:\/\/[^\s<>()]+/gi, " ");
  const tableHints = tables.flatMap((table) => [table.caption, ...table.headers]).join(" ");
  const source: WebSearchResult = {
    title,
    url: fetched.finalUrl,
    snippet: `Table supplied by the user. ${tableHints}`.slice(0, 500),
    content: `Values were extracted from the link supplied by the user. They were not independently verified.\n\n${serializeTables(tables)}`,
    tables,
    publishedAt: now.toISOString(),
    qualityScore: 0,
  };
  return {
    status: "ready",
    source,
    chartPrompt: `${metricPrompt} ${tableHints}`.trim(),
  };
}
