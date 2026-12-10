import { createHash } from "node:crypto";
import { logger } from "../lib/logger.js";
import {
  decodeGtfsScheduledDepartures,
  parseGtfsRoutesAtStops,
  parseGtfsStaticMetadata,
  type GtfsRouteAtStops,
  type GtfsStaticMetadata,
  type ScheduledDepartures,
} from "./gtfs-realtime.js";
import { normalizeTransitText, type PublicTransportQuery } from "./transport-query.js";
import { normalizeCityName, resolveBusJourney } from "./bus-journey.js";
import { isIdfmGtfs, selectiveGtfs, type GtfsSelection } from "./gtfs-selective.js";
import { FranceLocations } from "./france-locations.js";
import { TransportMetadataCache, resourceVersion } from "./transport-metadata-cache.js";
import { regionName, type TransportRegion } from "./transport-regions.js";
import { referenceTable, streamedReferenceTable, type ReferenceRoute, type ReferenceStop } from "./transport-reference-tables.js";
import { MAX_STREAMED_GTFS_ARCHIVE_BYTES } from "./gtfs-journey.js";
import {
  GEOCODER_API,
  MAX_JSON_BYTES,
  MAX_REALTIME_FEED_BYTES,
  MAX_STATIC_FEED_BYTES,
  PAN_API,
  maxBytesExceeded,
  safeUrl,
} from "./public-transport-http.js";
import { isStaticScheduleResource } from "./public-transport-matching.js";
import type {
  CacheEntry,
  CatalogDataset,
  CatalogResource,
  GeocodeFeature,
  GeocodeResponse,
  StopCollection,
  TransportLocation,
} from "./public-transport-types.js";

export class FranceTransportClientCore {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly pending = new Map<string, Promise<unknown>>();
  private readonly staticFiles = new Map<string, { bytes: Uint8Array; expiresAt: number }>();
  private staticDownloads = 0;
  private readonly downloadQueue: Array<() => void> = [];
  private readonly locations = new FranceLocations((url, maxBytes) =>
    this.cached(`locations:${url}`, 6 * 60 * 60_000, () => this.fetchJson(url, maxBytes)));

  constructor(
    private readonly fetcher: typeof fetch = fetch,
    protected readonly now: () => number = Date.now,
    readonly metadata = new TransportMetadataCache(undefined, now),
  ) {}

  private async cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
    const currentTime = this.now();
    for (const [cacheKey, entry] of this.cache) {
      if (entry.expiresAt <= currentTime) this.cache.delete(cacheKey);
    }
    const existing = this.cache.get(key);
    if (existing && existing.expiresAt > currentTime) return existing.value as T;
    const inFlight = this.pending.get(key);
    if (inFlight) return inFlight as Promise<T>;

    const request = load().then((value) => {
      if (this.cache.size >= 500) this.cache.delete(this.cache.keys().next().value as string);
      this.cache.set(key, { value, expiresAt: this.now() + ttlMs });
      return value;
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, request);
    return request;
  }

  private async fetchPublic(url: string, accept: string, options: { headers?: Record<string, string>; timeoutMs?: number } = {}): Promise<Response> {
    let current = safeUrl(url);
    for (let redirect = 0; redirect <= 3; redirect++) {
      const response = await this.fetcher(current.href, {
        headers: { accept, "user-agent": "MaximeGPT public-transport lookup", ...options.headers },
        signal: AbortSignal.timeout(options.timeoutMs ?? 9_000),
        redirect: "manual",
      });
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => undefined);
      if (!location) throw new Error("Transport resource redirect is missing its target");
      current = safeUrl(new URL(location, current).href);
    }
    throw new Error("Transport resource exceeded the redirect limit");
  }

  private async fetchJson<T>(url: string, maxBytes = MAX_JSON_BYTES): Promise<T> {
    const response = await this.fetchPublic(url, "application/json");
    if (!response.ok) throw new Error(`Transport data request returned ${response.status}`);
    if (maxBytesExceeded(response, maxBytes)) throw new Error("Transport JSON response exceeds its size limit");
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) throw new Error("Transport JSON response exceeds its size limit");
    return JSON.parse(text) as T;
  }

  async fetchBytes(url: string, maxBytes: number): Promise<Uint8Array> {
    const response = await this.fetchPublic(url, "application/octet-stream, application/zip, application/x-protobuf, */*");
    if (!response.ok) throw new Error(`Transport feed request returned ${response.status}`);
    if (maxBytesExceeded(response, maxBytes)) throw new Error("Transport feed exceeds its size limit");
    const reader = response.body?.getReader();
    if (!reader) return new Uint8Array();
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > maxBytes) throw new Error("Transport feed exceeds its size limit");
        chunks.push(value);
      }
    } catch (error) {
      await reader.cancel().catch(() => undefined);
      throw error;
    } finally { reader.releaseLock(); }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return bytes;
  }

  getCatalog(): Promise<CatalogDataset[]> {
    return this.metadata.get({ territory: "fr", provider: "pan", kind: "catalog", source: `${PAN_API}/datasets`, version: "catalog-v1" },
      15 * 60_000, () => this.fetchJson<CatalogDataset[]>(`${PAN_API}/datasets`));
  }

  async region(place: string): Promise<TransportRegion | null> {
    if (!regionName(place) || /\d/.test(place)) return null;
    const areas = (source: string) => this.metadata.get<Array<{ code: string; nom: string; codesRegions?: string[] }>>(
      { territory: "fr", provider: "geo", kind: "areas", source, version: "administration-v1" },
      24 * 3600_000, () => this.fetchJson(source, 2_000_000));
    const regions = await areas("https://geo.api.gouv.fr/regions");
    const region = regions.find(r => regionName(r.nom) === regionName(place));
    if (!region) return null;
    const [departments, epcis] = await Promise.all([
      areas(`https://geo.api.gouv.fr/regions/${region.code}/departements`),
      areas("https://geo.api.gouv.fr/epcis?fields=code,nom,codesRegions,codesDepartements"),
    ]);
    return { code: region.code, name: region.nom, departmentCodes: departments.map(d => d.code),
      epciCodes: epcis.filter(e => e.codesRegions?.includes(region.code)).map(e => e.code) };
  }

  private referenceRequest(resource: CatalogResource) {
    let url = resource.url;
    try { if (resource.original_url) url = safeUrl(resource.original_url).href; } catch { /* Catalogue fallback. */ }
    return async (range: string, validator?: Record<string, string>) => {
      const response = await this.fetchPublic(url, "application/zip",
        { headers: { ...validator, range }, timeoutMs: 20_000 });
      const contentLength = Number(response.headers.get("content-length"));
      if (response.status === 200 && Number.isFinite(contentLength) && contentLength > MAX_STATIC_FEED_BYTES) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error("Transport source ignores ZIP ranges and exceeds the safe full-download limit");
      }
      return response;
    };
  }
  private isOuraReferenceFeed(resource: CatalogResource) {
    try {
      return !!resource.original_url && new URL(safeUrl(resource.original_url).href).hostname === "api.oura3.cityway.fr";
    } catch { return false; }
  }
  private async streamOuraRoutes(resource: CatalogResource): Promise<ReferenceRoute[]> {
    const url = safeUrl(resource.original_url ?? resource.url).href;
    const response = await this.fetchPublic(url, "application/zip", { timeoutMs: 120_000 });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`Oùra route catalogue request returned ${response.status}`);
    }
    const lengthHeader = response.headers.get("content-length");
    const declaredSize = lengthHeader ? Number(lengthHeader) : NaN;
    if (Number.isFinite(declaredSize) && declaredSize > MAX_STREAMED_GTFS_ARCHIVE_BYTES) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error("Oùra GTFS feed exceeds the streaming size limit");
    }
    if (!response.body) throw new Error("Oùra GTFS feed has no readable body");
    const { rows: routes, archiveBytes } = await streamedReferenceTable<ReferenceRoute>(resource, "routes.txt", response.body);
    const contentEncoding = response.headers.get("content-encoding");
    if (!contentEncoding && Number.isFinite(declaredSize) && declaredSize !== archiveBytes) {
      throw new Error("Oùra GTFS feed ended before its declared size");
    }
    return routes;
  }
  referenceRoutes(resource: CatalogResource): Promise<ReferenceRoute[]> {
    return this.metadata.get({ territory: "fr", provider: "pan", kind: "routes", source: `routes:${resource.id}`, version: resourceVersion(resource) },
      6 * 3600_000, () => referenceTable(resource, "routes.txt", this.referenceRequest(resource), () => this.staticFeed(resource),
        this.isOuraReferenceFeed(resource) ? () => this.streamOuraRoutes(resource) : undefined));
  }
  referenceStops(resource: CatalogResource): Promise<ReferenceStop[]> {
    return this.metadata.get({ territory: "fr", provider: "pan", kind: "stops", source: `stops:${resource.id}`, version: resourceVersion(resource) },
      6 * 3600_000, () => referenceTable(resource, "stops.txt", this.referenceRequest(resource), () => this.staticFeed(resource)));
  }

  async municipalities(place: string): Promise<TransportLocation[]> {
    const normalized = normalizeTransitText(place);
    return this.metadata.get({ territory: "fr", provider: "geo", kind: "locations",
      source: `commune-search:${normalized}`, version: "geo-api-v3" }, 24 * 3600_000, async () =>
      await this.locations.numeric(place) ?? this.locations.named(place));
  }

  async railLocations(place: string): Promise<TransportLocation[]> {
    const cities = await this.municipalities(place);
    return this.locations.stations(place, cities);
  }
  transportAnchor(city: TransportLocation): Promise<TransportLocation> { return this.locations.anchor(city); }

  async staticFeed(resource: CatalogResource, selection?: GtfsSelection): Promise<Uint8Array> {
    for (const [id, entry] of this.staticFiles) {
      if (entry.expiresAt <= this.now()) this.staticFiles.delete(id);
    }
    const supportsSelectiveDiscovery = !!selection?.discoveryStops?.length && /^gtfs$/i.test(resource.format);
    const selective = supportsSelectiveDiscovery || selection?.mode === "metro" && isIdfmGtfs(resource);
    const scope = selection?.discoveryStops
      ? `stops:${createHash("sha256").update([...selection.discoveryStops].sort().join("\n")).digest("hex").slice(0, 24)}`
      : normalizeTransitText(selection?.line ?? "*");
    let cacheId = selective ? `${resource.id}:${selection?.mode ?? "metro"}:${scope}` : String(resource.id);
    const hit = this.staticFiles.get(cacheId) ?? (selective ? this.staticFiles.get(String(resource.id)) : undefined);
    if (hit) return hit.bytes;
    const key = `static-file:${cacheId}`;
    const pending = this.pending.get(key);
    if (pending) return pending as Promise<Uint8Array>;
    const load = selective ? (async () => {
      try {
        const url = resource.original_url ?? resource.url;
        return await this.withStaticSlot(() => selectiveGtfs((range, validator) =>
          this.fetchPublic(url, "application/zip", { headers: { ...validator, range }, timeoutMs: 35_000 }),
        selection!));
      } catch (error) {
        if (!supportsSelectiveDiscovery) throw error;
        // Preserve coverage for feeds whose host does not implement HTTP ranges.
        cacheId = String(resource.id);
        logger.debug({ resourceId: resource.id, err: error }, "Selective GTFS discovery unavailable; downloading the full feed");
        return this.downloadStaticResource(resource);
      }
    })() : this.downloadStaticResource(resource);
    const request = load.then((bytes) => {
      // Binary feeds have their own small memory budget, not the generic 500-entry cache.
      if (bytes.length <= MAX_STATIC_FEED_BYTES) {
        let size = [...this.staticFiles.values()].reduce((sum, item) => sum + item.bytes.length, 0);
        while (size + bytes.length > MAX_STATIC_FEED_BYTES && this.staticFiles.size) {
          const id = this.staticFiles.keys().next().value!;
          size -= this.staticFiles.get(id)!.bytes.length;
          this.staticFiles.delete(id);
        }
        this.staticFiles.set(cacheId, { bytes, expiresAt: this.now() + 15 * 60_000 });
      }
      return bytes;
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, request);
    return request;
  }

  private async downloadStaticResource(resource: CatalogResource): Promise<Uint8Array> {
    // The catalogue redirect service can be slow/down while the published
    // operator URL still works. Apply the same allowlist to both paths.
    let direct: string | undefined;
    if (resource.original_url && resource.original_url !== resource.url) {
      try { direct = safeUrl(resource.original_url).href; } catch { /* Use the catalogue URL instead. */ }
    }
    if (direct) {
      try { return await this.downloadStatic(direct); }
      catch (error) {
        logger.debug({ resourceId: resource.id, err: error }, "Transport operator download unavailable; trying catalogue");
      }
    }
    return this.downloadStatic(resource.url);
  }

  private async downloadStatic(url: string): Promise<Uint8Array> {
    return this.withStaticSlot(() => this.fetchBytes(url, MAX_STATIC_FEED_BYTES));
  }

  private async withStaticSlot<T>(load: () => Promise<T>): Promise<T> {
    if (this.staticDownloads >= 1) {
      if (this.downloadQueue.length >= 8) throw new Error("Transport downloads are busy");
      await new Promise<void>((resolve) => this.downloadQueue.push(resolve));
    } else this.staticDownloads++;
    try {
      return await load();
    } finally {
      const next = this.downloadQueue.shift();
      if (next) next();
      else this.staticDownloads--;
    }
  }

  protected geocode(place: string, municipalityOnly = false): Promise<GeocodeFeature | null> {
    const url = new URL(GEOCODER_API);
    url.searchParams.set("q", place);
    url.searchParams.set("limit", "1");
    if (municipalityOnly) url.searchParams.set("type", "municipality");
    return this.cached(`geocode:${municipalityOnly ? "city" : "any"}:${normalizeTransitText(place)}`, 6 * 60 * 60_000, async () => {
      const result = await this.fetchJson<GeocodeResponse>(url.href, 1_000_000);
      return result.features?.[0] ?? null;
    });
  }

  private isExactCity(feature: GeocodeFeature | null, place: string): boolean {
    return feature?.properties?.type === "municipality" &&
      normalizeCityName(feature.properties.city ?? feature.properties.name ?? "") === normalizeCityName(place);
  }

  protected async locateCityOrStop(place: string): Promise<GeocodeFeature | null> {
    const city = await this.geocode(place, true);
    return this.isExactCity(city, place) ? city : this.geocode(place);
  }

  async resolveBusQuery(location: string, line: string): Promise<PublicTransportQuery> {
    const journey = await resolveBusJourney(location, async (name) => {
      const city = await this.geocode(name, true);
      return this.isExactCity(city, name) ? city!.properties!.city ?? city!.properties!.name ?? name : null;
    });
    return { ...journey, mode: "bus", line, allowNearbyStops: true };
  }

  nearbyStops(latitude: number, longitude: number, radius = 0.009): Promise<StopCollection> {
    const longitudeRadius = radius / Math.max(0.2, Math.cos(latitude * Math.PI / 180));
    const url = new URL(`${PAN_API}/gtfs-stops`);
    url.searchParams.set("south", String(latitude - radius));
    url.searchParams.set("north", String(latitude + radius));
    url.searchParams.set("west", String(longitude - longitudeRadius));
    url.searchParams.set("east", String(longitude + longitudeRadius));
    return this.metadata.get({ territory: "fr", provider: "pan", kind: "nearby", source: url.href, version: "stop-reference-v1" },
      60 * 60_000, () => this.fetchJson<StopCollection>(url.href, 15 * 1024 * 1024));
  }

  protected staticMetadata(resource: CatalogResource): Promise<GtfsStaticMetadata | null> {
    if (!resource.url || !resource.is_available) return Promise.resolve(null);
    return this.cached(`gtfs-static:${resource.id}`, 12 * 60 * 60_000, async () => {
      try {
        const bytes = await this.fetchBytes(resource.url, MAX_STATIC_FEED_BYTES);
        return parseGtfsStaticMetadata(bytes);
      } catch (error) {
        logger.debug({ resourceId: resource.id, err: error }, "GTFS static metadata unavailable");
        return null;
      }
    });
  }

  protected routesAtStops(resource: CatalogResource, stopIds: ReadonlySet<string>): Promise<GtfsRouteAtStops[]> {
    if (!resource.url || !isStaticScheduleResource(resource) || !stopIds.size) return Promise.resolve([]);
    const stopKey = [...stopIds].sort().join(",");
    return this.cached(`gtfs-routes:${resource.id}:${stopKey}`, 12 * 60 * 60_000, async () => {
      const bytes = await this.fetchBytes(resource.url, MAX_STATIC_FEED_BYTES);
      return parseGtfsRoutesAtStops(bytes, stopIds);
    }).catch((error) => {
      logger.debug({ resourceId: resource.id, err: error }, "GTFS routes at stops unavailable");
      return [];
    });
  }

  realtimeFeed(resource: CatalogResource): Promise<Uint8Array> {
    return this.cached(`gtfs-realtime:${resource.id}`, 12_000, () =>
      this.fetchBytes(resource.url, MAX_REALTIME_FEED_BYTES),
    );
  }

  protected scheduledDepartures(resource: CatalogResource, stopIds: ReadonlySet<string>, nowSeconds: number): Promise<ScheduledDepartures> {
    const stopKey = [...stopIds].sort().join(",");
    return this.cached(`gtfs-schedule:${resource.id}:${stopKey}`, 60_000, async () => {
      const bytes = await this.fetchBytes(resource.url, MAX_STATIC_FEED_BYTES);
      return decodeGtfsScheduledDepartures(bytes, stopIds, nowSeconds);
    });
  }
}
