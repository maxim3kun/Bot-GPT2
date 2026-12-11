import type { CatalogResource, StopCollection } from "./public-transport.js";
import { scanRoutesAtStops, scanRows } from "./gtfs-journey.js";
import { parseGtfsStaticMetadata, routeTypeToMode } from "./gtfs-realtime.js";
import type { ReferenceRoute, ReferenceStop } from "./transport-reference-tables.js";
import { resourceVersion } from "./transport-metadata-cache.js";
import type { TransportTerritory } from "./transport-provider.js";
import { RESOURCE_PROVIDER } from "./mobility-database-config.js";
import { MobilityDatabaseTransportClientRegions } from "./mobility-database-client-regions.js";

export class MobilityDatabaseTransportClientTables extends MobilityDatabaseTransportClientRegions {
  async nearbyStopsForResources(latitude: number, longitude: number, resources: CatalogResource[]): Promise<StopCollection> {
    const features: NonNullable<StopCollection["features"]> = [];
    const radiusMeters = 8_000;
    for (const resource of resources.slice(0, 1)) {
      const rows: Array<{ id: string; name: string; latitude: number; longitude: number; type: number }> = [];
      await scanRows(await this.staticFeed(resource), "stops.txt", row => {
        if (rows.length >= 60_000 || !row.stop_id) return;
        const lat = Number(row.stop_lat), lon = Number(row.stop_lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return;
        const type = Number(row.location_type || 0);
        const dLat = (lat - latitude) * Math.PI / 180, dLon = (lon - longitude) * Math.PI / 180;
        const haversine = 2 * 6_371_000 * Math.asin(Math.sqrt(
          Math.sin(dLat / 2) ** 2 + Math.cos(latitude * Math.PI / 180) * Math.cos(lat * Math.PI / 180) *
          Math.sin(dLon / 2) ** 2));
        if (haversine <= radiusMeters) rows.push({ id: row.stop_id, name: row.stop_name || row.stop_id, latitude: lat, longitude: lon, type });
      });
      for (const stop of rows) features.push({ properties: { resource_id: resource.id, stop_id: stop.id,
        stop_name: stop.name, location_type: stop.type } });
    }
    return { features };
  }

  async referenceRoutes(resource: CatalogResource): Promise<ReferenceRoute[]> {
    const feedId = typeof resource.metadata?.mobilityFeedId === "string"
      ? resource.metadata.mobilityFeedId : String(resource.id);
    const countryCode = typeof resource.metadata?.mobilityCountryCode === "string"
      ? resource.metadata.mobilityCountryCode.toUpperCase() : "ZZ";
    const territory = `mobility:${countryCode}` as TransportTerritory;
    return this.metadata.get({
      territory, provider: RESOURCE_PROVIDER, kind: "routes",
      source: `feed-routes:${feedId}`, version: resourceVersion(resource),
    }, 7 * 24 * 60 * 60_000, async () => {
      const metadata = parseGtfsStaticMetadata(await this.staticFeed(resource));
      const scheduledServices = new Set(metadata.calendars.keys());
      for (const key of metadata.calendarExceptions.keys()) scheduledServices.add(key.slice(key.indexOf(":") + 1));
      const scheduledRoutes = new Set([...metadata.trips.values()]
        .filter(trip => scheduledServices.has(trip.serviceId)).map(trip => trip.routeId));
      return [...metadata.routes].flatMap(([routeId, route]) => {
        const mode = routeTypeToMode(route.type);
        return mode && scheduledRoutes.has(routeId)
          ? [{ routeId, shortName: route.shortName, longName: route.longName, mode, stopIds: [] }]
          : [];
      });
    });
  }

  async referenceStops(resource: CatalogResource): Promise<ReferenceStop[]> {
    const stops: ReferenceStop[] = [];
    await scanRows(await this.staticFeed(resource), "stops.txt", row => {
      if (stops.length >= 60_000 || !row.stop_id) return;
      const latitude = Number(row.stop_lat), longitude = Number(row.stop_lon);
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
        Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return;
      stops.push({ id: row.stop_id, name: row.stop_name || row.stop_id,
        parent: row.parent_station || "", latitude, longitude, type: Number(row.location_type || 0) });
    });
    if (!stops.length) throw new Error("Mobility Database GTFS contains no usable stops");
    return stops;
  }

  async discoverRoutesAtStops(resource: CatalogResource, stopIds: ReadonlySet<string>, _mode: "bus" | "metro" | "tram" | "rail",
    requestedLine = "") {
    return scanRoutesAtStops(await this.staticFeed(resource), stopIds, requestedLine);
  }
}
