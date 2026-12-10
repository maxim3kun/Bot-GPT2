import { TransportDataError } from "./transport-data-error.js";
import type { GeoJsonBoundary } from "./transport-regions.js";

export function validBoundary(value: unknown): value is GeoJsonBoundary {
  if (!value || typeof value !== "object") return false;
  const geometry = value as { type?: unknown; coordinates?: unknown };
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] :
    geometry.type === "MultiPolygon" ? geometry.coordinates : null;
  if (!Array.isArray(polygons) || polygons.length > 10_000) return false;
  let points = 0;
  return polygons.every(polygon => Array.isArray(polygon) && polygon.length > 0 &&
    polygon.every(ring => Array.isArray(ring) && ring.length >= 4 && ring.every(point => {
      points++;
      return points <= 200_000 && Array.isArray(point) && point.length >= 2 &&
        Number.isFinite(point[0]) && Number.isFinite(point[1]) &&
        Math.abs(point[0]) <= 180 && Math.abs(point[1]) <= 90;
    })));
}

type PreparedRing = { points: number[][]; minX: number; maxX: number; minY: number; maxY: number };
function prepareRing(points: number[][]): PreparedRing {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const point of points) {
    minX = Math.min(minX, point[0]!); maxX = Math.max(maxX, point[0]!);
    minY = Math.min(minY, point[1]!); maxY = Math.max(maxY, point[1]!);
  }
  return { points, minX, maxX, minY, maxY };
}
function insideRing(ring: PreparedRing, longitude: number, latitude: number): boolean {
  if (longitude < ring.minX || longitude > ring.maxX || latitude < ring.minY || latitude > ring.maxY) return false;
  let inside = false;
  const points = ring.points;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i]!, [xj, yj] = points[j]!;
    const cross = (longitude - xi!) * (yj! - yi!) - (latitude - yi!) * (xj! - xi!);
    if (Math.abs(cross) < 1e-10 && longitude >= Math.min(xi!, xj!) && longitude <= Math.max(xi!, xj!) &&
      latitude >= Math.min(yi!, yj!) && latitude <= Math.max(yi!, yj!)) return true;
    if ((yi! > latitude) !== (yj! > latitude) &&
      longitude < (xj! - xi!) * (latitude - yi!) / (yj! - yi!) + xi!) inside = !inside;
  }
  return inside;
}

type PreparedPolygon = { outer: PreparedRing; holes: PreparedRing[] };
export function prepareBoundary(boundary: GeoJsonBoundary): PreparedPolygon[] {
  const polygons = boundary.type === "Polygon" ? [boundary.coordinates] : boundary.coordinates;
  return polygons.flatMap(polygon => {
    const [outer, ...holes] = polygon.map(prepareRing);
    return outer ? [{ outer, holes }] : [];
  });
}
export function insideBoundary(polygons: PreparedPolygon[], latitude: number, longitude: number): boolean {
  return polygons.some(polygon => insideRing(polygon.outer, longitude, latitude) &&
    !polygon.holes.some(hole => insideRing(hole, longitude, latitude)));
}

/** GeoJSON boundaries are used only to scope public stops; no centroid approximation. */
export function boundaryContains(boundary: GeoJsonBoundary, latitude: number, longitude: number): boolean {
  return insideBoundary(prepareBoundary(boundary), latitude, longitude);
}

export async function boundedJson<T>(response: Response, maximumBytes: number): Promise<T> {
  const length = Number(response.headers.get("content-length"));
  if (Number.isFinite(length) && length > maximumBytes) {
    await response.body?.cancel();
    throw new TransportDataError("La limite de taille des limites administratives est dépassée.");
  }
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    if (Buffer.byteLength(text) > maximumBytes) throw new TransportDataError("La limite de taille des limites administratives est dépassée.");
    try { return JSON.parse(text) as T; }
    catch { throw new TransportDataError("La géométrie administrative est illisible."); }
  }
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximumBytes) {
        await reader.cancel();
        throw new TransportDataError("La limite de taille des limites administratives est dépassée.");
      }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(Buffer.concat(chunks, total).toString("utf8")) as T; }
  catch { throw new TransportDataError("La géométrie administrative est illisible."); }
}
