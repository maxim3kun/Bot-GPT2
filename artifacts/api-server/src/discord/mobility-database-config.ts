import type { TransportTerritory } from "./transport-provider.js";
import type { TransitMode } from "./transport-query.js";

export const API = "https://api.mobilitydatabase.org";
export const RESOURCE_PROVIDER = "mobilitydatabase";
export const MAX_FEED_BYTES = 80 * 1024 * 1024;
export const MAX_REALTIME_FEED_BYTES = 12 * 1024 * 1024;
export const PAGE_SIZE = 250;
export const MAX_CATALOG_FEEDS = 500;
export const MAX_VISIBLE_FEEDS = 20;
export const CACHE_FRESH_MS = 6 * 60 * 60_000;
export const CACHE_RETAIN_MS = 3 * 24 * 60 * 60_000;
export const SAFE_FEED_ID = /^[a-z0-9][a-z0-9._:-]{0,119}$/i;
export const COUNTRY_CODES: Partial<Record<TransportTerritory, string>> = {
  fr: "FR", qc: "CA", en: "GB", ie: "IE", lu: "LU", ch: "CH", no: "NO",
  is: "IS", sg: "SG", lv: "LV", cz: "CZ", pt: "PT", au: "AU", ua: "UA",
};
export const COUNTRY_LIST_CACHE_KEY = {
  territory: "mobility", provider: "mobilitydatabase", kind: "mobilityCountryDirectory",
  source: "country-locations", version: "v2",
} as const;
export const COUNTRY_COVERAGE_CACHE_KEY = {
  territory: "mobility", provider: "mobilitydatabase", kind: "mobilityCoverage",
  source: "verified-open-gtfs-routes-by-country", version: "v2",
} as const;
export const OPEN_LICENSES = new Set([
  "0bsd", "cc0-1.0", "cc-by-3.0", "cc-by-4.0", "cc-by-sa-3.0", "cc-by-sa-4.0",
  "odbl-1.0", "mit", "apache-2.0", "ogl-uk-3.0",
]);

export type BoundingBox = { minimum_latitude?: unknown; maximum_latitude?: unknown;
  minimum_longitude?: unknown; maximum_longitude?: unknown };
export type MobilityDataset = {
  id?: unknown; hosted_url?: unknown; downloaded_at?: unknown; service_date_range_end?: unknown;
  zipped_folder_size_mb?: unknown; bounding_box?: BoundingBox;
};
export type MobilityFeed = {
  id?: unknown; data_type?: unknown; name?: unknown; feed_name?: unknown; provider?: unknown;
  status?: unknown; official?: unknown; entity_types?: unknown; feed_references?: unknown;
  source_info?: { license_id?: unknown; license_is_spdx?: unknown; license_url?: unknown;
    producer_url?: unknown; authentication_type?: unknown };
  locations?: Array<{ country_code?: unknown }>;
  bounding_box?: BoundingBox;
  latest_dataset?: MobilityDataset;
};
export type TokenResponse = { access_token?: unknown; expiration_datetime_utc?: unknown };
export interface MobilityCountry { code: string; name: string }
export interface MobilityCountryCoverage {
  countries: Array<MobilityCountry & { covered: boolean; modes: TransitMode[]; routeCount: number }>;
  complete: boolean;
}
export interface MobilityRegionalIndex {
  boundaryId: string;
  incomplete: boolean;
  regions: Array<{ code: string; name: string; networkIds: string[] }>;
}
export type MobilityRegionIndexStatus = "building" | "ready" | "unavailable";
export type MobilityLocation = {
  location_type?: unknown; name?: unknown; country_code?: unknown; country_name?: unknown;
};
export type MobilityLocationPage = { total?: unknown; results?: unknown };
export type OSMResult = {
  lat?: unknown; lon?: unknown; name?: unknown; display_name?: unknown; class?: unknown; category?: unknown; type?: unknown;
  address?: {
    country_code?: unknown; state?: unknown; county?: unknown; house_number?: unknown; road?: unknown;
  };
};
