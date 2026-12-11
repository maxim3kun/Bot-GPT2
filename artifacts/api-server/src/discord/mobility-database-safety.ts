import { createHash } from "node:crypto";
import { isIP } from "node:net";
import type { CatalogDataset, CatalogResource } from "./public-transport.js";
import { OPEN_LICENSES, RESOURCE_PROVIDER, SAFE_FEED_ID, type BoundingBox, type MobilityFeed } from "./mobility-database-config.js";

export function isMobilityDatabaseResource(resource: CatalogResource): boolean {
  return resource.provider === RESOURCE_PROVIDER;
}

/** MobilityData-hosted archives only; never fetch the producer URL or an arbitrary redirect. */
export function safeMobilityDatasetUrl(value: string): URL {
  const url = new URL(value);
  const filePathParts = url.pathname.split("/").filter(Boolean);
  const isGoogleDataset = url.hostname === "storage.googleapis.com" &&
    (url.pathname.startsWith("/mobilitydata-datasets-prod/") ||
      url.pathname.startsWith("/storage/v1/b/mdb-latest/o/")) &&
    [...url.searchParams.keys()].every(key => key === "alt") &&
    (!url.searchParams.has("alt") || url.searchParams.get("alt") === "media");
  const isMobilityFilesDataset = url.hostname === "files.mobilitydatabase.org" &&
    filePathParts.length === 3 && filePathParts.every(part => /^[a-z0-9._-]+$/i.test(part)) &&
    /\.zip$/i.test(filePathParts[2] ?? "") && url.search === "";
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash ||
    !(isGoogleDataset || isMobilityFilesDataset)) {
    throw new Error("Mobility Database returned an unsupported hosted dataset URL");
  }
  return url;
}

export function safeMobilityRealtimeUrl(value: string): URL {
  const url = new URL(value);
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  const ipHostname = hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1) : hostname;
  if (url.protocol !== "https:" || (url.port && url.port !== "443") ||
    url.username || url.password || url.hash || url.href.length > 2_048 ||
    !hostname || isIP(ipHostname) || hostname === "localhost" ||
    hostname.endsWith(".localhost") || hostname.endsWith(".local") ||
    hostname.endsWith(".internal") || hostname.endsWith(".test")) {
    throw new Error("Mobility Database returned an unsupported public GTFS-Realtime URL");
  }
  return url;
}

export function mobilityRealtimeLink(staticFeedId: string, realtimeFeedId: string): string {
  return `mobilitydatabase-gtfs-rt:${encodeURIComponent(JSON.stringify([staticFeedId, realtimeFeedId]))}`;
}

export function mobilityRealtimeFeedIds(resource: CatalogResource): [string, string] | undefined {
  const prefix = "mobilitydatabase-gtfs-rt:";
  if (!resource.type?.startsWith(prefix)) return undefined;
  try {
    const value: unknown = JSON.parse(decodeURIComponent(resource.type.slice(prefix.length)));
    if (!Array.isArray(value) || value.length !== 2 ||
      typeof value[0] !== "string" || !SAFE_FEED_ID.test(value[0]) ||
      typeof value[1] !== "string" || !SAFE_FEED_ID.test(value[1])) return undefined;
    return [value[0], value[1]];
  } catch { return undefined; }
}

export function numericBounds(value: BoundingBox | undefined): CatalogDataset["bounds"] | undefined {
  const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined;
  const south = number(value?.minimum_latitude), north = number(value?.maximum_latitude);
  const west = number(value?.minimum_longitude), east = number(value?.maximum_longitude);
  if (south === undefined || north === undefined || west === undefined || east === undefined ||
    south < -90 || north > 90 ||
    west < -180 || east > 180 || south > north || west > east) return undefined;
  return [west, south, east, north];
}

export function boxIntersects(a: NonNullable<CatalogDataset["bounds"]>, b: NonNullable<CatalogDataset["bounds"]>) {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

export function licenseId(feed: MobilityFeed): string | undefined {
  const value = typeof feed.source_info?.license_id === "string"
    ? feed.source_info.license_id.trim().toLowerCase() : "";
  return feed.source_info?.license_is_spdx === true && OPEN_LICENSES.has(value) ? value : undefined;
}

export function resourceId(id: string): number {
  return -1 - createHash("sha256").update(`mobilitydatabase:${id}`).digest().readUIntBE(0, 6);
}
