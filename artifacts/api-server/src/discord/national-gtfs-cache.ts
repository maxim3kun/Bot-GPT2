import { deflateSync, inflateSync } from "node:zlib";
import type { JourneyIndex } from "./gtfs-journey.js";
import { TransportDataError } from "./transport-data-error.js";

export type PackedNationalJourney = { payload: string };

export function packNationalJourney(index: JourneyIndex): PackedNationalJourney {
  const payload = deflateSync(Buffer.from(JSON.stringify({
    routeId: index.routeId, sourceWarning: index.sourceWarning,
    metadata: { routes: [...index.metadata.routes], trips: [...index.metadata.trips],
      calendars: [...index.metadata.calendars], calendarExceptions: [...index.metadata.calendarExceptions],
      timezone: index.metadata.timezone },
    visits: [...index.visits], stops: [...index.stops],
    frequencies: index.frequencies ? [...index.frequencies] : [],
  }))).toString("base64");
  if (payload.length > 3_800_000) throw new TransportDataError("L’horaire GTFS national dépasse la taille maximale du cache réutilisable.");
  return { payload };
}

export function unpackNationalJourney(value: PackedNationalJourney): JourneyIndex {
  try {
    const dto = JSON.parse(inflateSync(Buffer.from(value.payload, "base64"),
      { maxOutputLength: 32 * 1024 * 1024 }).toString("utf8"));
    const metadata = dto.metadata;
    return { routeId: dto.routeId, metadata: {
      routes: new Map(metadata.routes), trips: new Map(metadata.trips), calendars: new Map(metadata.calendars),
      calendarExceptions: new Map(metadata.calendarExceptions), timezone: metadata.timezone,
    }, visits: new Map(dto.visits), stops: new Map(dto.stops), connectionsUnavailable: true,
    frequencies: new Map(dto.frequencies ?? []),
    ...(typeof dto.sourceWarning === "string" ? { sourceWarning: dto.sourceWarning } : {}) };
  } catch { throw new TransportDataError("Le cache GTFS national du trajet est illisible."); }
}

let geocodeQueue: Promise<unknown> = Promise.resolve();
let lastGeocodeAt = 0;
export function queueGeocode<T>(load: () => Promise<T>): Promise<T> {
  const request = geocodeQueue.catch(() => undefined).then(async () => {
    const delay = Math.max(0, 1_000 - (Date.now() - lastGeocodeAt));
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    lastGeocodeAt = Date.now();
    return load();
  });
  geocodeQueue = request.catch(() => undefined);
  return request;
}

export function scheduleMetadataRefresh(refresh: () => void) {
  const timer = setTimeout(refresh, 2_000);
  timer.unref?.();
}
