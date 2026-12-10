import { normalizeTransitText } from "./transport-query.js";
import { logger } from "../lib/logger.js";
import { connectionPaths } from "./gtfs-connections.js";
import { isIdfmGtfs } from "./gtfs-selective.js";
import type { JourneyIndex, JourneyStop } from "./gtfs-journey.js";
import type { StopGroup, TransportLine } from "./transport-browser-types.js";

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

export function stopPoint(stop: JourneyStop | undefined) {
  return stop && Number.isFinite(stop.latitude) && Number.isFinite(stop.longitude)
    ? { latitude: stop.latitude!, longitude: stop.longitude! } : undefined;
}

export function averagePoint(stops: JourneyStop[], ids: readonly string[]) {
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

export function distanceMeters(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }) {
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
