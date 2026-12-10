import { normalizeTransitText, type PublicTransportQuery } from "./transport-query.js";
import { FranceTransportClientCore } from "./public-transport-client-core.js";
import {
  isGtfsRealtimeResource,
  isStaticScheduleResource,
  lineMatches,
  modeMatches,
  normalizeMode,
  stopScore,
} from "./public-transport-matching.js";
import type {
  BusNetworkListing,
  CatalogDataset,
  CatalogResource,
  CatalogStop,
  ResolvedStopGroup,
} from "./public-transport-types.js";

export class FranceTransportClientBus extends FranceTransportClientCore {
  protected resolveGroups(
    features: CatalogStop[],
    catalog: CatalogDataset[],
    query: PublicTransportQuery,
  ): ResolvedStopGroup[] {
    const resourceToDataset = new Map<number, { dataset: CatalogDataset; resource: CatalogResource }>();
    for (const dataset of catalog) {
      if (dataset.type !== "public-transit") continue;
      for (const resource of dataset.resources ?? []) resourceToDataset.set(resource.id, { dataset, resource });
    }

    const groups = new Map<string, ResolvedStopGroup>();
    for (const feature of features) {
      const stop = feature.properties;
      const stopId = stop?.stop_id;
      const stopName = stop?.stop_name?.trim();
      if (!stopId || !stopName || stop.location_type === 2 || stop.location_type === 3 || stop.location_type === 4) continue;
      const match = resourceToDataset.get(Number(stop.resource_id));
      if (!match || !modeMatches(query.mode, match.resource.modes)) continue;
      if (normalizeMode(match.resource.format) === "gtfs" && !isStaticScheduleResource(match.resource)) continue;
      const score = stopScore(query.place, stopName);
      if (!query.allowNearbyStops && score < 0.45) continue;

      const key = `${match.dataset.id}:${match.resource.id}`;
      const current = groups.get(key);
      if (current) {
        current.stopIds.add(stopId);
        if (score > current.score) {
          current.stopName = stopName;
          current.score = score;
        }
      } else {
        groups.set(key, {
          dataset: match.dataset,
          staticResource: match.resource,
          stopIds: new Set([stopId]),
          stopName,
          score,
        });
      }
    }
    return [...groups.values()].sort((a, b) => b.score - a.score).slice(0, query.allowNearbyStops ? 40 : 8);
  }

  protected async filterGroupsByLine(
    groups: ResolvedStopGroup[],
    query: PublicTransportQuery,
    features: CatalogStop[],
  ): Promise<ResolvedStopGroup[]> {
    if (!query.line) return groups;
    const stopNames = new Map((features ?? []).flatMap((feature) => {
      const stopId = feature.properties?.stop_id;
      const stopName = feature.properties?.stop_name?.trim();
      return stopId && stopName ? [[stopId, stopName] as const] : [];
    }));

    const matched = await Promise.all(groups.map(async (group) => {
      const staticResource = isStaticScheduleResource(group.staticResource)
        ? group.staticResource
        : group.dataset.resources.find(isStaticScheduleResource);
      if (!staticResource) return [];

      const routes = await this.routesAtStops(staticResource, group.stopIds);
      const routeMatches = routes.filter((route) =>
        lineMatches(query.line!, [route.shortName, route.longName, route.routeId]) &&
        (!query.mode || route.mode === query.mode || (route.mode == null && modeMatches(query.mode, staticResource.modes))),
      );
      if (!routeMatches.length) return [];

      const servedStopIds = new Set(routeMatches.flatMap((route) => route.stopIds));
      const stopIds = [...group.stopIds].filter((stopId) => servedStopIds.has(stopId));
      if (!query.allowNearbyStops) {
        return stopIds.length ? [{ ...group, stopIds: new Set(stopIds) }] : [];
      }
      return stopIds.map((stopId) => ({
        ...group,
        stopIds: new Set([stopId]),
        stopName: stopNames.get(stopId) ?? group.stopName,
      }));
    }));

    return matched.flat().sort((a, b) => b.score - a.score).slice(0, 25);
  }

  async listBusDirectory(language: string, prefix = "!"): Promise<string> {
    const catalog = await this.getCatalog();
    const french = language === "fr";
    const entries = catalog
      .filter((dataset) => {
        const publisher = typeof dataset.publisher === "string" ? dataset.publisher : dataset.publisher?.name ?? "";
        const coversOise = dataset.covered_area?.some((area) => area.insee === "60");
        const isOiseMobility = normalizeTransitText(publisher).includes("oise mobilite");
        const hasUsableData = dataset.resources.some((resource) =>
          isStaticScheduleResource(resource) || isGtfsRealtimeResource(resource),
        );
        return dataset.type === "public-transit" && (coversOise || isOiseMobility) && hasUsableData &&
          !normalizeTransitText(dataset.title).startsWith("tad ");
      })
      .map((dataset) => ({
        area: dataset.covered_area?.map((area) => area.nom).filter(Boolean).join(", ") || (french ? "Oise" : "Oise, France"),
        title: dataset.title,
        realtime: dataset.resources.some(isGtfsRealtimeResource),
      }))
      .sort((a, b) => a.area.localeCompare(b.area, language) || a.title.localeCompare(b.title, language));

    if (!entries.length) {
      return french
        ? "Je n’arrive pas à charger le catalogue des réseaux de bus pour le moment. Réessaie dans quelques instants."
        : "I can't load the bus-network directory right now. Please try again shortly.";
    }

    const items = entries.map((entry) =>
      `• **${entry.area}** — ${entry.title} · ${entry.realtime
        ? (french ? "temps réel référencé" : "real-time feed listed")
        : (french ? "horaires théoriques" : "scheduled times")}`,
    );
    const header = french
      ? "Réseaux de bus référencés dans l’Oise :"
      : "Bus networks listed for Oise, France:";
    const footer = french
      ? `\nLa disponibilité réelle est contrôlée à chaque recherche. \`${prefix}bus <ville>\` liste les lignes ; \`${prefix}bus <ville> <ligne>\` donne les prochains passages. La recherche fonctionne aussi ailleurs en France.`
      : `\nFeed availability is checked for each lookup. \`${prefix}bus <city>\` lists routes; \`${prefix}bus <city> <line>\` shows upcoming departures. The lookup also works elsewhere in France.`;
    let body = items.join("\n");
    while (`${header}\n${body}${footer}`.length > 1_900 && items.length > 1) {
      items.pop();
      body = items.join("\n");
    }
    return `${header}\n${body}${footer}`;
  }

  async listBusCity(city: string, language: string, prefix = "!"): Promise<string> {
    const french = language === "fr";
    const [catalog, geocoded] = await Promise.all([this.getCatalog(), this.locateCityOrStop(city)]);
    const coordinates = geocoded?.geometry?.coordinates;
    if (!coordinates || !Number.isFinite(coordinates[0]) || !Number.isFinite(coordinates[1])) {
      return french
        ? `Je ne trouve pas « ${city} » en France. Vérifie le nom de la ville.`
        : `I couldn't locate “${city}” in France. Check the city name.`;
    }

    const features = (await this.nearbyStops(coordinates[1], coordinates[0], 0.025)).features ?? [];
    const query: PublicTransportQuery = { place: city, mode: "bus", allowNearbyStops: true };
    const groups = this.resolveGroups(features, catalog, query);
    const stopNames = new Map(features.flatMap((feature) => {
      const stopId = feature.properties?.stop_id;
      const stopName = feature.properties?.stop_name?.trim();
      return stopId && stopName ? [[stopId, stopName] as const] : [];
    }));

    const networkResults = await Promise.all(groups.map(async (group): Promise<BusNetworkListing | null> => {
      const resource = isStaticScheduleResource(group.staticResource)
        ? group.staticResource
        : group.dataset.resources.find(isStaticScheduleResource);
      if (!resource) return null;
      const routes = await this.routesAtStops(resource, group.stopIds);
      const busRoutes = routes.filter((route) =>
        route.mode === "bus" || (route.mode == null && modeMatches("bus", resource.modes)),
      );
      if (!busRoutes.length) return null;

      const lines = new Map<string, Set<string>>();
      for (const route of busRoutes) {
        const label = route.shortName || route.longName || route.routeId;
        const names = lines.get(label) ?? new Set<string>();
        for (const stopId of route.stopIds) {
          const stopName = stopNames.get(stopId);
          if (stopName) names.add(stopName);
        }
        lines.set(label, names);
      }
      return {
        area: group.dataset.covered_area?.map((area) => area.nom).filter(Boolean).join(", ") || group.dataset.title,
        title: group.dataset.title,
        realtime: group.dataset.resources.some(isGtfsRealtimeResource),
        lines: [...lines.entries()]
          .map(([label, names]) => ({ label, stopNames: [...names].sort((a, b) => a.localeCompare(b, language)) }))
          .sort((a, b) => a.label.localeCompare(b.label, language, { numeric: true })),
      };
    }));

    const byNetwork = new Map<string, BusNetworkListing>();
    for (const result of networkResults) {
      if (!result) continue;
      const current = byNetwork.get(result.title);
      if (!current) {
        byNetwork.set(result.title, result);
        continue;
      }
      const merged = new Map(current.lines.map((line) => [line.label, new Set(line.stopNames)]));
      for (const line of result.lines) {
        const names = merged.get(line.label) ?? new Set<string>();
        line.stopNames.forEach((name) => names.add(name));
        merged.set(line.label, names);
      }
      current.lines = [...merged.entries()]
        .map(([label, names]) => ({ label, stopNames: [...names].sort((a, b) => a.localeCompare(b, language)) }))
        .sort((a, b) => a.label.localeCompare(b.label, language, { numeric: true }));
    }

    const networks = [...byNetwork.values()].sort((a, b) =>
      Number(b.realtime) - Number(a.realtime) || a.title.localeCompare(b.title, language),
    );
    if (!networks.length) {
      return french
        ? `Aucune ligne de bus avec horaires ouverts n’a été repérée près de **${city}**. Essaie une ville voisine ou un nom d’arrêt précis.`
        : `No bus routes with open timetable data were found near **${city}**. Try a nearby city or an exact stop name.`;
    }

    const header = french
      ? `Lignes de bus repérées près de **${city}** :`
      : `Bus routes found near **${city}**:`;
    const body = networks.slice(0, 10).map((network) => {
      const labels = network.lines.slice(0, 18).map((line) => `\`${line.label}\``).join(", ");
      const more = network.lines.length > 18 ? (french ? ", …" : ", …") : "";
      const status = network.realtime
        ? (french ? "temps réel référencé" : "real-time feed listed")
        : (french ? "horaires théoriques" : "scheduled times");
      return `• **${network.title}** · ${status}\n  ${french ? "Lignes" : "Routes"} : ${labels}${more}`;
    });
    const footer = french
      ? `\nPour les passages : \`${prefix}bus ${city} <ligne>\`, ou \`${prefix}bus ${city} vers <destination> <ligne>\`. Si plusieurs arrêts correspondent, le bot te demandera de choisir.`
      : `\nFor departures: \`${prefix}bus ${city} <line>\`, or \`${prefix}bus ${city} to <destination> <line>\`. If several stops match, the bot will ask you to choose.`;
    let content = `${header}\n${body.join("\n")}${footer}`;
    while (content.length > 1_900 && body.length > 1) {
      body.pop();
      content = `${header}\n${body.join("\n")}${footer}`;
    }
    return content.length > 1_900 ? `${content.slice(0, 1_895)}…` : content;
  }
}
