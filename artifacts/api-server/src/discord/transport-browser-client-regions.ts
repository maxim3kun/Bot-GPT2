import { FranceTransportClient, isGtfsRealtimeResource, modeMatches, type CatalogDataset,
  type TransportLocation } from "./public-transport.js";
import { normalizeTransitText, routeMatchesRequested, type TransitMode } from "./transport-query.js";
import { logger } from "../lib/logger.js";
import { administrativeRegionCountryCode, administrativeRegionWithinTerritory,
  supportsAdministrativeRegionBrowsing, type TransportTerritory } from "./transport-provider.js";
import { inBounds } from "./quebec-sources.js";
import { TransportDataError } from "./transport-data-error.js";
import { coveredFrenchRegions, isRegionName, regionalNetworks, type TransportRegion } from "./transport-regions.js";
import { NationalGtfsTransportClient } from "./national-gtfs-transport.js";
import { isMobilityDatabaseResource } from "./mobility-database-transport.js";
import { administrativeRegions } from "./administrative-region-boundaries.js";
import { isPublicTimetableResource, publishedModes } from "./transport-browser-catalog.js";
import type { LineListing, TransportLine } from "./transport-browser-types.js";
import { TransportBrowserClientCore } from "./transport-browser-client-core.js";

export class TransportBrowserClientRegions extends TransportBrowserClientCore {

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
}
