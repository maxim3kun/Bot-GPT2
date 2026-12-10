import type { RealtimeDeparture, ScheduledDepartures } from "./gtfs-realtime.js";
import type { TransportTerritory } from "./transport-provider.js";
import type { Bounds } from "./quebec-sources.js";

export interface CatalogResource {
  id: number;
  provider?: string;
  title: string;
  format: string;
  type?: string;
  url: string;
  original_url?: string;
  is_available: boolean;
  modes?: string[];
  updated?: string;
  /** Catalogue identity, pinned before live downloads update the displayed Last-Modified date. */
  referenceVersion?: string;
  metadata?: Record<string, unknown>;
}

export interface CatalogDataset {
  id: string;
  title: string;
  slug: string;
  page_url: string;
  type: string;
  licence: string;
  resources: CatalogResource[];
  territory?: TransportTerritory;
  bounds?: Bounds;
  modes?: string[];
  limitations?: string[];
  publisher?: { name?: string } | string;
  covered_area?: Array<{ insee?: string; nom?: string; type?: string }>;
}

export interface CatalogStop {
  properties?: {
    resource_id?: number;
    stop_id?: string;
    stop_name?: string;
    location_type?: number;
    dataset_title?: string;
  };
}

export interface StopCollection {
  features?: CatalogStop[];
  unavailableResourceIds?: number[];
}

export interface GeocodeFeature {
  geometry?: { coordinates?: [number, number] };
  properties?: { type?: string; city?: string; label?: string; name?: string; citycode?: string; postcode?: string; context?: string; depcode?: string };
}

export interface GeocodeResponse {
  features?: GeocodeFeature[];
}

export interface ResolvedStopGroup {
  dataset: CatalogDataset;
  staticResource: CatalogResource;
  stopIds: Set<string>;
  stopName: string;
  score: number;
}

export interface FeedResult {
  departures: RealtimeDeparture[];
  updatedAt: number | null;
  timezone: string;
  sourceName: string;
  sourceUrl: string;
  stopName: string;
  stale: boolean;
}

export interface ScheduleResult extends ScheduledDepartures {
  sourceName: string;
  sourceUrl: string;
  stopName: string;
}

export interface BusLineListing {
  label: string;
  stopNames: string[];
}

export interface BusNetworkListing {
  area: string;
  title: string;
  realtime: boolean;
  lines: BusLineListing[];
}

export interface SearchCandidate {
  group: ResolvedStopGroup;
  resources: CatalogResource[];
  staticResource?: CatalogResource;
}

export interface TransportStopChoice {
  value: string;
  label: string;
  description: string;
}

export interface TransportSource {
  name: string;
  url: string;
  updated?: string;
  attribution?: string;
  limitations?: string[];
}

export interface TransportLocation {
  id: string;
  name: string;
  label: string;
  area?: string;
  mobilityCountryCode?: string;
  latitude: number;
  longitude: number;
  territory?: TransportTerritory;
  kind?: "station" | "address";
}

export type TransportSearchResult =
  | { kind: "answer"; content: string; source?: TransportSource }
  | { kind: "choose-stop"; content: string; choices: TransportStopChoice[] };

export type CacheEntry = { expiresAt: number; value: unknown };
