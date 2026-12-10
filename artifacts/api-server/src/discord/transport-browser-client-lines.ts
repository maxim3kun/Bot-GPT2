import { isGtfsRealtimeResource, modeMatches, type CatalogResource,
  type TransportLocation } from "./public-transport.js";
import { normalizeTransitText, type TransitMode } from "./transport-query.js";
import { scanRoutesAtStops } from "./gtfs-journey.js";
import { logger } from "../lib/logger.js";
import { isIdfmGtfs, type GtfsSelection } from "./gtfs-selective.js";
import { sourceLimitations } from "./quebec-sources.js";
import { TransportDataError } from "./transport-data-error.js";
import { resourceVersion } from "./transport-metadata-cache.js";
import { createHash } from "node:crypto";
import { nationalSourceInfo } from "./national-gtfs-transport.js";
import { isMobilityDatabaseResource } from "./mobility-database-transport.js";
import { declaredRegionMatches, isFranceWideNetwork, isPublicTimetableResource,
  publishedModes, publishedRouteCount } from "./transport-browser-catalog.js";
import type { LineListing, TransportLine } from "./transport-browser-types.js";
import type { TransportProvider } from "./transport-provider.js";
import { TransportBrowserClientRegions } from "./transport-browser-client-regions.js";

export class TransportBrowserClientLines extends TransportBrowserClientRegions {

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
}
