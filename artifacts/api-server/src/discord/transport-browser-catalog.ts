import { isStaticScheduleResource, type CatalogDataset, type CatalogResource,
  type TransportLocation } from "./public-transport.js";
import { normalizeTransitText } from "./transport-query.js";

export const isPublicTimetableResource = (resource: CatalogResource) =>
  isStaticScheduleResource(resource) || resource.is_available &&
    ["netex", "lta bus routes"].includes(normalizeTransitText(resource.format));

export function publishedRouteCount(resource: CatalogResource): number {
  const stats = resource.metadata?.stats;
  const count = stats && typeof stats === "object" && "routes_count" in stats ? Number(stats.routes_count) : NaN;
  return Number.isFinite(count) && count > 0 ? count : Number.MAX_SAFE_INTEGER;
}

function frenchRegion(location: TransportLocation): string | undefined {
  if (location.territory !== "fr") return undefined;
  const context = location.label.split("—").at(-1)?.split(",").map(part => part.trim()).filter(Boolean);
  return context && context.length >= 3 ? context.at(-1) : undefined;
}

export function declaredRegionMatches(dataset: CatalogDataset, location: TransportLocation): boolean {
  const region = frenchRegion(location);
  if (!region) return true;
  const declared = dataset.covered_area?.filter(area => normalizeTransitText(area.type ?? "") === "region")
    .map(area => area.nom).filter((name): name is string => !!name);
  return !declared?.length || declared.some(name => normalizeTransitText(name) === normalizeTransitText(region));
}

export function isFranceWideNetwork(dataset: CatalogDataset): boolean {
  return dataset.covered_area?.some(area => area.type === "pays" &&
    (area.insee === "FR" || normalizeTransitText(area.nom ?? "") === "france")) ?? false;
}

export function publishedModes(resource: CatalogResource): string[] | undefined {
  const modes = resource.modes ?? resource.metadata?.modes;
  return Array.isArray(modes) && modes.every((mode) => typeof mode === "string") ? modes : undefined;
}
