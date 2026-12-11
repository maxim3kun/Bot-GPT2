import { createHash } from "node:crypto";
import type { CatalogResource, StopCollection, TransportLocation } from "./public-transport.js";
import { normalizeTransitText, routeMatchesRequested, type TransitMode } from "./transport-query.js";
import { GtfsRangeArchive } from "./gtfs-range.js";
import { resourceVersion } from "./transport-metadata-cache.js";
import { TransportDataError } from "./transport-data-error.js";
import { inBounds } from "./quebec-sources.js";
import { referenceTable, type ReferenceRoute, type ReferenceStop } from "./transport-reference-tables.js";
import { routeTypeToMode, type GtfsRouteAtStops } from "./gtfs-realtime.js";
import type { GeocodeResult } from "./national-gtfs-config.js";
import { queueGeocode, scheduleMetadataRefresh } from "./national-gtfs-cache.js";
import { NationalGtfsTransportClientCatalog } from "./national-gtfs-client-catalog.js";
import { recordUsage } from "../lib/bot-stats.js";

export class NationalGtfsTransportClientTables extends NationalGtfsTransportClientCatalog {
  private async geocode(place: string): Promise<TransportLocation[]> {
    const searchPlace = this.territory === "ua" && /^(?:lviv|lvov|lwow)$/.test(normalizeTransitText(place))
      ? "Львів" : place;
    const query = normalizeTransitText(searchPlace);
    if (query.length < 2 || query.length > 100) return [];
    return this.metadata.get<TransportLocation[]>({
      territory: this.territory, provider: "nominatim", kind: "locations",
      source: `settlements:${query}`, version: "nominatim-settlements-v1",
    }, 24 * 60 * 60_000, () => queueGeocode(async () => {
      const url = new URL("https://nominatim.openstreetmap.org/search");
      url.searchParams.set("q", searchPlace);
      url.searchParams.set("format", "jsonv2");
      url.searchParams.set("addressdetails", "1");
      url.searchParams.set("limit", "15");
      url.searchParams.set("countrycodes", this.territory);
      const response = await this.fetcher(url.href, {
        headers: { accept: "application/json", "user-agent": "MaximeGPT public transport/1.0" },
        signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok) throw new TransportDataError("Le géocodage OpenStreetMap est temporairement indisponible.");
      if (Number(response.headers.get("content-length")) > 1024 * 1024) {
        await response.body?.cancel();
        throw new TransportDataError("La réponse de géocodage dépasse sa limite de taille.");
      }
      const body = await response.text();
      if (Buffer.byteLength(body) > 1024 * 1024) throw new TransportDataError("La réponse de géocodage dépasse sa limite de taille.");
      let results: GeocodeResult[];
      try { results = JSON.parse(body) as GeocodeResult[]; }
      catch { throw new TransportDataError("La réponse de géocodage est illisible."); }
      if (!Array.isArray(results)) throw new TransportDataError("La réponse de géocodage est invalide.");
      recordUsage("nominatim");
      const places = results.flatMap(result => {
        const normalizedName = normalizeTransitText(result.name ?? "");
        const resultClass = result.class ?? result.category;
        const place = resultClass === "place" &&
          ["city", "town", "village", "municipality", "hamlet"].includes(result.type ?? "");
        // Nominatim sometimes represents major cities as administrative boundary
        // relations rather than `place=city` nodes (e.g. Dublin and Luxembourg).
        const cityBoundary = result.type === "administrative" && normalizedName === query &&
          (resultClass === "boundary" || this.territory === "ua" && result.address?.country_code === "ua");
        if (!place && !cityBoundary) return [];
        const latitude = Number(result.lat), longitude = Number(result.lon);
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
          !inBounds(this.config.bounds, latitude, longitude)) return [];
        const name = result.name?.trim() || result.display_name?.split(",")[0]?.trim() || "";
        if (!name) return [];
        const county = result.address?.county || result.address?.state;
        const id = `osm:${this.territory}:${result.type}:${createHash("sha256")
          .update(`${normalizeTransitText(name)}:${latitude.toFixed(5)}:${longitude.toFixed(5)}`).digest("hex").slice(0, 16)}`;
        const countryName = this.territory === "ie" ? "Irlande" : this.territory === "lu" ? "Luxembourg" :
          this.territory === "ch" ? "Suisse" : this.territory === "is" ? "Islande" :
            this.territory === "lv" ? "Lettonie" : this.territory === "cz" ? "Tchéquie" :
              this.territory === "pt" ? "Portugal" : this.territory === "au" ? "Australie" : "Ukraine";
        return [{ id, name, label: [name, county, countryName]
          .filter(Boolean).join(" · "), latitude, longitude, territory: this.territory }];
      });
      const exact = places.filter(location => normalizeTransitText(location.name) === query);
      return (exact.length ? exact : places).slice(0, 25);
    }));
  }

  municipalities(place: string): Promise<TransportLocation[]> { return this.geocode(place); }

  protected async routeTable(resource: CatalogResource): Promise<ReferenceRoute[]> {
    const result = await this.metadata.staleWhileRevalidate<ReferenceRoute[]>({
      territory: this.territory, provider: this.config.provider, kind: "routes",
      source: `routes:${resource.id}`, version: resourceVersion(resource),
    }, 6 * 60 * 60_000, 7 * 24 * 60 * 60_000, async () => {
      const request = (range: string, validator?: Record<string, string>) =>
        this.rangeResponse(resource, range, validator);
      return referenceTable(resource, "routes.txt", request, async () => {
        throw new TransportDataError("Le catalogue des lignes exige la lecture bornée du flux GTFS.");
      });
    }, scheduleMetadataRefresh);
    return result.value;
  }

  async referenceRoutes(resource: CatalogResource): Promise<ReferenceRoute[]> { return this.routeTable(resource); }

  async discoverRoutesAtStops(resource: CatalogResource, stopIds: ReadonlySet<string>, mode: TransitMode,
    requestedLine = ""): Promise<GtfsRouteAtStops[]> {
    if (!stopIds.size) return [];
    const stopKey = createHash("sha256").update([...stopIds].sort().join("\n")).digest("hex");
    const result = await this.metadata.staleWhileRevalidate<GtfsRouteAtStops[]>({
      territory: this.territory, provider: this.config.provider, kind: "routes",
      source: `nearby-routes:${resource.id}:${mode}:${normalizeTransitText(requestedLine)}:${stopKey}`,
      version: resourceVersion(resource),
    }, 60 * 60_000, 7 * 24 * 60 * 60_000,
    () => this.scanRoutesAtStops(resource, stopIds, mode, requestedLine), scheduleMetadataRefresh);
    return result.value;
  }

  private async scanRoutesAtStops(resource: CatalogResource, stopIds: ReadonlySet<string>, mode: TransitMode,
    requestedLine = ""): Promise<GtfsRouteAtStops[]> {
    if (!stopIds.size) return [];
    const archive = new GtfsRangeArchive((range, validator) => this.rangeResponse(resource, range, validator));
    await archive.open();
    const routes = new Map<string, { shortName: string; longName: string; mode: TransitMode; stopIds: Set<string> }>();
    if (!await archive.rows("routes.txt", row => {
      const routeMode = routeTypeToMode(Number(row.route_type));
      const id = row.route_id?.trim() ?? "";
      if (!id || routeMode !== mode || requestedLine &&
        !routeMatchesRequested(id, row.route_short_name ?? "", row.route_long_name ?? "", requestedLine)) return;
      if (routes.size >= 60_000) throw new TransportDataError("Le catalogue national dépasse sa limite de lignes.");
      routes.set(id, { shortName: row.route_short_name ?? "", longName: row.route_long_name ?? "",
        mode, stopIds: new Set() });
    })) throw new TransportDataError("Le flux national ne contient pas de table de lignes.");
    if (!routes.size) return [];

    const tripRoutes = new Map<string, string>();
    if (!await archive.rows("trips.txt", row => {
      const trip = row.trip_id?.trim() ?? "", route = row.route_id?.trim() ?? "";
      if (!trip || !routes.has(route)) return;
      if (tripRoutes.size >= 400_000) throw new TransportDataError("Le catalogue national dépasse sa limite de courses.");
      tripRoutes.set(trip, route);
    })) throw new TransportDataError("Le flux national ne contient pas de table de courses.");

    if (!await archive.rows("stop_times.txt", row => {
      const stop = row.stop_id?.trim() ?? "";
      if (!stopIds.has(stop)) return;
      const routeId = tripRoutes.get(row.trip_id?.trim() ?? "");
      if (routeId) routes.get(routeId)?.stopIds.add(stop);
    })) throw new TransportDataError("Le flux national ne contient pas de table de passages.");
    return [...routes].flatMap(([routeId, route]) => route.stopIds.size
      ? [{ routeId, shortName: route.shortName, longName: route.longName, mode: route.mode, stopIds: [...route.stopIds] }]
      : []);
  }

  protected async routeStopIndex(resource: CatalogResource, mode: TransitMode): Promise<GtfsRouteAtStops[]> {
    const result = await this.metadata.staleWhileRevalidate<GtfsRouteAtStops[]>({
      territory: this.territory, provider: this.config.provider, kind: "routes",
      source: `route-stop-index:${resource.id}:${mode}`, version: resourceVersion(resource),
    }, 24 * 60 * 60_000, 7 * 24 * 60 * 60_000, async () => {
      const stops = await this.stopTable(resource);
      return this.scanRoutesAtStops(resource, new Set(stops.map(stop => stop.id)), mode);
    });
    return result.value;
  }

  protected async stopTable(resource: CatalogResource): Promise<ReferenceStop[]> {
    const result = await this.metadata.staleWhileRevalidate<ReferenceStop[]>({
      territory: this.territory, provider: this.config.provider, kind: "stops",
      source: `stops:${resource.id}`, version: resourceVersion(resource),
    }, 6 * 60 * 60_000, 7 * 24 * 60 * 60_000, async () => {
      const request = (range: string, validator?: Record<string, string>) =>
        this.rangeResponse(resource, range, validator);
      const stops = await referenceTable<ReferenceStop>(resource, "stops.txt", request, async () => {
        throw new TransportDataError("Le catalogue des arrêts exige la lecture bornée du flux GTFS.");
      });
      return stops.filter(stop => inBounds(this.config.bounds, stop.latitude, stop.longitude));
    }, scheduleMetadataRefresh);
    return result.value;
  }

  async referenceStops(resource: CatalogResource): Promise<ReferenceStop[]> { return this.stopTable(resource); }

  async nearbyStopsForResources(latitude: number, longitude: number, resources: CatalogResource[]): Promise<StopCollection> {
    const features: NonNullable<StopCollection["features"]> = [];
    const failures: number[] = [];
    const latRadius = 0.025, lonRadius = latRadius / Math.max(0.2, Math.cos(latitude * Math.PI / 180));
    for (const resource of resources) {
      try {
        const stops = await this.stopTable(resource);
        for (const stop of stops) if (Math.abs(stop.latitude - latitude) <= latRadius &&
          Math.abs(stop.longitude - longitude) <= lonRadius) {
          features.push({ properties: { resource_id: resource.id, stop_id: stop.id, stop_name: stop.name, location_type: stop.type } });
        }
      } catch { failures.push(resource.id); }
    }
    return { features, unavailableResourceIds: failures };
  }

  async nearbyStops(latitude: number, longitude: number): Promise<StopCollection> {
    const catalog = await this.getCatalog();
    return this.nearbyStopsForResources(latitude, longitude, catalog.flatMap(dataset => dataset.resources));
  }
}
