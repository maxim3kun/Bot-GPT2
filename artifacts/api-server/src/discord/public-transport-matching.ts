import { normalizeTransitText, type TransitMode } from "./transport-query.js";
import type { CatalogResource } from "./public-transport-types.js";

export function normalizeMode(value: string): string {
  return normalizeTransitText(value).replace(/[^a-z0-9]+/g, "");
}

export function modeMatches(mode: TransitMode | null, values: string[] | undefined): boolean {
  if (!mode || !values?.length) return true;
  const normalized = values.map(normalizeMode);
  const accepted: Record<TransitMode, string[]> = {
    bus: ["bus"],
    metro: ["metro", "subway", "underground"],
    rail: ["rail", "train", "rer", "ter", "transilien", "longdistance", "regionalrail"],
    tram: ["tram", "tramway", "streetcar"],
  };
  return normalized.some((value) => accepted[mode].some((candidate) => value.includes(candidate)));
}

export function stopScore(query: string, stopName: string): number {
  const ignored = new Set(["de", "du", "des", "la", "le", "les", "l", "a", "au", "aux", "et", "en", "france"]);
  const queryTokens = [...new Set(normalizeTransitText(query).split(/[^a-z0-9]+/).filter((token) => token && !ignored.has(token)))];
  if (!queryTokens.length) return 0;
  const stopTokens = normalizeTransitText(stopName).split(/[^a-z0-9]+/).filter(Boolean);
  if (normalizeTransitText(query) === normalizeTransitText(stopName)) return 1;
  const matches = queryTokens.filter((token) => stopTokens.some((candidate) =>
    candidate === token || candidate.startsWith(token) || token.startsWith(candidate),
  )).length;
  return matches / queryTokens.length;
}

export function isGtfsRealtimeResource(resource: CatalogResource): boolean {
  if (!resource.is_available || !normalizeMode(resource.format).includes("gtfsrt")) return false;
  const descriptor = normalizeTransitText(`${resource.title} ${resource.url}`);
  return !/(service alerts?|situation exchange|alertes?|vehicle.?positions?|position des vehicules|vehicule.?position)/.test(descriptor);
}

export function isStaticScheduleResource(resource: CatalogResource): boolean {
  if (!resource.is_available || normalizeMode(resource.format) !== "gtfs") return false;
  return !/\b(?:tad|flex)\b/i.test(normalizeTransitText(resource.title));
}

export function lineMatches(requestedLine: string, values: Array<string | undefined>): boolean {
  const line = normalizeTransitText(requestedLine);
  if (!line) return false;
  return values.some((value) => {
    const candidate = normalizeTransitText(value ?? "");
    if (!candidate) return false;
    if (/^\d+$/.test(line)) return new RegExp(`(^|\\D)${line}(\\D|$)`).test(candidate);
    return candidate.includes(line);
  });
}
