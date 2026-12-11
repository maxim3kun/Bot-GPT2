import { createHash } from "node:crypto";
import type { TransportLocation } from "./public-transport.js";
import type { TransportTerritory } from "./transport-provider.js";
import type { OSMResult } from "./mobility-database-config.js";
import { MobilityDatabaseTransportClientCatalog } from "./mobility-database-client-catalog.js";
import { recordUsage } from "../lib/bot-stats.js";

let geocodeQueue: Promise<unknown> = Promise.resolve();
let lastGeocodeAt = 0;
export function queueMobilityGeocode<T>(load: () => Promise<T>): Promise<T> {
  const request = geocodeQueue.catch(() => undefined).then(async () => {
    const delay = Math.max(0, 1_000 - (Date.now() - lastGeocodeAt));
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    lastGeocodeAt = Date.now();
    return load();
  });
  geocodeQueue = request.catch(() => undefined);
  return request;
}
function normalizePlace(value: string): string {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("en").trim();
}

export class MobilityDatabaseTransportClientGeocode extends MobilityDatabaseTransportClientCatalog {
  private readonly addressCache = new Map<string, { expiresAt: number; value: TransportLocation[] }>();
  private readonly addressPending = new Map<string, Promise<TransportLocation[]>>();

  async municipalities(place: string, countryCode: string): Promise<TransportLocation[]> {
    const code = countryCode.trim().toUpperCase();
    const query = normalizePlace(place);
    if (!/^[A-Z]{2}$/.test(code) || query.length < 2 || query.length > 100) return [];
    const privateQuery = /\d/.test(place) ||
      /\b(?:street|road|avenue|rue|route|chemin|boulevard|lane|drive|square|platz|strasse|calle|avenida|rua)\b/i.test(query);
    const cacheKey = `${code}:${query}`;
    if (privateQuery) {
      const cached = this.addressCache.get(cacheKey);
      if (cached && cached.expiresAt > this.now()) return cached.value;
      const pending = this.addressPending.get(cacheKey);
      if (pending) return pending;
      const request = queueMobilityGeocode(() => this.fetchGeocodedPlaces(place, query, code));
      this.addressPending.set(cacheKey, request);
      try {
        const value = await request;
        this.addressCache.set(cacheKey, { expiresAt: this.now() + 5 * 60_000, value });
        return value;
      } finally {
        this.addressPending.delete(cacheKey);
      }
    }
    return this.metadata.get<TransportLocation[]>({
      territory: `mobility:${code}`, provider: "nominatim", kind: "locations",
      source: `settlements:${query}`, version: "mobility-country-geocoder-v2",
    }, 24 * 60 * 60_000, () => queueMobilityGeocode(() => this.fetchGeocodedPlaces(place, query, code)));
  }

  private async fetchGeocodedPlaces(place: string, query: string, code: string): Promise<TransportLocation[]> {
    const url = new URL("https://nominatim.openstreetmap.org/search");
    url.searchParams.set("q", place.trim());
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("addressdetails", "1");
    url.searchParams.set("limit", "15");
    url.searchParams.set("countrycodes", code.toLowerCase());
    let response: Response;
    try {
      response = await this.request(url.href, {
        headers: { accept: "application/json", "user-agent": "MaximeGPT public transport/1.0" },
      }, 8_000);
    } catch {
      throw new Error("OpenStreetMap geocoding failed or timed out");
    }
    let body: unknown;
    try { body = await this.json<unknown>(response); }
    catch { throw new Error("OpenStreetMap returned an invalid location response"); }
    if (!Array.isArray(body)) throw new Error("OpenStreetMap returned an invalid location list");
    recordUsage("nominatim");
    const countryName = new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
    const places = (body as OSMResult[]).flatMap(result => {
      const resultClass = result.class ?? result.category;
      const resultType = String(result.type ?? "");
      const isPlace = resultClass === "place" &&
        ["city", "town", "village", "municipality", "hamlet"].includes(resultType);
      const isExactBoundary = resultClass === "boundary" && resultType === "administrative" &&
        normalizePlace(String(result.name ?? "")) === query;
      const isStop = resultClass === "highway" && resultType === "bus_stop" ||
        resultClass === "amenity" && ["bus_station", "bus_stop"].includes(resultType) ||
        resultClass === "public_transport" && ["platform", "stop_position", "station"].includes(resultType) ||
        resultClass === "railway" && ["station", "halt", "tram_stop", "subway_entrance"].includes(resultType);
      const hasAddress = typeof result.address?.road === "string" &&
        (typeof result.address.house_number === "string" || resultType === "house" ||
          resultClass === "highway" && ["road", "residential", "service", "tertiary", "secondary", "primary"].includes(resultType));
      const isAddress = hasAddress || resultClass === "building" && resultType === "house";
      if ((!isPlace && !isExactBoundary && !isStop && !isAddress) ||
        String(result.address?.country_code ?? "").toUpperCase() !== code) return [];
      const latitude = Number(result.lat), longitude = Number(result.lon);
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
        Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return [];
      const road = typeof result.address?.road === "string" ? result.address.road.trim() : "";
      const number = typeof result.address?.house_number === "string" ? result.address.house_number.trim() : "";
      const fallbackName = isAddress ? [number, road].filter(Boolean).join(" ")
        : typeof result.display_name === "string" ? result.display_name.split(",")[0]?.trim() ?? "" : "";
      const name = typeof result.name === "string" && result.name.trim() ? result.name.trim() : fallbackName;
      if (!name) return [];
      const area = typeof result.address?.state === "string" ? result.address.state
        : typeof result.address?.county === "string" ? result.address.county : undefined;
      const displayName = typeof result.display_name === "string" ? result.display_name.trim() : "";
      const label = (isStop || isAddress) && displayName
        ? displayName.slice(0, 180) : [name, area, countryName].filter(Boolean).join(" · ");
      const id = `osm:mobility:${code}:${createHash("sha256")
        .update(`${normalizePlace(name)}:${latitude.toFixed(5)}:${longitude.toFixed(5)}`).digest("hex").slice(0, 16)}`;
      return [{
        id, name, label, ...(area ? { area } : {}), latitude, longitude,
        territory: `mobility:${code}` as TransportTerritory, mobilityCountryCode: code,
        ...((isStop || isAddress) ? { kind: "address" as const } : {}),
      }];
    });
    const exact = places.filter(location => normalizePlace(location.name) === query);
    const ordered = exact.length
      ? [...exact, ...places.filter(location => !exact.includes(location))]
      : places;
    return ordered.slice(0, 25);
  }
}
