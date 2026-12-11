import { createHash } from "node:crypto";
import type { CatalogDataset, CatalogResource, StopCollection, TransportLocation } from "./public-transport.js";
import { normalizeTransitText, routeMatchesRequested, type TransitMode } from "./transport-query.js";
import { selectiveGtfs, type GtfsSelection } from "./gtfs-selective.js";
import { TransportMetadataCache, resourceVersion } from "./transport-metadata-cache.js";
import { TransportDataError } from "./transport-data-error.js";
import { inBounds } from "./quebec-sources.js";
import type { TransportProvider } from "./transport-provider.js";
import { localDate, type GtfsRouteAtStops } from "./gtfs-realtime.js";
import { buildJourneyIndex, type JourneyIndex } from "./gtfs-journey.js";
import type { TransportRegion, GeoJsonBoundary } from "./transport-regions.js";
import { irelandCountyFromSearch, irelandCountyByCode } from "./ireland-regions.js";
import { nationalTimezone, nationalTimezoneMatches, type GeocodeResult } from "./national-gtfs-config.js";
import { packNationalJourney, unpackNationalJourney, queueGeocode, scheduleMetadataRefresh,
  type PackedNationalJourney } from "./national-gtfs-cache.js";
import { boundedJson, insideBoundary, prepareBoundary, validBoundary } from "./national-gtfs-boundary.js";
import { NationalGtfsTransportClientTables } from "./national-gtfs-client-tables.js";
import { recordUsage } from "../lib/bot-stats.js";

export class NationalGtfsTransportClient extends NationalGtfsTransportClientTables implements TransportProvider {
  async staticFeed(resource: CatalogResource, selection?: GtfsSelection): Promise<Uint8Array> {
    if (!selection) {
      throw new TransportDataError("Une ligne doit être sélectionnée pour extraire un horaire national sans télécharger l’archive complète.");
    }
    if (this.territory === "pt") {
      const bytes = await this.smallLisbonFeed(resource);
      const validator = `"${createHash("sha256").update(bytes).digest("hex").slice(0, 32)}"`;
      const localRange = async (range: string, headers?: Record<string, string>) => {
        if (headers?.["if-match"] && headers["if-match"] !== validator) return new Response(null, { status: 412 });
        const suffix = range.match(/^bytes=-(\d+)$/);
        const explicit = range.match(/^bytes=(\d+)-(\d+)$/);
        if (!suffix && !explicit) return new Response(null, { status: 416 });
        const start = suffix ? Math.max(0, bytes.length - Number(suffix[1])) : Number(explicit![1]);
        const end = suffix ? bytes.length - 1 : Math.min(bytes.length - 1, Number(explicit![2]));
        if (start >= bytes.length || end < start) return new Response(null, { status: 416 });
        return new Response(bytes.slice(start, end + 1), { status: 206, headers: {
          "content-range": `bytes ${start}-${end}/${bytes.length}`, etag: validator,
        } });
      };
      return selectiveGtfs(localRange, { ...selection, serviceWindowFrom: Math.floor(this.now() / 1000) });
    }
    return selectiveGtfs((range, validator) => this.rangeResponse(resource, range, validator), {
      ...selection, serviceWindowFrom: Math.floor(this.now() / 1000),
    });
  }

  async journeyIndex(resource: CatalogResource, routeId: string, mode: TransitMode): Promise<JourneyIndex> {
    const result = await this.metadata.staleWhileRevalidateMemory<PackedNationalJourney>({
      territory: this.territory, provider: this.config.provider, kind: "journeyIndexes",
      source: `gtfs-journey:${resource.id}:${routeId}:${mode}`, version: resourceVersion(resource),
    }, 6 * 60 * 60_000, 7 * 24 * 60 * 60_000, async () => {
      const index = await buildJourneyIndex(await this.staticFeed(resource, { mode, routeId }), routeId);
      if (!index.metadata.timezone) throw new TransportDataError("Le flux ne précise pas de fuseau horaire utilisable; horaires non confirmés.");
      new Intl.DateTimeFormat("fr", { timeZone: index.metadata.timezone }).format(0);
      if (!nationalTimezoneMatches(this.territory, index.metadata.timezone)) {
        throw new TransportDataError(`Le fuseau du flux ne correspond pas à ${nationalTimezone(this.territory)}; horaires non confirmés.`);
      }
      index.metadata.timezone = nationalTimezone(this.territory);
      const services = new Set([...index.metadata.trips.values()].map(trip => trip.serviceId));
      const end = [...index.metadata.calendars].filter(([id]) => services.has(id)).map(([, calendar]) => calendar.endDate)
        .concat([...index.metadata.calendarExceptions].filter(([key, type]) =>
          type === 1 && services.has(key.slice(9))).map(([key]) => key.slice(0, 8))).sort().at(-1);
      const today = localDate(Math.floor(this.now() / 1000), index.metadata.timezone).replaceAll("-", "");
      if (end && end < today) {
        index.sourceWarning = `Données périmées : calendrier publié jusqu’au ${end.slice(6)}/${end.slice(4, 6)}/${end.slice(0, 4)}. Desserte actuelle non confirmée.`;
      }
      if ([...(index.frequencies?.values() ?? [])].some(entries => entries.some(entry => !entry.exact))) {
        index.sourceWarning = [index.sourceWarning,
          "Fréquences non exactes publiées : aucun horaire précis n’est inventé à partir d’un intervalle."].filter(Boolean).join(" ");
      }
      return packNationalJourney(index);
    }, scheduleMetadataRefresh);
    const index = unpackNationalJourney(result.value);
    if (result.stale) index.sourceWarning = [index.sourceWarning,
      "La copie d’horaire en cache est conservée pendant l’actualisation de la source."].filter(Boolean).join(" ");
    return index;
  }

  async realtimeFeed(): Promise<Uint8Array> {
    throw new TransportDataError("Aucun flux temps réel public validé n’est configuré pour cette source.");
  }

  async networks(city: TransportLocation, mode: TransitMode): Promise<CatalogDataset[]> {
    const catalog = await this.getCatalog();
    const inArea = catalog.filter(dataset => dataset.territory === city.territory && dataset.bounds &&
      inBounds(dataset.bounds, city.latitude, city.longitude));
    if (!inArea.length) {
      throw new TransportDataError(`Cette source ne couvre pas ${city.name}. Choisis une ville dans la zone indiquée.`);
    }
    const datasets: CatalogDataset[] = [];
    const supported = new Set<TransitMode>();
    for (const dataset of inArea) {
      const modes = new Set<TransitMode>();
      const resources: CatalogResource[] = [];
      for (const resource of dataset.resources.filter(item => item.is_available)) {
        const declared = resource.modes ?? dataset.modes;
        let resourceModes: TransitMode[];
        if (declared?.length) {
          resourceModes = declared.filter((value): value is TransitMode =>
            ["bus", "metro", "tram", "rail"].includes(value));
        } else {
          resourceModes = [...new Set((await this.routeTable(resource)).flatMap(route => route.mode ? [route.mode] : []))];
        }
        for (const value of resourceModes) modes.add(value);
        if (resourceModes.includes(mode)) resources.push({ ...resource, modes: resourceModes });
      }
      for (const value of modes) supported.add(value);
      if (!modes.has(mode)) continue;
      datasets.push({ ...dataset, modes: [...modes], resources });
    }
    if (!supported.has(mode)) {
      const names = [...supported].map(value => ({ bus: "bus", metro: "métro", tram: "tram", rail: "train" })[value]);
      throw new TransportDataError(names.length
        ? `Ce mode n’est pas publié près de ${city.name}. Modes confirmés : ${names.join(", ")}.`
        : `Aucun mode exploitable n’est confirmé près de ${city.name} dans les zones couvertes.`);
    }
    return datasets;
  }

  async availableModes(): Promise<TransitMode[]> {
    const catalog = await this.getCatalog();
    const declared = new Set<TransitMode>();
    for (const dataset of catalog) for (const resource of dataset.resources) {
      for (const value of resource.modes ?? dataset.modes ?? []) {
        if (["bus", "metro", "tram", "rail"].includes(value)) declared.add(value as TransitMode);
      }
    }
    if (declared.size) return [...declared].sort((a, b) => a.localeCompare(b));
    const modes = new Set<TransitMode>();
    for (const dataset of catalog) for (const resource of dataset.resources) {
      for (const route of await this.routeTable(resource)) if (route.mode) modes.add(route.mode);
    }
    return [...modes].sort((a, b) => a.localeCompare(b));
  }

  region(place: string): TransportRegion | null {
    if (this.territory !== "ie") return null;
    const county = irelandCountyFromSearch(place);
    return county ? { code: county.code, name: county.osmName, parentName: county.province,
      territory: "ie", departmentCodes: [], epciCodes: [] } : null;
  }

  private async countyBoundary(region: TransportRegion): Promise<GeoJsonBoundary> {
    if (this.territory !== "ie" || region.territory !== "ie") {
      throw new TransportDataError("Les limites par comté ne sont pas disponibles pour ce territoire.");
    }
    const county = irelandCountyByCode(region.code);
    if (!county) throw new TransportDataError("Le comté choisi n’est pas reconnu dans le référentiel irlandais.");
    return queueGeocode(async () => {
      const url = new URL("https://nominatim.openstreetmap.org/search");
      url.searchParams.set("q", `${county.osmName}, Ireland`);
      url.searchParams.set("format", "jsonv2");
      url.searchParams.set("addressdetails", "1");
      url.searchParams.set("polygon_geojson", "1");
      url.searchParams.set("limit", "3");
      url.searchParams.set("countrycodes", "ie");
      const response = await this.fetcher(url.href, {
        headers: { accept: "application/json", "user-agent": "MaximeGPT public transport/1.0" },
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new TransportDataError("Les limites du comté sont temporairement indisponibles.");
      const results = await boundedJson<GeocodeResult[]>(response, 3 * 1024 * 1024);
      if (!Array.isArray(results)) throw new TransportDataError("Le référentiel des comtés est illisible.");
      recordUsage("nominatim");
      const result = results.find(item => normalizeTransitText(item.name ?? "") === normalizeTransitText(county.osmName) &&
        (item.category ?? item.class) === "boundary" && item.type === "administrative" &&
        item.addresstype === "county" && item.address?.country_code === "ie" &&
        normalizeTransitText(item.address.region ?? "") === normalizeTransitText(county.province));
      if (!result || !validBoundary(result.geojson)) {
        throw new TransportDataError(`La limite officielle de ${county.osmName} n’a pas pu être vérifiée.`);
      }
      return result.geojson;
    });
  }

  async routesInRegion(resource: CatalogResource, region: TransportRegion, mode: TransitMode, requestedLine = ""):
    Promise<GtfsRouteAtStops[]> {
    if (region.territory !== this.territory || this.territory !== "ie") {
      throw new TransportDataError("Le découpage par zones n’est pas disponible pour cette source.");
    }
    const stopCollection = await this.metadata.get<StopCollection>({
      territory: this.territory, provider: this.config.provider, kind: "nearby",
      source: `county-stops:${resource.id}:${region.code}`, version: resourceVersion(resource),
    }, 24 * 60 * 60_000, async () => {
      const boundary = await this.countyBoundary(region);
      const preparedBoundary = prepareBoundary(boundary);
      const stops = await this.stopTable(resource);
      return { features: stops.filter(stop => ![2, 3, 4].includes(stop.type) &&
        insideBoundary(preparedBoundary, stop.latitude, stop.longitude)).map(stop => ({
          properties: { resource_id: resource.id, stop_id: stop.id, stop_name: stop.name, location_type: stop.type },
        })) };
    });
    const stopIds = new Set((stopCollection.features ?? []).flatMap(feature =>
      feature.properties?.stop_id ? [feature.properties.stop_id] : []));
    if (!stopIds.size) return [];
    return this.metadata.get<GtfsRouteAtStops[]>({
      territory: this.territory, provider: this.config.provider, kind: "routes",
      source: `county-routes:${resource.id}:${region.code}:${mode}:${normalizeTransitText(requestedLine)}`,
      version: resourceVersion(resource),
    }, 60 * 60_000, async () => {
      const allRoutes = await this.routeStopIndex(resource, mode);
      return allRoutes.flatMap(route => {
        if (requestedLine && !routeMatchesRequested(route.routeId, route.shortName, route.longName, requestedLine)) return [];
        const countyStops = route.stopIds.filter(stopId => stopIds.has(stopId));
        return countyStops.length ? [{ ...route, stopIds: countyStops }] : [];
      });
    });
  }

  async prewarmRegionIndex(mode: TransitMode): Promise<void> {
    if (this.territory !== "ie") return;
    const catalog = await this.getCatalog();
    const resource = catalog.flatMap(dataset => dataset.resources).find(item => item.is_available);
    if (!resource) throw new TransportDataError("Le flux GTFS irlandais est indisponible.");
    await this.routeStopIndex(resource, mode);
  }
}

export class IrelandTransportClient extends NationalGtfsTransportClient {
  constructor(fetcher: typeof fetch = fetch, now: () => number = Date.now, metadata?: TransportMetadataCache) {
    super("ie", fetcher, now, metadata);
  }
}

export class LuxembourgTransportClient extends NationalGtfsTransportClient {
  constructor(fetcher: typeof fetch = fetch, now: () => number = Date.now, metadata?: TransportMetadataCache) {
    super("lu", fetcher, now, metadata);
  }
}

export class SwitzerlandTransportClient extends NationalGtfsTransportClient {
  constructor(fetcher: typeof fetch = fetch, now: () => number = Date.now, metadata?: TransportMetadataCache) {
    super("ch", fetcher, now, metadata);
  }
}

