import { buildJourneyIndex, journeyPairs, scanRoutesAtStops, type JourneyIndex,
  type JourneyStop } from "./gtfs-journey.js";
import { logger } from "../lib/logger.js";
import { addConnections } from "./gtfs-connections.js";
import { isIdfmGtfs } from "./gtfs-selective.js";
import { localDate } from "./gtfs-realtime.js";
import { TransportDataError } from "./transport-data-error.js";
import { resourceVersion } from "./transport-metadata-cache.js";
import { routeMatchesRequested } from "./transport-query.js";
import { nationalTimezone, nationalTimezoneMatches } from "./national-gtfs-transport.js";
import { isMobilityDatabaseResource } from "./mobility-database-transport.js";
import type { TransportProvider } from "./transport-provider.js";
import { arrivalOptions, averagePoint, distanceMeters, groupStops, originOptions,
  stopPoint } from "./transport-browser-stops.js";
import type { StopGroup, TransportLine } from "./transport-browser-types.js";
import { TransportBrowserClientLines } from "./transport-browser-client-lines.js";

export class TransportBrowserClientJourney extends TransportBrowserClientLines {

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
}
