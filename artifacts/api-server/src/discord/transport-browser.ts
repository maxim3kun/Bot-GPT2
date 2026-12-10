import {
  FranceTransportClient, isStaticScheduleResource, isGtfsRealtimeResource, modeMatches,
  type CatalogResource, type CatalogDataset, type TransportLocation, type TransportSource,
} from "./public-transport.js";
import { normalizeTransitText, type TransitMode } from "./transport-query.js";
import {
  scanRoutesAtStops, buildJourneyIndex, journeyPairs, scheduledJourneys, realtimeJourneys,
  type JourneyIndex, type JourneyStop,
} from "./gtfs-journey.js";
import { logger } from "../lib/logger.js";
import { addConnections, connectionPaths } from "./gtfs-connections.js";
import { connectedJourneys, connectionCards } from "./transport-connections.js";
import { departureCards } from "./transport-presentation.js";
import { withArrivalApproximations } from "./transport-arrivals.js";
import type { APIEmbed } from "discord.js";
import { isIdfmGtfs, type GtfsSelection } from "./gtfs-selective.js";
import { IdfmLiveClient, idfmLineCode, idfmTimeAllowed, ruleActive, stopAffected, stopClosed, type IdfmTraffic } from "./idfm-live.js";
import { administrativeRegionCountryCode, administrativeRegionWithinTerritory, isMobilityTerritory,
  mobilityCountryCodeForTerritory, supportsAdministrativeRegionBrowsing, type TransportProvider,
  type TransportTerritory } from "./transport-provider.js";
import { QuebecTransportClient } from "./quebec-transport.js";
import { inBounds, sourceLimitations } from "./quebec-sources.js";
import { parseGtfsAlerts } from "./gtfs-alerts.js";
import { localDate, scheduledEpoch } from "./gtfs-realtime.js";
import { TransportDataError } from "./transport-data-error.js";
import { coveredFrenchRegions, isRegionName, regionalNetworks, type TransportRegion } from "./transport-regions.js";
import { resourceVersion } from "./transport-metadata-cache.js";
import { createHash } from "node:crypto";
import { routeMatchesRequested } from "./transport-query.js";
import { EnglandTransportClient } from "./england-transport.js";
import { IrelandTransportClient, LuxembourgTransportClient, NationalGtfsTransportClient, nationalSourceInfo,
  nationalTimezone, nationalTimezoneMatches, SwitzerlandTransportClient } from "./national-gtfs-transport.js";
import { NorwayNetexTransportClient } from "./norway-netex-transport.js";
import { IcelandGtfsTransportClient } from "./iceland-gtfs-transport.js";
import { SingaporeDataMallTransportClient } from "./singapore-datamall-transport.js";
import { isMobilityDatabaseResource, MobilityDatabaseTransportClient, type MobilityCountryCoverage } from "./mobility-database-transport.js";
import { administrativeRegions } from "./administrative-region-boundaries.js";

export interface TransportLine {
  routeId: string;
  label: string;
  description: string;
  mode: TransitMode;
  nearbyStopIds: string[];
  resource: CatalogResource;
  realtime: CatalogResource[];
  source: TransportSource;
  selection?: GtfsSelection;
  territory?: TransportTerritory;
  alerts?: CatalogResource[];
  allStops?: boolean;
}
export interface StopGroup { label: string; ids: string[]; viaTransfer?: boolean }
export interface LineListing { lines: TransportLine[]; unavailable: number; targeted?: boolean; networkScoped?: boolean;
  issues?: string[]; centerFallback?: boolean; refreshing?: boolean }
export interface TransportDepartureResult {
  content: string;
  source: TransportSource;
  embed?: APIEmbed;
  expandedEmbed?: APIEmbed;
  expandedContent?: string;
  hasMore?: boolean;
}
export interface TransportTimeOptions {
  serviceDate?: string;
  departureAfter?: number;
  arrivalBefore?: number;
  maxDurationSeconds?: number;
  connectionAfter?: number;
  minimumWaitSeconds?: number;
}
export const MODE_NAMES: Record<TransitMode, string> = { bus: "Bus", metro: "Métro", tram: "Tram", rail: "Train / RER" };
export const modeName = (mode: TransitMode, territory?: TransportTerritory) =>
  ((["qc", "en", "ie", "lu", "ch", "no", "sg", "lv", "cz", "pt", "au", "ua"].includes(territory ?? "") ||
    isMobilityTerritory(territory)) && mode === "rail") ? "Train" :
    territory === "qc" && mode === "tram" ? "Train léger / tram" : MODE_NAMES[mode];
const isPublicTimetableResource = (resource: CatalogResource) =>
  isStaticScheduleResource(resource) || resource.is_available &&
    ["netex", "lta bus routes"].includes(normalizeTransitText(resource.format));

function publishedRouteCount(resource: CatalogResource): number {
  const stats = resource.metadata?.stats;
  const count = stats && typeof stats === "object" && "routes_count" in stats ? Number(stats.routes_count) : NaN;
  return Number.isFinite(count) && count > 0 ? count : Number.MAX_SAFE_INTEGER;
}

function frenchRegion(location: TransportLocation): string | undefined {
  if (location.territory !== "fr") return undefined;
  const context = location.label.split("—").at(-1)?.split(",").map(part => part.trim()).filter(Boolean);
  return context && context.length >= 3 ? context.at(-1) : undefined;
}

function declaredRegionMatches(dataset: CatalogDataset, location: TransportLocation): boolean {
  const region = frenchRegion(location);
  if (!region) return true;
  const declared = dataset.covered_area?.filter(area => normalizeTransitText(area.type ?? "") === "region")
    .map(area => area.nom).filter((name): name is string => !!name);
  return !declared?.length || declared.some(name => normalizeTransitText(name) === normalizeTransitText(region));
}

function isFranceWideNetwork(dataset: CatalogDataset): boolean {
  return dataset.covered_area?.some(area => area.type === "pays" &&
    (area.insee === "FR" || normalizeTransitText(area.nom ?? "") === "france")) ?? false;
}

function publishedModes(resource: CatalogResource): string[] | undefined {
  const modes = resource.modes ?? resource.metadata?.modes;
  return Array.isArray(modes) && modes.every((mode) => typeof mode === "string") ? modes : undefined;
}

export function groupStops(stops: JourneyStop[]): StopGroup[] {
  const groups = new Map<string, StopGroup>();
  const stopById = new Map(stops.map(stop => [stop.id, stop]));
  for (const stop of stops) {
    // Only an official parent_station establishes that differently named
    // platforms belong to the same station; never infer it from proximity.
    const key = stop.parent ? `station:${stop.parent}` : `name:${normalizeTransitText(stop.name)}`;
    const group = groups.get(key) ?? { label: stop.stationName || stop.name, ids: [] };
    if (!group.ids.includes(stop.id)) group.ids.push(stop.id);
    groups.set(key, group);
  }
  const result = [...groups.values()];
  const labels = new Map<string, number>();
  for (const group of result) labels.set(normalizeTransitText(group.label), (labels.get(normalizeTransitText(group.label)) ?? 0) + 1);
  for (const group of result) {
    if ((labels.get(normalizeTransitText(group.label)) ?? 0) < 2) continue;
    const letters = [...new Set(group.ids.flatMap(id => {
      const letter = stopById.get(id)?.stopLetter?.trim();
      return letter ? [letter.replace(/^->/, "→")] : [];
    }))];
    if (letters.length) group.label = `${group.label} (${letters.join("/")})`;
  }
  return result.sort((a, b) => a.label.localeCompare(b.label, "fr", { numeric: true }));
}

function stopPoint(stop: JourneyStop | undefined) {
  return stop && Number.isFinite(stop.latitude) && Number.isFinite(stop.longitude)
    ? { latitude: stop.latitude!, longitude: stop.longitude! } : undefined;
}

function averagePoint(stops: JourneyStop[], ids: readonly string[]) {
  const selected = ids.flatMap(id => {
    const stop = stops.find(item => item.id === id);
    return stop ? [stop] : [];
  });
  if (!ids.length || selected.length !== ids.length || selected.some(stop => !stopPoint(stop))) return undefined;
  // A shared label is not enough to combine stops: only a common official
  // parent_station allows averaging several platform coordinates.
  if (ids.length > 1 && (selected.some(stop => !stop.parent) ||
    new Set(selected.map(stop => stop.parent)).size !== 1)) return undefined;
  const points = selected.flatMap(stop => {
    const point = stopPoint(stop);
    return point ? [point] : [];
  });
  return points.length ? {
    latitude: points.reduce((sum, point) => sum + point.latitude, 0) / points.length,
    longitude: points.reduce((sum, point) => sum + point.longitude, 0) / points.length,
  } : undefined;
}

function distanceMeters(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }) {
  const radians = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * radians;
  const dLon = (b.longitude - a.longitude) * radians;
  const sinLat = Math.sin(dLat / 2), sinLon = Math.sin(dLon / 2);
  const arcSquared = Math.min(1, sinLat ** 2 + Math.cos(a.latitude * radians) *
    Math.cos(b.latitude * radians) * sinLon ** 2);
  const arc = 2 * Math.atan2(Math.sqrt(arcSquared), Math.sqrt(Math.max(0, 1 - arcSquared)));
  return 6_371_000 * arc;
}

export function originOptions(index: JourneyIndex, line: TransportLine): StopGroup[] {
  const nearby = new Set(line.nearbyStopIds);
  const nearbyStations = new Set([...index.stops.values()].filter((stop) => nearby.has(stop.id) && stop.parent)
    .map((stop) => stop.parent));
  // A selected IDFM metro line is a city-wide route, not a set of stops near
  // the municipality anchor. The selective line index already contains its
  // complete official stop sequence, so allow every boardable station.
  const fullMetroLine = line.mode === "metro" && isIdfmGtfs(line.resource);
  const boarding = new Set([...index.visits.values()].flatMap((visits) =>
    visits.filter((visit, i) => visit.pickup && visits.some((next, j) => j > i && next.dropoff && next.stopId !== visit.stopId) && (line.allStops || fullMetroLine || nearby.has(visit.stopId) ||
      nearbyStations.has(index.stops.get(visit.stopId)?.parent ?? ""))).map((visit) => visit.stopId)));
  return groupStops([...index.stops.values()].filter((stop) => boarding.has(stop.id)));
}

export function arrivalOptions(index: JourneyIndex, origin: StopGroup): StopGroup[] {
  const ids = new Set(origin.ids);
  const reachable = new Set<string>();
  for (const visits of index.visits.values()) {
    let boarded = false;
    for (const visit of visits) {
      if (boarded && visit.dropoff && !ids.has(visit.stopId)) reachable.add(visit.stopId);
      if (visit.pickup && ids.has(visit.stopId)) boarded = true;
    }
  }
  const direct = groupStops([...index.stops.values()].filter((stop) => reachable.has(stop.id)));
  let connected = new Set<string>();
  try { connected = new Set(connectionPaths(index, ids).map((path) => path.second.destination.stopId)); }
  catch (error) {
    index.connectionsUnavailable = true;
    logger.warn({ err: error }, "Transport connection choices exceed supported limits");
  }
  const transfers = groupStops([...(index.connections?.network.stops.values() ?? [])].filter((stop) => connected.has(stop.id)))
    .map((stop) => ({ ...stop, viaTransfer: true }));
  return [...direct, ...transfers];
}

export class TransportBrowserClient {
  private readonly listings = new Map<string, { expires: number; value: LineListing }>();
  private readonly indexes = new Map<string, { expires: number; value: JourneyIndex }>();
  private readonly pending = new Map<string, Promise<unknown>>();
  private readonly unavailableUntil = new Map<number, number>();
  private scanTail: Promise<unknown> = Promise.resolve();
  private queuedScans = 0;
  private alertCache = new Map<string, { checked: number; good: number; traffic: IdfmTraffic }>();
  private mobilityDatabase?: MobilityDatabaseTransportClient;

  readonly territories = ["fr", "qc", "en", "ie", "lu", "no", "is", "sg", "lv", "cz", "pt", "au", "ua"] as const;
  constructor(readonly provider: TransportProvider = new FranceTransportClient(), private readonly now = Date.now,
    readonly idfm = new IdfmLiveClient(fetch, now), readonly quebec: TransportProvider = new QuebecTransportClient(fetch, now),
    readonly england = new EnglandTransportClient(), readonly ireland: TransportProvider = new IrelandTransportClient(fetch, now),
    readonly luxembourg: TransportProvider = new LuxembourgTransportClient(fetch, now),
    readonly switzerland: TransportProvider = new SwitzerlandTransportClient(fetch, now),
    readonly norway: NorwayNetexTransportClient = new NorwayNetexTransportClient(fetch, now),
     readonly iceland: IcelandGtfsTransportClient = new IcelandGtfsTransportClient(fetch, now),
     readonly singapore: SingaporeDataMallTransportClient = new SingaporeDataMallTransportClient(fetch, now),
     readonly latvia: NationalGtfsTransportClient = new NationalGtfsTransportClient("lv", fetch, now),
     readonly czechia: NationalGtfsTransportClient = new NationalGtfsTransportClient("cz", fetch, now),
     readonly portugal: NationalGtfsTransportClient = new NationalGtfsTransportClient("pt", fetch, now),
     readonly australia: NationalGtfsTransportClient = new NationalGtfsTransportClient("au", fetch, now),
      readonly ukraine: NationalGtfsTransportClient = new NationalGtfsTransportClient("ua", fetch, now),
      mobilityDatabase?: MobilityDatabaseTransportClient) {
    this.mobilityDatabase = mobilityDatabase;
  }

  enableMobilityDatabase(client = new MobilityDatabaseTransportClient(fetch, this.now)) {
    this.mobilityDatabase = client;
    return this;
  }

  async mobilityCountries(): Promise<MobilityCountryCoverage | undefined> {
    return this.mobilityDatabase?.countryCoverage();
  }

  private requiredMobilityDatabase() {
    if (!this.mobilityDatabase) throw new TransportDataError("Mobility Database is not enabled for this transport client.");
    return this.mobilityDatabase;
  }

  currentTimeSeconds() { return Math.floor(this.now() / 1000); }

  private providerFor(territory?: TransportTerritory): TransportProvider {
    return territory === "qc" ? this.quebec : territory === "ie" ? this.ireland :
      territory === "lu" ? this.luxembourg : territory === "ch" ? this.switzerland :
        territory === "no" ? this.norway : territory === "is" ? this.iceland :
          territory === "sg" ? this.singapore : territory === "lv" ? this.latvia :
            territory === "cz" ? this.czechia : territory === "pt" ? this.portugal :
              territory === "au" ? this.australia : territory === "ua" ? this.ukraine : this.provider;
  }

  private metadataProvider(territory?: TransportTerritory) {
    return territory === "qc" ? "donneesquebec" : territory === "ie" ? "nta" :
      territory === "lu" ? "atp" : territory === "ch" ? "odmch" :
        territory === "no" ? "entur-netex" : territory === "is" ? "straeto" :
          territory === "sg" ? "lta-datamall" : territory === "lv" ? "data-gov-lv" :
            territory === "cz" ? "pid" : territory === "pt" ? "dados-pt" :
              territory === "au" ? "translink-qld" : territory === "ua" ? "data-gov-ua" : "pan";
  }

  private providerForLine(line: TransportLine): TransportProvider {
    if (isMobilityDatabaseResource(line.resource)) {
      return this.requiredMobilityDatabase() as unknown as TransportProvider;
    }
    return this.providerFor(line.territory);
  }

  async availableModes(territory: TransportTerritory): Promise<TransitMode[]> {
    if (isMobilityTerritory(territory)) {
      const countryCode = territory.slice("mobility:".length).toUpperCase();
      const coverage = await this.requiredMobilityDatabase().countryCoverage();
      return coverage.countries.find(country => country.code === countryCode && country.covered)?.modes ?? [];
    }
    if (["ie", "lu", "ch", "no", "is", "sg", "lv", "cz", "pt", "au", "ua"].includes(territory)) {
      const provider = this.providerFor(territory);
      if (!provider.availableModes) throw new TransportDataError("Le catalogue des modes de ce territoire est indisponible.");
      return provider.availableModes();
    }
    return Object.keys(MODE_NAMES) as TransitMode[];
  }

  async region(place: string, territory: TransportTerritory = "fr"): Promise<TransportRegion | null> {
    if (territory === "ie") return (this.ireland as NationalGtfsTransportClient).region(place);
    if (supportsAdministrativeRegionBrowsing(territory)) {
      const countryCode = administrativeRegionCountryCode(territory);
      if (!countryCode) return null;
      const set = await administrativeRegions(countryCode);
      const match = set.regions.find(item => administrativeRegionWithinTerritory(territory, item.name) &&
        normalizeTransitText(item.name) === normalizeTransitText(place));
      return match ? {
        code: match.code, name: match.name, territory, countryCode,
        departmentCodes: [], epciCodes: [], boundary: match.boundary,
        boundaryId: set.boundaryId, boundaryLicense: set.license,
        boundarySource: set.sourceName, boundarySourceUrl: set.sourceUrl,
      } : null;
    }
    if (territory !== "fr" || !isRegionName(place)) return null;
    const provider = this.provider as FranceTransportClient;
    if (!provider.region) throw new TransportDataError("Référentiel des régions indisponible.");
    return provider.region(place);
  }
  async coveredRegions(territory: TransportTerritory, mode: TransitMode): Promise<string[]> {
    if (territory === "fr") return coveredFrenchRegions(await this.provider.getCatalog(), mode);
    if (supportsAdministrativeRegionBrowsing(territory)) {
      const countryCode = administrativeRegionCountryCode(territory);
      if (!countryCode) return [];
      const index = await this.requiredMobilityDatabase().countryRegionalIndex(
        countryCode, mode, territory, refresh => this.scheduleBackgroundRefresh(refresh),
        name => administrativeRegionWithinTerritory(territory, name));
      return index.regions.map(region => region.name);
    }
    return [];
  }
  regionIndexStatus(territory: TransportTerritory, mode: TransitMode) {
    const countryCode = supportsAdministrativeRegionBrowsing(territory) ? administrativeRegionCountryCode(territory) : undefined;
    return countryCode ? this.requiredMobilityDatabase().regionIndexStatus(countryCode, mode, territory) : "unavailable";
  }
  async regionBoundaryAttribution(territory: TransportTerritory) {
    const countryCode = supportsAdministrativeRegionBrowsing(territory) ? administrativeRegionCountryCode(territory) : undefined;
    if (!countryCode) return "";
    const boundarySet = await administrativeRegions(countryCode);
    return `GeoBoundaries · ${boundarySet.license}`;
  }
  async prewarmRegionIndex(territory: TransportTerritory, mode: TransitMode): Promise<void> {
    if (territory === "ie") await (this.ireland as NationalGtfsTransportClient).prewarmRegionIndex(mode);
    else if (supportsAdministrativeRegionBrowsing(territory)) await this.coveredRegions(territory, mode);
  }
  async regionNetworks(region: TransportRegion, mode: TransitMode) {
    if (region.territory === "ie") {
      const provider = this.ireland as NationalGtfsTransportClient;
      if (!(await provider.availableModes()).includes(mode)) return [];
      return (await provider.getCatalog()).filter(dataset => dataset.territory === "ie");
    }
    if (region.territory && supportsAdministrativeRegionBrowsing(region.territory)) {
      const countryCode = administrativeRegionCountryCode(region.territory);
      if (!countryCode) return [];
      const mobility = this.requiredMobilityDatabase();
      const index = await mobility.countryRegionalIndex(
        countryCode, mode, region.territory, refresh => this.scheduleBackgroundRefresh(refresh),
        name => administrativeRegionWithinTerritory(region.territory!, name));
      const networkIds = new Set(index.regions.find(value => value.code === region.code)?.networkIds ?? []);
      if (!networkIds.size) return [];
      const catalog = await mobility.catalogForCountry(countryCode, region.territory);
      return catalog.filter(dataset => networkIds.has(dataset.id));
    }
    return regionalNetworks(await this.provider.getCatalog(), region, mode);
  }
  async regionLines(network: CatalogDataset, mode: TransitMode, requestedLine = "",
    region?: TransportRegion): Promise<LineListing> {
    const provider = this.providerFor(network.territory);
    if (!provider.referenceRoutes && !network.resources.some(isMobilityDatabaseResource))
      throw new TransportDataError("Le catalogue des lignes de cette source est indisponible.");
    const key = `region:${region?.code ?? "fr"}:${network.id}:${mode}:${normalizeTransitText(requestedLine)}`;
    const load = async (): Promise<LineListing> => {
      const lines: TransportLine[] = [];
      let unavailable = 0;
      // Current operator source before a future snapshot of the same network.
      const resources = network.resources.filter(r => isPublicTimetableResource(r) && modeMatches(mode, publishedModes(r)))
        .sort((a, b) => Number(/avenir|future/i.test(a.title)) - Number(/avenir|future/i.test(b.title)) ||
          (b.updated ?? "").localeCompare(a.updated ?? ""));
      for (const resource of resources) {
        try {
          const regionCountryCode = region?.countryCode ??
            (region?.territory ? administrativeRegionCountryCode(region.territory) : undefined);
          const routes = region?.territory === "ie"
            ? await (provider as NationalGtfsTransportClient).routesInRegion(resource, region, mode, requestedLine)
            : isMobilityDatabaseResource(resource) && region?.territory && region.boundary && region.boundaryId &&
              regionCountryCode
              ? await this.requiredMobilityDatabase().routesForRegion(resource, regionCountryCode,
                { code: region.code, boundary: region.boundary }, mode, region.territory, region.boundaryId)
            : await provider.referenceRoutes!(resource);
          for (const route of routes) if (route.mode === mode && (!requestedLine ||
            routeMatchesRequested(route.routeId, route.shortName, route.longName, requestedLine))) {
            lines.push({ routeId: route.routeId, label: route.shortName || route.longName || route.routeId,
              description: route.longName || network.title, mode, nearbyStopIds: [], allStops: true, resource,
              realtime: network.resources.filter(isGtfsRealtimeResource).slice(0, 2),
              source: { name: network.title, url: network.page_url, updated: resource.updated },
              ...(network.territory ? { territory: network.territory } : {}),
              ...(region?.territory === "ie" ? { selection: { mode, routeId: route.routeId } } : {}) });
          }
          if (lines.length) break;
        } catch (error) {
          unavailable++; logger.warn({ resourceId: resource.id, err: error }, "Transport regional route catalogue unavailable");
        }
      }
      return { lines: [...new Map(lines.map(line => [line.routeId, line])).values()]
        .sort((a, b) => a.label.localeCompare(b.label, "fr", { numeric: true })), unavailable, networkScoped: true };
    };
    if (!provider.metadata) return load();
    const result = await provider.metadata.staleWhileRevalidate({
      territory: network.territory ?? "fr", provider: this.metadataProvider(network.territory),
      kind: "lineListings", source: key, version: "region-line-listing-v3",
    }, 15 * 60_000, 7 * 24 * 60 * 60_000, load, refresh => this.scheduleBackgroundRefresh(refresh));
    return result.stale ? { ...result.value, refreshing: true } : result.value;
  }

  async networks(city: TransportLocation, mode: TransitMode) {
    const officialWork = (async () => {
      if (city.territory === "en") return this.england.networks(city, mode);
      if (["ie", "lu", "ch", "no", "is", "sg", "lv", "cz", "pt", "au", "ua"].includes(city.territory ?? "")) {
        const provider = this.providerFor(city.territory);
        if (!provider.networks) throw new TransportDataError("Le catalogue de ce réseau est indisponible.");
        return provider.networks(city, mode);
      }
      if (city.territory !== "qc") return [];
      return (await this.quebec.getCatalog()).filter(d =>
        (!d.bounds || inBounds(d.bounds, city.latitude, city.longitude)) &&
        (!d.modes || modeMatches(mode, d.modes)) &&
        (d.resources.some(r => isPublicTimetableResource(r) && modeMatches(mode, publishedModes(r))) || !d.resources.length));
    })().then(value => ({ value }), error => ({ error }));
    const mobilityWork = this.mobilityDatabase
      ? this.mobilityDatabase.catalogForLocation(city, 150).catch(() => [] as CatalogDataset[])
      : Promise.resolve([] as CatalogDataset[]);
    const [official, mobility] = await Promise.all([officialWork, mobilityWork]);
    const officialDatasets = "value" in official ? official.value : [];
    if ("error" in official && !mobility.length) throw official.error;
    const seen = new Set(officialDatasets.map(dataset => dataset.id));
    const primaryNames = new Set(officialDatasets.map(dataset =>
      normalizeTransitText(dataset.title.replace(/\s*[·•]\s*(?:source officielle|mobility database)$/i, ""))).filter(Boolean));
    const primaryUrls = new Set(officialDatasets.flatMap(dataset =>
      dataset.resources.flatMap(resource => [resource.url, resource.original_url].filter((url): url is string => !!url))));
    return [...officialDatasets, ...mobility.filter(dataset => {
      if (seen.has(dataset.id) || primaryNames.has(normalizeTransitText(
        dataset.title.replace(/\s*[·•]\s*(?:source officielle|mobility database)$/i, "")))) return false;
      return !dataset.resources.some(resource => primaryUrls.has(resource.url) ||
        !!resource.original_url && primaryUrls.has(resource.original_url));
    })];
  }

  private usesIdfm(line: TransportLine) { return (!line.territory || line.territory === "fr") && isIdfmGtfs(line.resource) && !!idfmLineCode(line.routeId); }

  private async traffic(line: TransportLine, index: JourneyIndex): Promise<IdfmTraffic | null> {
    if (this.usesIdfm(line)) return this.idfm.traffic(line.routeId);
    if (!line.alerts?.length) return null;
    const key = `${line.territory}:${line.resource.id}:${line.routeId}`, old = this.alertCache.get(key), now = this.now();
    if (old && now - old.checked < 12_000) return old.traffic;
    let traffic: IdfmTraffic;
    try {
      const feeds = await Promise.all(line.alerts.map(async r => parseGtfsAlerts(
        await this.providerForLine(line).realtimeFeed(r), index, Math.floor(now / 1000))));
      traffic = { available: feeds.every(f => f.available), rules: feeds.flatMap(f => f.rules) };
    } catch { traffic = { available: false, rules: [] }; }
    if (!traffic.available && old && now - old.good < 30 * 60_000) traffic.rules = old.traffic.rules;
    if (this.alertCache.size >= 64) this.alertCache.delete(this.alertCache.keys().next().value!);
    this.alertCache.set(key, { checked: now, good: traffic.available ? now : old?.good ?? 0, traffic });
    return traffic;
  }

  async availableStops(line: TransportLine, index: JourneyIndex, groups: StopGroup[], language: string) {
    if (line.territory === "en") return { options: groups, note: index.sourceWarning ?? "" };
    const traffic = await this.traffic(line, index), at = Math.floor(this.now() / 1000), fr = language === "fr";
    if (!traffic) return { options: groups, note: index.sourceWarning ?? "" };
    const unknown = traffic.rules.some(r => r.blocking && !r.tripIds?.size && r.unresolved && ruleActive(r, at));
    if (unknown) return { options: [], note: fr
      ? "Une interruption est signalée mais son périmètre ne peut pas être vérifié. Aucun trajet n’est confirmé."
      : "A disruption is reported but its scope cannot be verified. No journey is confirmed." };
    const closed: string[] = [];
    const options = groups.flatMap(group => {
      const ids = group.ids.filter(id => !stopClosed(traffic, index, id, at));
      if (ids.length !== group.ids.length) closed.push(group.label);
      return ids.length ? [{ ...group, ids }] : [];
    });
    return { options, note: [
      closed.length ? (fr ? "Fermetures prises en compte sur cette ligne : " : "Closures accounted for on this line: ") +
        [...new Set(closed)].join(", ").slice(0, 450) + "." : "",
      !traffic.available ? (fr ? "Alertes de perturbation indisponibles : desserte non confirmée."
        : "Disruption alerts unavailable: service not confirmed.") : "",
      index.sourceWarning ?? "",
    ].filter(Boolean).join("\n") };
  }

  private async scan<T>(load: () => Promise<T>): Promise<T> {
    if (this.queuedScans >= 8) throw new Error("Transport lookups are busy");
    this.queuedScans++;
    const previous = this.scanTail;
    const request = previous.catch(() => undefined).then(load);
    this.scanTail = request.catch(() => undefined);
    try { return await request; } finally { this.queuedScans--; }
  }

  private scheduleBackgroundRefresh(refresh: () => void) {
    const attempt = () => {
      if (this.queuedScans > 0) {
        const retry = setTimeout(attempt, 5_000);
        retry.unref?.();
        return;
      }
      refresh();
    };
    const timer = setTimeout(attempt, 2_000);
    timer.unref?.();
  }

  cities(place: string, territory: TransportTerritory = "fr", mode?: TransitMode | null): Promise<TransportLocation[]> {
    if (isMobilityTerritory(territory)) {
      const countryCode = mobilityCountryCodeForTerritory(territory);
      return countryCode ? this.requiredMobilityDatabase().municipalities(place, countryCode) : Promise.resolve([]);
    }
    if (territory === "en") return this.england.cities(place, mode);
    if (territory === "fr" && mode === "rail" && this.provider.railLocations) return this.provider.railLocations(place);
    return this.providerFor(territory).municipalities(place);
  }

  async inferTerritory(place: string): Promise<TransportTerritory | undefined> {
    const query = normalizeTransitText(place.replace(/(?:\s+|\s*\()(\d{2,5}|2[ab])\)?$/i, ""));
    if (!query) return undefined;
    if (query === "london" || query === "londres") return "en";
    const [france, quebec] = await Promise.allSettled([
      this.cities(place, "fr", "bus"), this.cities(place, "qc", "bus"),
    ]);
    // A failed gazetteer cannot prove that the other territory is unique.
    if (france.status !== "fulfilled" || quebec.status !== "fulfilled") return undefined;
    const matches = new Set<TransportTerritory>();
    if (france.value.some(city => normalizeTransitText(city.name) === query)) matches.add("fr");
    if (quebec.value.some(city => normalizeTransitText(city.name) === query)) matches.add("qc");
    return matches.size === 1 ? [...matches][0] : undefined;
  }

  async lines(city: TransportLocation, mode: TransitMode, requestedLine = "", networkId?: string): Promise<LineListing> {
    const key = `${city.territory ?? "fr"}:${city.id}:${mode}:${normalizeTransitText(requestedLine)}:${networkId ?? "*"}`;
    const cached = this.listings.get(key);
    if (cached && cached.expires > this.now()) return cached.value;
    const pending = this.pending.get(key);
    if (pending) return pending as Promise<LineListing>;
    const work = (async () => {
      let previous: LineListing | undefined;
      const load = async () => {
        const value = await this.loadLines(city, mode, requestedLine, networkId);
        if (!previous || !value.unavailable) return value;
        const known = new Set(value.lines.map((line) => `${line.resource.id}:${line.routeId}`));
        return { ...value, lines: [...value.lines,
          ...previous.lines.filter((line) => !known.has(`${line.resource.id}:${line.routeId}`))] };
      };
      let value: LineListing;
      let stale = false;
      const mobilityNetwork = networkId?.startsWith("mobilitydatabase:");
      if (mobilityNetwork && !this.mobilityDatabase) throw new TransportDataError("Mobility Database is not enabled for this transport client.");
      const provider = mobilityNetwork ? this.requiredMobilityDatabase() as unknown as TransportProvider : this.providerFor(city.territory);
      if ((city.territory !== "en" || mobilityNetwork) && provider.metadata) {
        const result = await provider.metadata.staleWhileRevalidate({
          territory: city.territory ?? "fr", provider: mobilityNetwork ? "mobilitydatabase" : this.metadataProvider(city.territory),
          kind: "lineListings", source: key, version: "line-listing-v1",
        }, 15 * 60_000, 7 * 24 * 60 * 60_000, load, (refresh) => this.scheduleBackgroundRefresh(refresh));
        value = result.value;
        stale = result.stale;
        previous = value;
      } else value = await load();
      const displayed = stale ? { ...value, refreshing: true } : value;
      if (this.listings.size >= 20) this.listings.delete(this.listings.keys().next().value!);
      this.listings.set(key, { value: displayed, expires: this.now() + (stale ? 10_000 : displayed.lines.length ? 15 * 60_000 : 30_000) });
      if (mobilityNetwork && this.mobilityDatabase && displayed.lines.length &&
        displayed.lines.every(line => !line.realtime.length)) {
        const resource = displayed.lines[0]!.resource;
        const selectedStaticFeedId = networkId!.slice("mobilitydatabase:".length);
        void this.mobilityDatabase.realtimeResources(resource, selectedStaticFeedId).then(resources => {
          const current = this.listings.get(key);
          if (current?.value !== displayed) return;
          for (const line of current.value.lines) {
            if (line.resource.id === resource.id) line.realtime = resources;
          }
        }).catch(() => undefined);
      }
      return displayed;
    })().finally(() => this.pending.delete(key));
    this.pending.set(key, work);
    return work;
  }

  private async loadLines(city: TransportLocation, mode: TransitMode, requestedLine: string, networkId?: string): Promise<LineListing> {
    const mobilityNetwork = networkId?.startsWith("mobilitydatabase:");
    if (city.territory === "en" && !mobilityNetwork) return this.england.lines(city, mode, requestedLine, networkId);
    const mobility = mobilityNetwork ? this.requiredMobilityDatabase() : undefined;
    const provider = mobility ? mobility as unknown as TransportProvider : this.providerFor(city.territory);
    let catalogue, nearby, centerFallback = false;
    if (mobilityNetwork) {
      catalogue = (await mobility!.catalogForLocation(city, 5_000)).filter(d => d.id === networkId);
      if (catalogue.length !== 1) throw new Error("The selected Mobility Database feed is no longer available");
      const resources = catalogue.flatMap(d => d.resources.filter(isPublicTimetableResource));
      nearby = await mobility!.nearbyStopsForResources(city.latitude, city.longitude, resources);
    } else if (city.territory === "qc") {
      if (!networkId) throw new Error("Select a Québec transport network");
      catalogue = (await provider.getCatalog()).filter(d => d.id === networkId);
      if (catalogue.length !== 1) throw new Error("Unknown Québec network");
      const resources = catalogue.flatMap(d => d.resources.filter(isPublicTimetableResource));
      nearby = await provider.nearbyStopsForResources!(city.latitude, city.longitude, resources);
    } else if (["ie", "lu", "ch", "no", "is", "sg", "lv", "cz", "pt", "au", "ua"].includes(city.territory ?? "")) {
      if (!networkId) throw new Error("Select a national transport network");
      catalogue = (await provider.getCatalog()).filter(d => d.id === networkId);
      if (catalogue.length !== 1) throw new Error("Unknown national transport network");
      const resources = catalogue.flatMap(d => d.resources.filter(isPublicTimetableResource));
      nearby = await provider.nearbyStopsForResources!(city.latitude, city.longitude, resources);
    } else {
      let anchor = city;
      if (provider.transportAnchor) {
        try { anchor = await provider.transportAnchor(city); }
        catch { centerFallback = true; }
      }
      [catalogue, nearby] = await Promise.all([provider.getCatalog(), provider.nearbyStops(anchor.latitude, anchor.longitude, 0.025)]);
    }
    const stopsByResource = new Map<number, Set<string>>();
    for (const feature of nearby.features ?? []) {
      const stop = feature.properties;
      if (!stop?.stop_id || stop.location_type === 2 || stop.location_type === 3 || stop.location_type === 4) continue;
      const resource = Number(stop.resource_id);
      const ids = stopsByResource.get(resource) ?? new Set<string>();
      ids.add(stop.stop_id);
      stopsByResource.set(resource, ids);
    }
    const groups = catalogue.filter((dataset) => dataset.type === "public-transit" &&
      (city.territory !== "fr" || mode !== "bus" ||
        declaredRegionMatches(dataset, city) && (!!requestedLine || !isFranceWideNetwork(dataset)))).flatMap((dataset) =>
      dataset.resources.filter((resource) => stopsByResource.has(resource.id) &&
        isPublicTimetableResource(resource) && modeMatches(mode, publishedModes(resource)))
        .map((resource) => ({ dataset, resource, stopIds: stopsByResource.get(resource.id)! })))
      .sort((a, b) => Number(!publishedModes(a.resource)?.length) - Number(!publishedModes(b.resource)?.length) ||
        Number(/agr[eé]gat/i.test(a.dataset.title)) - Number(/agr[eé]gat/i.test(b.dataset.title)) ||
        Number(/a[_ ]venir|future/i.test(`${a.resource.title} ${a.resource.original_url ?? ""}`)) -
        Number(/a[_ ]venir|future/i.test(`${b.resource.title} ${b.resource.original_url ?? ""}`)) ||
        // Try smaller operator feeds before European/national bundles. A local
        // numbered line should not wait for unrelated long-distance operators.
        publishedRouteCount(a.resource) - publishedRouteCount(b.resource));
    let unavailable = nearby.unavailableResourceIds?.length ?? 0;
    const issues: string[] = [];
    let networkScoped = false;
    const found: TransportLine[] = [];
    for (const [id, until] of this.unavailableUntil) if (until <= this.now()) this.unavailableUntil.delete(id);
    // Serialize download + scan together, so a second large ZIP cannot accumulate during parsing.
    let next = 0;
    // Numbered-line and metro requests stop at the first matching official network.
    // Report that scope instead of waiting for unrelated or duplicate bundles.
    const selectiveMetro = mode === "metro";
    const discoveryOnlySelection = city.territory === "fr" && mode === "bus";
    await Promise.all(Array.from({ length: Math.min(requestedLine || selectiveMetro ? 1 : 2, groups.length) }, async () => {
      while (next < groups.length) {
        const { dataset, resource, stopIds } = groups[next++]!;
        if ((this.unavailableUntil.get(resource.id) ?? 0) > this.now()) { unavailable++; continue; }
        try {
          const selection: GtfsSelection | undefined = !mobilityNetwork && (city.territory === "qc" || city.territory === "ie" ||
            city.territory === "lu" || city.territory === "ch" || city.territory === "no" ||
            city.territory === "is" || city.territory === "sg" || city.territory === "lv" ||
            city.territory === "cz" || city.territory === "pt" || city.territory === "au" || city.territory === "ua")
            ? { mode, ...(requestedLine ? { line: requestedLine } : { discoveryStops: [...stopIds] }) }
            : mode === "metro" && isIdfmGtfs(resource)
            ? { mode, ...(requestedLine ? { line: requestedLine } : { discoveryStops: [...stopIds] }) }
            : city.territory === "fr" && mode === "bus"
            ? { mode, ...(requestedLine ? { line: requestedLine } : {}), discoveryStops: [...stopIds] }
            : undefined;
          const load = () => this.scan(async () =>
            provider.discoverRoutesAtStops
              ? provider.discoverRoutesAtStops(resource, stopIds, mode, requestedLine)
              : scanRoutesAtStops(await provider.staticFeed(resource, selection), stopIds, requestedLine));
          const routes = provider.metadata ? await provider.metadata.get({
            territory: city.territory ?? "fr", provider: mobilityNetwork ? "mobilitydatabase" : this.metadataProvider(city.territory), kind: "routes",
            source: `nearby-routes:${resource.id}:${createHash("sha256").update(JSON.stringify([[...stopIds].sort(), requestedLine, mode])).digest("hex")}`,
            version: city.territory === "sg" ? `lta-route-types-v2:${resourceVersion(resource)}` : resourceVersion(resource),
          }, 60 * 60_000, load) : await load();
          for (const route of routes) {
            if (route.mode !== mode) continue;
            found.push({ routeId: route.routeId, mode, label: route.shortName || route.longName || route.routeId,
              description: route.longName || dataset.title, nearbyStopIds: route.stopIds, resource,
              realtime: dataset.resources.filter(isGtfsRealtimeResource).slice(0, 2),
               source: { name: dataset.title, url: dataset.page_url, ...(isMobilityDatabaseResource(resource) ? {
                 updated: resource.updated, attribution: `Mobility Database · licence ${dataset.licence}`,
                 limitations: dataset.limitations,
               } : city.territory === "qc" ? {
                updated: resource.updated, attribution: `${dataset.title} · ${dataset.licence}`, limitations: sourceLimitations(dataset),
               } : city.territory === "ie" || city.territory === "lu" || city.territory === "ch" ||
                 city.territory === "is" || city.territory === "lv" || city.territory === "cz" ||
                 city.territory === "pt" || city.territory === "au" || city.territory === "ua" ? {
                updated: resource.updated, ...nationalSourceInfo(city.territory),
               } : city.territory === "no" ? {
                 updated: resource.updated, attribution: "Entur · export NeTEx · licence NLOD",
                 limitations: ["Horaires théoriques; aucun temps réel n’est utilisé.",
                   "La couverture dépend des opérateurs et des courses publiés dans le réseau choisi."],
               } : city.territory === "sg" ? {
                 attribution: "Land Transport Authority · DataMall · Singapore Open Data Licence",
                 limitations: dataset.limitations,
              } : {}) }, ...(city.territory === "qc" ? { territory: "qc" as const,
                alerts: dataset.resources.filter(r => r.is_available && /alerts?/i.test(r.title) && /gtfs.rt/i.test(r.format)) } : {}),
               ...(city.territory === "sg" ? { territory: "sg" as const,
                 alerts: dataset.resources.filter(r => r.is_available && /service alerts?/i.test(r.title) && /gtfs.rt/i.test(r.format)) } : {}),
                ...(city.territory === "en" || city.territory === "ie" || city.territory === "lu" || city.territory === "ch" ||
                 city.territory === "no" || city.territory === "is" || city.territory === "sg" ||
                 city.territory === "lv" || city.territory === "cz" || city.territory === "pt" ||
                 city.territory === "au" || city.territory === "ua"
                ? { territory: city.territory } : {}),
              ...(city.territory === "no" ? { allStops: true } : {}),
               ...(selection && !discoveryOnlySelection ? { selection } : {}) });
          }
          if (found.length && (requestedLine || (selection && !discoveryOnlySelection) || selectiveMetro)) {
            networkScoped = !!selection || selectiveMetro;
            break;
          }
        } catch (error) {
          unavailable++;
          if (error instanceof TransportDataError) issues.push(`${dataset.title} : ${error.message}`);
          if (this.unavailableUntil.size >= 64) this.unavailableUntil.delete(this.unavailableUntil.keys().next().value!);
          this.unavailableUntil.set(resource.id, this.now() + 60_000);
          logger.warn({ resourceId: resource.id, err: error }, "Transport browser source unavailable");
        }
      }
    }));
    // An aggregate and its underlying operator often publish the exact same routes.
    const unique = new Map<string, TransportLine>();
    for (const line of found.sort((a, b) =>
      Number(/agr[eé]gat/i.test(a.source.name)) - Number(/agr[eé]gat/i.test(b.source.name)))) {
      const fingerprint = `${line.mode}:${normalizeTransitText(line.label)}:${normalizeTransitText(line.description)}`;
      if (!unique.has(fingerprint)) unique.set(fingerprint, line);
    }
    const lines = [...unique.values()].sort((a, b) =>
      a.label.localeCompare(b.label, "fr", { numeric: true }) || a.source.name.localeCompare(b.source.name, "fr"));
    if (mobilityNetwork && lines.length) {
      const resource = lines[0]!.resource;
      const selectedStaticFeedId = networkId!.slice("mobilitydatabase:".length);
      const pendingRealtime = mobility!.realtimeResources(resource, selectedStaticFeedId)
        .catch(() => [] as CatalogResource[]);
      const applyRealtime = (resources: CatalogResource[]) => {
        for (const line of lines) if (line.resource.id === resource.id) line.realtime = resources;
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<null>(resolve => {
        timer = setTimeout(() => resolve(null), 250);
      });
      const resources = await Promise.race([pendingRealtime, timeout]);
      if (timer) clearTimeout(timer);
      if (resources) applyRealtime(resources);
    }
    const listing: LineListing = { lines,
       unavailable, ...(centerFallback ? { centerFallback: true } : {}), ...(issues.length ? { issues } : {}),
       ...(requestedLine ? { targeted: true } : {}), ...(networkScoped ? { networkScoped: true } : {}) };
    if (!mobilityNetwork && city.territory === "fr" && !listing.lines.length && this.mobilityDatabase) {
      const candidates = await this.mobilityDatabase.catalogForLocation(city, 2_500);
      const candidate = candidates[0];
      if (candidate) {
        try {
          const extra = await this.loadLines(city, mode, requestedLine, candidate.id);
          if (extra.lines.length) return { ...extra, unavailable: extra.unavailable + listing.unavailable, networkScoped: true };
        } catch {
          logger.debug({ cityId: city.id }, "Mobility Database fallback unavailable; original transport result retained");
        }
      }
    }
    return listing;
  }

  async index(line: TransportLine): Promise<JourneyIndex> {
    const key = `index:${line.territory ?? "fr"}:${resourceVersion(line.resource)}:${line.routeId}`;
    const cached = this.indexes.get(key);
    if (cached && cached.expires > this.now()) return cached.value;
    const pending = this.pending.get(key);
    if (pending) return pending as Promise<JourneyIndex>;
    const work = (async () => {
      const value = await this.scan(async () => {
        if (line.territory === "en" && !isMobilityDatabaseResource(line.resource)) return this.england.index(line);
        if (line.territory === "no" && !isMobilityDatabaseResource(line.resource))
          return this.norway.journeyIndex(line.resource, line.routeId, line.mode);
        if (line.territory === "is" && !isMobilityDatabaseResource(line.resource))
          return this.iceland.journeyIndex(line.resource, line.routeId, line.mode);
        if (line.territory === "sg" && !isMobilityDatabaseResource(line.resource))
          return this.singapore.journeyIndex(line.resource, line.routeId, line.mode);
        const selection = line.selection?.discoveryStops
          ? (line.territory === "ie" || line.territory === "lu" || line.territory === "ch" ||
            line.territory === "lv" || line.territory === "cz" || line.territory === "pt" ||
            line.territory === "au" || line.territory === "ua"
            ? { mode: line.mode, routeId: line.routeId } : { mode: line.mode, line: line.label })
          : line.selection ??
          (line.mode === "metro" && isIdfmGtfs(line.resource) ? { mode: line.mode, line: line.label } : undefined);
        const zip = await this.providerForLine(line).staticFeed(line.resource, selection);
        const index = await buildJourneyIndex(zip, line.routeId);
        if (line.territory === "qc" || line.territory === "ie" || line.territory === "lu" ||
          line.territory === "ch" || line.territory === "lv" || line.territory === "cz" ||
          line.territory === "pt" || line.territory === "au" || line.territory === "ua") {
          if (!index.metadata.timezone) throw new TransportDataError("Le flux ne précise pas de fuseau horaire utilisable; horaires non confirmés.");
          new Intl.DateTimeFormat("fr", { timeZone: index.metadata.timezone }).format(0);
          if ((line.territory === "ie" || line.territory === "lu" || line.territory === "ch" ||
            line.territory === "lv" || line.territory === "cz" || line.territory === "pt" ||
            line.territory === "au" || line.territory === "ua") &&
            !nationalTimezoneMatches(line.territory, index.metadata.timezone)) {
            throw new TransportDataError(`Le fuseau du flux ne correspond pas à ${nationalTimezone(line.territory)}; horaires non confirmés.`);
          }
          if (line.territory === "ie" || line.territory === "lu" || line.territory === "ch" ||
            line.territory === "lv" || line.territory === "cz" || line.territory === "pt" ||
            line.territory === "au" || line.territory === "ua")
            index.metadata.timezone = nationalTimezone(line.territory);
          const services = new Set([...index.metadata.trips.values()].map(t => t.serviceId));
          const end = [...index.metadata.calendars].filter(([id]) => services.has(id)).map(([, c]) => c.endDate)
            .concat([...index.metadata.calendarExceptions].filter(([key, type]) => type === 1 && services.has(key.slice(9))).map(([key]) => key.slice(0, 8)))
            .sort().at(-1);
          if (end && end < localDate(Math.floor(this.now() / 1000), index.metadata.timezone).replaceAll("-", ""))
            index.sourceWarning = `Données périmées : calendrier publié jusqu’au ${end.slice(6)}/${end.slice(4, 6)}/${end.slice(0, 4)}. Desserte actuelle non confirmée.`;
          if ([...index.frequencies?.values() ?? []].some(entries => entries.some(e => !e.exact)))
            index.sourceWarning = [index.sourceWarning, "Fréquences non exactes publiées : aucun horaire précis n’est inventé à partir d’un intervalle."].filter(Boolean).join(" ");
        }
        if (selection) {
          // A selective large-network feed intentionally excludes transfers.
          // Do not claim that the whole IDFM network was searched for changes.
          index.connectionsUnavailable = true;
          return index;
        }
        try { await addConnections(zip, index); }
        catch (error) {
          index.connectionsUnavailable = true;
          logger.warn({ err: error, resourceId: line.resource.id }, "Transport connections unavailable; direct index retained");
        }
        return index;
      });
      if (this.indexes.size >= 3) this.indexes.delete(this.indexes.keys().next().value!);
      const deliberateDirectOnly = line.territory === "en" || line.territory === "no" ||
        !!line.selection || line.mode === "metro" && isIdfmGtfs(line.resource);
      this.indexes.set(key, { value, expires: this.now() + (line.mode === "metro" && isIdfmGtfs(line.resource)
        ? 15 * 60_000 : value.connectionsUnavailable && !deliberateDirectOnly ? 30_000 : 300_000) });
      return value;
    })().finally(() => this.pending.delete(key));
    this.pending.set(key, work);
    return work;
  }

  /** Resolve reverse boarding platforms from official IDs/parents, then query fresh
   * departures in that direction. Never reverse times or match stops by their name. */
  async reverse(line: TransportLine, previous: JourneyIndex, origin: StopGroup, arrival: StopGroup, language: string) {
    const oldStops = new Map([...(previous.connections?.network.stops ?? []), ...previous.stops]);
    const identities = (group: StopGroup) => new Set(group.ids.flatMap(id => {
      const stop = oldStops.get(id); return [id, ...(stop?.parent ? [stop.parent] : [])];
    }));
    const from = identities(arrival), to = identities(origin);
    const matches = (id: string, stop: JourneyStop, keys: Set<string>) => keys.has(id) || !!stop.parent && keys.has(stop.parent);
    const arrivalPoint = averagePoint([...oldStops.values()], arrival.ids);
    const originPoint = averagePoint([...oldStops.values()], origin.ids);
    const nearbyReturn = (!line.territory || line.territory === "fr") && line.mode === "bus" && arrivalPoint && originPoint;
    const provider: Pick<TransportProvider, "referenceRoutes"> = line.territory === "en" &&
      !isMobilityDatabaseResource(line.resource) ? {} : this.providerForLine(line);
    let candidates = [line];
    if (line.territory === "sg" && line.resource.format === "LTA Bus Routes") {
      const routes = await this.singapore.reverseBusRoutes(line.resource, line.routeId);
      candidates = routes.map(route => ({ ...line, routeId: route.routeId,
        label: route.shortName || route.longName || route.routeId, mode: route.mode ?? line.mode,
        selection: undefined, allStops: true }));
    } else if (provider.referenceRoutes) {
      // French bus returns may use a separate route ID for the opposite
      // direction, so reference routes are exact candidates too; the
      // nearby-stop discovery below stays a fallback, not the only path.
      try {
        const routes = await provider.referenceRoutes(line.resource);
        const ids = arrival.viaTransfer && previous.connections
          ? new Set([...previous.connections.network.visits].filter(([, visits]) =>
            visits.some(v => v.pickup && matches(v.stopId, oldStops.get(v.stopId) ?? { id: v.stopId, name: "", parent: "" }, from)))
            .map(([trip]) => previous.connections!.network.metadata.trips.get(trip)?.routeId)) : null;
        candidates = routes.filter(r => ids ? ids.has(r.routeId) :
          r.mode === line.mode && (r.routeId === line.routeId || routeMatchesRequested(r.routeId, r.shortName, r.longName, line.label)))
          .map(r => ({ ...line, routeId: r.routeId, label: r.shortName || r.longName || r.routeId,
            mode: r.mode ?? line.mode, selection: undefined, allStops: true }));
        // Keep large IDFM indexes selective, with the chosen real public line.
        for (const candidate of candidates) if (isIdfmGtfs(candidate.resource))
          candidate.selection = { mode: candidate.mode, line: candidate.label };
      } catch (error) {
        if (!nearbyReturn) throw error;
        logger.debug({ resourceId: line.resource.id, err: error },
          "Reference routes unavailable for return journey; checking the selected route and nearby stops");
        candidates = [line];
      }
    }
    if (candidates.length > 12) {
      if (!nearbyReturn)
        throw new TransportDataError("Trop de variantes pour vérifier le retour. Précise les arrêts avec Modifier.");
      // Too many published variants to index: keep the exact selected route
      // and let nearby-stop discovery narrow the return down instead.
      candidates = [line];
    }
    let empty: { line: TransportLine; index: JourneyIndex; origin: StopGroup; arrival: StopGroup } | null = null;
    for (const candidate of candidates) {
      const index = await this.index(candidate);
      const starting = groupStops([...index.stops.values()].filter(s => matches(s.id, s, from)));
      const boardable = originOptions(index, { ...candidate, allStops: true });
      const start = { label: arrival.label, ids: starting.flatMap(g => g.ids).filter(id => boardable.some(g => g.ids.includes(id))) };
      if (!start.ids.length) continue;
      const destinations = arrivalOptions(index, start);
      const lookup = new Map([...(index.connections?.network.stops ?? []), ...index.stops]);
      for (const destination of destinations) {
        const ids = destination.ids.filter(id => matches(id, lookup.get(id) ?? { id, name: "", parent: "" }, to));
        if (!ids.length) continue;
        const end = { ...destination, label: origin.label, ids };
        const availableStart = await this.availableStops(candidate, index, [start], language);
        const availableEnd = await this.availableStops(candidate, index, [end], language);
        if (!availableStart.options.length || !availableEnd.options.length) continue;
        const route = { line: candidate, index, origin: availableStart.options[0]!, arrival: availableEnd.options[0]! };
        // A structurally valid reverse journey still reports calendar/live absence honestly.
        empty ??= route;
        if (journeyPairs(index, new Set(route.origin.ids), new Set(route.arrival.ids)).length || route.arrival.viaTransfer) return route;
      }
    }
    if (!nearbyReturn) return empty;

    // Exact station/line reversals are served above.
    // Only when they fail do we inspect the nearest published stops and routes
    // in the same GTFS resource.
    let closest: {
      value: { line: TransportLine; index: JourneyIndex; origin: StopGroup; arrival: StopGroup };
      startDistance: number;
      endDistance: number;
    } | undefined;
    try {
      const nearby = await this.provider.nearbyStops(arrivalPoint.latitude, arrivalPoint.longitude, 0.005);
      const features = (nearby.features ?? []).filter(feature => Number(feature.properties?.resource_id) === line.resource.id &&
        !!feature.properties?.stop_id && ![2, 3, 4].includes(Number(feature.properties.location_type)));
      const nearbyIds = new Set(features.map(feature => feature.properties!.stop_id!));
      if (nearbyIds.size) {
        const discovered = await this.scan(async () => scanRoutesAtStops(
          await this.provider.staticFeed(line.resource, { mode: line.mode, discoveryStops: [...nearbyIds] }),
          nearbyIds,
        ));
        const pointRows = this.provider.referenceStops ? await this.provider.referenceStops(line.resource) : [];
        const points = new Map(pointRows.filter(stop => nearbyIds.has(stop.id))
          .map(stop => [stop.id, { latitude: stop.latitude, longitude: stop.longitude }] as const));
        const localCandidates = discovered.filter(route => route.mode === line.mode).map(route => {
          const distances = route.stopIds.flatMap(id => {
            const point = points.get(id);
            return point ? [distanceMeters(arrivalPoint, point)] : [];
          });
          return { route, distance: distances.length ? Math.min(...distances) : Number.POSITIVE_INFINITY };
        }).sort((a, b) => a.distance - b.distance || a.route.routeId.localeCompare(b.route.routeId))
          .slice(0, 12).map(({ route }) => ({ ...line, routeId: route.routeId,
            label: route.shortName || route.longName || route.routeId,
            description: route.longName || line.description, mode: route.mode ?? line.mode,
            nearbyStopIds: route.stopIds, selection: undefined, allStops: true }));

        for (const candidate of localCandidates) {
          const index = await this.index(candidate);
          const boardable = originOptions(index, { ...candidate, allStops: true });
          const startOptions = boardable.flatMap(group => group.ids.flatMap(id => {
            const stop = index.stops.get(id), point = stopPoint(stop);
            if (!stop || !point) return [];
            const distance = distanceMeters(arrivalPoint, point);
            return distance <= 600 ? [{ group, id, stop, distance }] : [];
          })).sort((a, b) => a.distance - b.distance).slice(0, 12);
          const lookup = new Map([...(index.connections?.network.stops ?? []), ...index.stops]);
          for (const startOption of startOptions) {
            const startIds = startOption.stop.parent
              ? startOption.group.ids.filter(id => index.stops.get(id)?.parent === startOption.stop.parent)
              : [startOption.id];
            const start = { label: startOption.group.label, ids: startIds };
            const destinations = arrivalOptions(index, start);
            const targetOptions = destinations.flatMap(group => group.ids.flatMap(id => {
              const stop = lookup.get(id);
              if (!stop) return [];
              if (matches(id, stop, to)) return [{ group, id, stop, distance: 0 }];
              const point = stopPoint(stop);
              if (!point) return [];
              const distance = distanceMeters(originPoint, point);
              return distance <= 600 ? [{ group, id, stop, distance }] : [];
            })).sort((a, b) => a.distance - b.distance);
            for (const targetOption of targetOptions) {
              const endIds = targetOption.stop.parent
                ? targetOption.group.ids.filter(id => lookup.get(id)?.parent === targetOption.stop.parent)
                : [targetOption.id];
              const end = { ...targetOption.group, ids: endIds };
              const [availableStart, availableEnd] = await Promise.all([
                this.availableStops(candidate, index, [start], language),
                this.availableStops(candidate, index, [end], language),
              ]);
              if (!availableStart.options.length || !availableEnd.options.length) continue;
              const value = { line: candidate, index, origin: availableStart.options[0]!, arrival: availableEnd.options[0]! };
              const hasJourney = journeyPairs(index, new Set(value.origin.ids), new Set(value.arrival.ids)).length > 0 ||
                value.arrival.viaTransfer;
              if (!hasJourney) continue;
              if (!closest || startOption.distance < closest.startDistance ||
                (startOption.distance === closest.startDistance && targetOption.distance < closest.endDistance)) {
                closest = { value, startDistance: startOption.distance, endDistance: targetOption.distance };
              }
              break;
            }
          }
        }
      }
    } catch (error) {
      logger.debug({ resourceId: line.resource.id, err: error }, "Nearby return-route discovery failed");
    }
    return closest?.value ?? empty;
  }

  async departures(line: TransportLine, index: JourneyIndex, origin: StopGroup, arrival: StopGroup, language: string,
    options: TransportTimeOptions = {}): Promise<TransportDepartureResult> {
    if (line.territory === "en" && !isMobilityDatabaseResource(line.resource))
      return this.england.departures(line, index, origin, arrival, language, options);
    if (line.territory === "sg" && line.mode === "bus" && !isMobilityDatabaseResource(line.resource))
      return this.singapore.departures(line, index, origin, arrival, language, options);
    const french = language === "fr";
    const now = Math.floor(this.now() / 1000);
    const timezone = index.metadata.timezone || "Europe/Paris";
    const today = localDate(now, timezone);
    const serviceDate = options.serviceDate;
    const dateStart = serviceDate ? scheduledEpoch(serviceDate, "00:00:00", timezone) : undefined;
    if (serviceDate && dateStart === null) throw new TransportDataError("La date du trajet est invalide.");
    const futureDate = !!serviceDate && serviceDate > today;
    const scheduleReference = futureDate ? dateStart! - 1 : now;
    const notBefore = Math.max(futureDate ? dateStart! : now, options.departureAfter ?? dateStart ?? now);
    const realtimePromise = !futureDate && arrival.viaTransfer ? Promise.all(line.realtime.map(async (resource) => {
      try { return await this.providerForLine(line).realtimeFeed(resource); }
      catch (error) {
        logger.debug({ resourceId: resource.id, err: error }, "Transport connection realtime unavailable");
        return null;
      }
    })) : Promise.resolve([]);
    const traffic = futureDate ? null : await this.traffic(line, index);
    const activeRules = traffic?.rules.filter(r => ruleActive(r, now)) ?? [];
    const uncertain = activeRules.find(r => r.blocking && !r.tripIds?.size && r.unresolved);
    const endpointsClosed = traffic && [origin, arrival].some(group => group.ids.every(id => stopClosed(traffic, index, id, now)));
    if (uncertain || endpointsClosed) {
      const message = uncertain?.message ?? activeRules.find(r => r.blocking &&
        [...origin.ids, ...arrival.ids].some(id => stopAffected(r, index, id)))?.message;
      return { content: (french ? `**${MODE_NAMES[line.mode]} ${line.label} · Trajet non proposé**\n` +
        (endpointsClosed ? "Un arrêt choisi n’est pas desservi actuellement sur cette ligne." : "Une interruption empêche de confirmer ce trajet.")
        : `**${MODE_NAMES[line.mode]} ${line.label} · Journey not offered**\n` +
        (endpointsClosed ? "A selected stop is not served on this line currently." : "A disruption prevents confirming this journey.")) +
        (message ? `\n${message}` : ""), source: line.source };
    }
    if (arrival.viaTransfer) {
      const feeds = (await realtimePromise).filter((feed): feed is Uint8Array => feed !== null);
      const journeys = connectedJourneys(index, origin, arrival, scheduleReference, feeds, {
        ...options,
        departureAfter: notBefore,
        serviceDate,
      });
      return { ...connectionCards(line, index, origin, arrival, journeys, language,
        !journeys.length || journeys.some((journey) => !journey.first.realtime || !journey.second.realtime)), source: line.source };
    }
    const pairs = journeyPairs(index, new Set(origin.ids), new Set(arrival.ids));
    if (!pairs.length) return { content: french ? "Aucun trajet direct ne relie ces deux arrêts dans ce sens."
      : "No direct journey connects these stops in this direction.", source: line.source };
    const schedules = scheduledJourneys(index, pairs, scheduleReference, serviceDate ? 2 : 1)
      .filter((time) => !serviceDate || localDate(time.departureAt, timezone) === serviceDate);
    // A holiday or the last evening service must not look like a broken lookup.
    // Widen only if the ordinary window is empty, retaining the official calendar.
    const laterSchedules = futureDate || serviceDate || schedules.length ? [] : scheduledJourneys(index, pairs, now, 7);
    const [updates, idfmLive] = await Promise.all([futureDate ? Promise.resolve([]) : Promise.all(line.realtime.map(async (resource) => {
      try { return realtimeJourneys(await this.providerForLine(line).realtimeFeed(resource), pairs, now, index.metadata); }
      catch (error) {
        logger.debug({ resourceId: resource.id, err: error }, "Transport journey realtime unavailable");
        return null;
      }
    })), futureDate || !this.usesIdfm(line) ? Promise.resolve(null) : this.idfm.passages(line.routeId, index, pairs)]);
    const fresh = updates.filter((update) => update?.fresh);
    const cancelled = new Set(fresh.flatMap((update) => [...update!.cancelled]));
    const estimates = idfmLive?.times.length ? idfmLive.times :
      fresh.flatMap((update) => update!.results).filter((time) => !cancelled.has(time.tripId));
    const times = idfmLive?.cancelled ? [] : (estimates.length ? estimates : (schedules.length ? schedules : laterSchedules))
      .filter((time) => !serviceDate || localDate(time.departureAt, timezone) === serviceDate)
      .filter((time) => time.departureAt >= notBefore)
      .filter((time) => time.departureAt > now + 24 * 3600 || !cancelled.has(time.tripId));
    const enriched = withArrivalApproximations(index, pairs, times, cancelled);
    const needsArrivalTime = options.arrivalBefore !== undefined || options.maxDurationSeconds !== undefined;
    const missingArrivalCount = !needsArrivalTime ? 0 : enriched.filter((time) => {
      const at = time.arrivalAt ?? time.arrivalApproximation?.at;
      return at === undefined || at === null;
    }).length;
    const arrivalFiltered = options.arrivalBefore === undefined ? enriched : enriched.filter((time) => {
      const at = time.arrivalAt ?? time.arrivalApproximation?.at;
      return at !== undefined && at !== null && at <= options.arrivalBefore!;
    });
    const durationFiltered = options.maxDurationSeconds === undefined ? arrivalFiltered : arrivalFiltered.filter((time) => {
      const at = time.arrivalAt ?? time.arrivalApproximation?.at;
      return at !== undefined && at !== null && at - time.departureAt <= options.maxDurationSeconds!;
    });
    const allowed = durationFiltered.filter(time => !traffic || idfmTimeAllowed(traffic, index, time, origin.ids, arrival.ids));
    const deduped = [...new Map(allowed.map((time) => [`${time.tripId}:${time.departureAt}`, time])).values()]
      .sort((a, b) => a.departureAt - b.departureAt).slice(0, 6);
    const later = !estimates.length && !schedules.length && deduped.length
      ? (french ? "Aucun départ prévu dans les prochaines 24 h. Recherche étendue à 7 jours selon le calendrier publié."
        : "No departures scheduled in the next 24 hours. Published-calendar search extended to 7 days.") : "";
    const empty = french ? "Aucun départ trouvé dans les 7 prochains jours selon le calendrier publié pour ces arrêts. Cela ne signifie pas que la ligne n’existe pas."
      : "No departure found within the next 7 days in the published calendar for these stops. This does not mean the route does not exist.";
    const warning = !futureDate && !estimates.length && !idfmLive?.cancelled && (line.realtime.length || traffic)
      ? (french ? "Temps réel indisponible pour ce trajet." : "Live estimates unavailable for this journey.") : "";
    const dateNote = futureDate
      ? (french ? "Date future : horaires théoriques uniquement, sans temps réel." : "Future date: scheduled times only, no live data.")
      : "";
    const arrivalNote = missingArrivalCount > 0
      ? (french ? "Les trajets sans heure d’arrivée publiée ou estimable ont été exclus." :
        "Journeys without a published or estimated arrival time were excluded.")
      : "";
    const cancellation = cancelled.size ? (french ? "Courses annulées ou sans desserte exclues."
      : "Cancelled trips and skipped stops excluded.") : "";
    const disruptionNotes = traffic ? [
      !traffic.available ? (french ? "Alertes indisponibles : desserte non confirmée." : "Alerts unavailable: service not confirmed.") : "",
      durationFiltered.length !== allowed.length ? (french ? "Passages touchés par une fermeture exclus." : "Departures affected by a closure excluded.") : "",
      idfmLive?.cancelled ? (french ? "Passages annoncés supprimés par l’exploitant." : "Reported departures cancelled by the operator.") : "",
      ...activeRules.filter(r => !r.blocking && [...origin.ids, ...arrival.ids].some(id => stopAffected(r, index, id)))
        .slice(0, 2).map(r => r.message),
    ].filter(Boolean) : [];
    const attribution = line.source.attribution ? `${french ? "Source" : "Source"} : ${line.source.attribution}${
      line.source.updated && Number.isFinite(Date.parse(line.source.updated)) ? ` · ${
        french ? "mise à jour" : "updated"} ${new Intl.DateTimeFormat(french ? "fr-FR" : "en-GB", {
          timeZone: timezone, day: "2-digit", month: "2-digit", year: "numeric",
        }).format(new Date(line.source.updated))}` : ""}` : "";
    const emptyMessage = idfmLive?.cancelled || durationFiltered.length !== allowed.length
      ? (french ? "Aucun passage confirmé pour ce trajet après prise en compte des perturbations."
        : "No confirmed departure for this journey after accounting for disruptions.")
      : options.arrivalBefore !== undefined && enriched.length > 0 && arrivalFiltered.length === 0
        ? (french ? "Aucun départ ne permet d’arriver avant l’heure demandée."
          : "No departure arrives before the requested time.")
      : options.maxDurationSeconds !== undefined && arrivalFiltered.length > 0 && durationFiltered.length === 0
        ? (french ? "Aucun départ ne correspond à la durée maximale demandée."
          : "No departure fits within the requested maximum duration.")
      : serviceDate && deduped.length === 0
        ? (french ? "Aucun départ publié pour ce jour selon les critères choisis."
          : "No published departure for this day matches the selected options.")
      : empty;
    return { ...departureCards({ title: `${modeName(line.mode, line.territory)} ${line.label}`, origin: origin.label, arrival: arrival.label,
      multiPlatform: origin.ids.length > 1, stops: index.stops, times: deduped, timezone, now, french,
      realtime: deduped.some(t => t.realtime) || !!idfmLive?.cancelled,
      notes: [dateNote, arrivalNote, later, warning, cancellation, ...disruptionNotes, index.sourceWarning ?? "", attribution, ...(line.source.limitations ?? [])].filter(Boolean),
      empty: emptyMessage }), source: line.source };
  }
}
