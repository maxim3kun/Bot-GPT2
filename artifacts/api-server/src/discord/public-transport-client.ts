import { logger } from "../lib/logger.js";
import { decodeGtfsRealtime } from "./gtfs-realtime.js";
import { normalizeTransitText, type PublicTransportQuery } from "./transport-query.js";
import { FranceTransportClientBus } from "./public-transport-client-bus.js";
import { MAX_FEED_AGE_SECONDS } from "./public-transport-http.js";
import { isGtfsRealtimeResource, isStaticScheduleResource } from "./public-transport-matching.js";
import { filterDepartures, makeReply, makeScheduledReply } from "./public-transport-replies.js";
import type {
  CatalogResource,
  FeedResult,
  ScheduleResult,
  SearchCandidate,
  TransportSearchResult,
  TransportStopChoice,
} from "./public-transport-types.js";

export class FranceTransportClient extends FranceTransportClientBus {
  async search(query: PublicTransportQuery, language: string, selectedChoice?: string): Promise<TransportSearchResult> {
    if (query.place.length < 2) {
      return {
        kind: "answer",
        content: language === "fr"
          ? "Indique l’arrêt ou la gare recherché, avec sa ville (par exemple : « métro à Châtelet, Paris »)."
          : "Please include a stop or station and its city (for example: “metro at Châtelet, Paris”).",
      };
    }

    const [catalog, geocoded] = await Promise.all([
      this.getCatalog(),
      query.allowNearbyStops ? this.locateCityOrStop(query.place) : this.geocode(query.place),
    ]);
    const coordinates = geocoded?.geometry?.coordinates;
    if (!coordinates || !Number.isFinite(coordinates[0]) || !Number.isFinite(coordinates[1])) {
      return {
        kind: "answer",
        content: language === "fr"
          ? `Je ne trouve pas « ${query.place} » en France. Essaie avec le nom exact de l’arrêt et sa ville.`
          : `I couldn't locate “${query.place}” in France. Try the exact stop name and city.`,
      };
    }
    const latitude = coordinates[1];
    const longitude = coordinates[0];
    const geocodeType = normalizeTransitText(geocoded.properties?.type ?? "");
    const placeTokens = normalizeTransitText(query.place).split(/[^a-z0-9]+/).filter(Boolean);
    const includesStopHint = /\b(?:gare|station|arr[eê]t|stop|halte|a[eé]roport)\b/i.test(query.place);
    const cityTokens = normalizeTransitText(geocoded.properties?.city ?? "").split(/[^a-z0-9]+/).filter(Boolean);
    const hasSpecificPlace = placeTokens.some((token) => !cityTokens.includes(token) && token !== "france");
    if (geocodeType === "municipality" && !includesStopHint && !hasSpecificPlace && !query.allowNearbyStops) {
      return {
        kind: "answer",
        content: language === "fr"
          ? `Dans quelle gare ou à quel arrêt de ${geocoded.properties?.city ?? query.place} veux-tu les prochains passages ?`
          : `Which station or stop in ${geocoded.properties?.city ?? query.place} do you want departures for?`,
      };
    }

    const stopData = await this.nearbyStops(latitude, longitude, query.allowNearbyStops ? 0.025 : 0.009);
    const groups = this.resolveGroups(stopData.features ?? [], catalog, query);
    if (!groups.length) {
      return {
        kind: "answer",
        content: language === "fr"
          ? `Je ne trouve pas d’arrêt correspondant à « ${query.place} » dans les données nationales référencées. Précise le nom exact de l’arrêt et la ville.`
          : `I couldn't find a matching stop for “${query.place}” in the national transport catalogue. Please give the exact stop name and city.`,
      };
    }

    const lineGroups = query.line
      ? await this.filterGroupsByLine(groups, query, stopData.features ?? [])
      : groups;
    if (query.line && !lineGroups.length) {
      return {
        kind: "answer",
        content: language === "fr"
          ? `Je ne trouve pas la ligne **${query.line}** dans les horaires de bus autour de **${query.place}**. Utilise \`!bus ${query.place}\` pour voir les lignes repérées.`
          : `I couldn't find line **${query.line}** in the bus timetables around **${query.place}**. Use \`!bus ${query.place}\` to see detected lines.`,
      };
    }

    const allCandidates: SearchCandidate[] = lineGroups.map((group) => ({
      group,
      resources: group.dataset.resources.filter(isGtfsRealtimeResource).slice(0, 2),
      staticResource: isStaticScheduleResource(group.staticResource)
        ? group.staticResource
        : group.dataset.resources.find(isStaticScheduleResource),
    })).filter((candidate) => candidate.resources.length > 0 || candidate.staticResource != null);

    if (selectedChoice !== undefined) {
      const selectedIndex = Number(selectedChoice);
      if (!Number.isInteger(selectedIndex) || selectedIndex < 0 || selectedIndex >= allCandidates.length) {
        return {
          kind: "answer",
          content: language === "fr" ? "Ce choix d’arrêt n’est plus disponible. Relance ta demande." : "That stop choice is no longer available. Please ask again.",
        };
      }
    } else {
      const topScore = allCandidates[0]?.group.score ?? 0;
      const likelyCandidates = allCandidates.filter((candidate) => candidate.group.score >= topScore - 0.16);
      const distinctStops = new Set(likelyCandidates.map((candidate) => normalizeTransitText(candidate.group.stopName)));
      if (distinctStops.size > 1) {
        const choices: TransportStopChoice[] = allCandidates.slice(0, 25).map((candidate, index) => ({
          value: String(index),
          label: candidate.group.stopName.slice(0, 100),
          description: candidate.group.dataset.title.slice(0, 100),
        }));
        return {
          kind: "choose-stop",
          content: language === "fr"
            ? "Plusieurs arrêts proches correspondent. Choisis celui que tu veux :"
            : "Several nearby stops match. Choose the one you mean:",
          choices,
        };
      }
    }

    const candidates = selectedChoice === undefined
      ? allCandidates
      : [allCandidates[Number(selectedChoice)]!];

    if (!candidates.length) {
      return {
        kind: "answer",
        content: language === "fr"
          ? `Je n’ai trouvé aucun flux ni horaire GTFS ouvert pour **${groups[0]?.stopName ?? query.place}**.`
          : `I found no open real-time feed or GTFS timetable for **${groups[0]?.stopName ?? query.place}**.`,
      };
    }

    const nowSeconds = Math.floor(this.now() / 1000);
    const realtimeCandidates = candidates.filter((candidate) => candidate.resources.length > 0);
    if (!realtimeCandidates.length) {
      const schedules = await this.loadSchedules(candidates, query, nowSeconds);
      const primary = schedules.find((result) => result.departures.length);
      return {
        kind: "answer",
        content: makeScheduledReply(schedules, query, language, nowSeconds),
        ...(primary ? { source: { name: primary.sourceName, url: primary.sourceUrl } } : {}),
      };
    }

    const results = await Promise.all(realtimeCandidates.flatMap(({ group, resources, staticResource }) =>
      resources.map(async (resource): Promise<FeedResult | null> => {
        try {
          const [bytes, metadata] = await Promise.all([
            this.realtimeFeed(resource),
            staticResource ? this.staticMetadata(staticResource) : Promise.resolve(null),
          ]);
          const decoded = decodeGtfsRealtime(bytes, group.stopIds, metadata ?? undefined, nowSeconds);
          const departures = filterDepartures(decoded.departures, query, group.staticResource.modes)
            .filter((departure) => departure.departureAt >= nowSeconds - 20)
            .slice(0, 12);
          const updatedAt = decoded.updatedAt;
          const age = updatedAt == null ? null : nowSeconds - updatedAt;
          return {
            departures,
            updatedAt,
            timezone: metadata?.timezone || "Europe/Paris",
            sourceName: group.dataset.title,
            sourceUrl: group.dataset.page_url,
            stopName: group.stopName,
            stale: age == null || age < -5 * 60 || age > MAX_FEED_AGE_SECONDS,
          };
        } catch (error) {
          logger.debug({ resourceId: resource.id, err: error }, "GTFS-RT feed unavailable");
          return null;
        }
      }),
    ));

    const validResults = results.filter((result): result is FeedResult => result !== null);
    if (!validResults.length) {
      const schedules = await this.loadSchedules(candidates, query, nowSeconds);
      const primary = schedules.find((result) => result.departures.length);
      if (primary) {
        return {
          kind: "answer",
          content: makeScheduledReply(schedules, query, language, nowSeconds),
          source: { name: primary.sourceName, url: primary.sourceUrl },
        };
      }
      return {
        kind: "answer",
        content: language === "fr"
          ? "Les flux de ce réseau sont momentanément indisponibles et aucun horaire programmé exploitable n’a été trouvé. Réessaie dans quelques instants."
          : "This network's live feeds are temporarily unavailable, and no usable scheduled timetable was found. Please try again shortly.",
      };
    }
    const primary = validResults
      .filter((result) => !result.stale && result.departures.length)
      .sort((a, b) => a.departures[0]!.departureAt - b.departures[0]!.departureAt)[0];
    return {
      kind: "answer",
      content: makeReply(validResults, query, language, nowSeconds),
      ...(primary ? { source: { name: primary.sourceName, url: primary.sourceUrl } } : {}),
    };
  }

  private async loadSchedules(candidates: SearchCandidate[], query: PublicTransportQuery, nowSeconds: number): Promise<ScheduleResult[]> {
    return (await Promise.all(candidates
      .filter((candidate): candidate is SearchCandidate & { staticResource: CatalogResource } => candidate.staticResource != null)
      .map(async ({ group, staticResource }) => {
        try {
          const decoded = await this.scheduledDepartures(staticResource, group.stopIds, nowSeconds);
          return {
            ...decoded,
            departures: filterDepartures(decoded.departures, query, group.staticResource.modes),
            sourceName: group.dataset.title,
            sourceUrl: group.dataset.page_url,
            stopName: group.stopName,
          };
        } catch (error) {
          logger.debug({ resourceId: staticResource.id, err: error }, "GTFS scheduled timetable unavailable");
          return null;
        }
      }))).filter((result): result is ScheduleResult => result !== null);
  }
}
