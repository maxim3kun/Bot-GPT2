import { CivicSourceError, type CivicFetch } from "./civic-data-types.js";

export function parseJsonResponse<T>(text: string, url: string): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new CivicSourceError(`The public data provider returned invalid JSON for ${url}.`);
  }
}

export async function fetchJson<T>(
  url: string,
  fetcher: CivicFetch,
  timeoutMs = 12_000,
): Promise<T> {
  let response: Response;
  try {
    response = await fetcher(url, {
      headers: { accept: "application/json", "user-agent": "MaximeGPT civic information/1.0" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new CivicSourceError(`The public data provider could not be reached: ${url}`);
  }
  if (!response.ok) {
    throw new CivicSourceError(
      `The public data provider returned HTTP ${response.status}: ${url}`,
      response.status === 404 && /\/PublicHolidays\//.test(url) ? "unsupported" : "unavailable",
    );
  }
  const text = await response.text();
  if (text.length > 2_000_000) {
    throw new CivicSourceError(`The public data provider returned an oversized response: ${url}`);
  }
  return parseJsonResponse<T>(text, url);
}

export function normalizePlace(value: string): string {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase()
    .replace(/[’']/g, " ").replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

export function asText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (value && typeof value === "object") {
    const row = value as Record<string, unknown>;
    if (typeof row["#text"] === "string") return row["#text"];
    if (typeof row.value === "string") return row.value;
  }
  return "";
}
