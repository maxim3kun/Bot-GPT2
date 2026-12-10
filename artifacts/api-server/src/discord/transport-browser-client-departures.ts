import { journeyPairs, realtimeJourneys, scheduledJourneys, type JourneyIndex } from "./gtfs-journey.js";
import { logger } from "../lib/logger.js";
import { connectedJourneys, connectionCards } from "./transport-connections.js";
import { departureCards } from "./transport-presentation.js";
import { withArrivalApproximations } from "./transport-arrivals.js";
import { idfmTimeAllowed, ruleActive, stopAffected, stopClosed } from "./idfm-live.js";
import { localDate, scheduledEpoch } from "./gtfs-realtime.js";
import { TransportDataError } from "./transport-data-error.js";
import { isMobilityDatabaseResource } from "./mobility-database-transport.js";
import { MODE_NAMES, modeName, type StopGroup, type TransportDepartureResult,
  type TransportLine, type TransportTimeOptions } from "./transport-browser-types.js";
import { TransportBrowserClientJourney } from "./transport-browser-client-journey.js";

export class TransportBrowserClient extends TransportBrowserClientJourney {

  async departures(line: TransportLine, index: JourneyIndex, origin: StopGroup, arrival: StopGroup, language: string,
    options: TransportTimeOptions = {}): Promise<TransportDepartureResult> {
    if (line.territory === "en" && !isMobilityDatabaseResource(line.resource))
      return this.england.departures(line, index, origin, arrival, language, options);
    if (line.territory === "sg" && line.mode === "bus" && !isMobilityDatabaseResource(line.resource))
      return this.singapore.departures(line, index, origin, arrival, language, options);
    const french = language === "fr";
    const now = Math.floor(this.now() / 1000);
    const timezone = index.metadata.timezone || "Europe/Paris";
    const today = localDate(now, timezone);
    const serviceDate = options.serviceDate;
    const dateStart = serviceDate ? scheduledEpoch(serviceDate, "00:00:00", timezone) : undefined;
    if (serviceDate && dateStart === null) throw new TransportDataError("La date du trajet est invalide.");
    const futureDate = !!serviceDate && serviceDate > today;
    const scheduleReference = futureDate ? dateStart! - 1 : now;
    const notBefore = Math.max(futureDate ? dateStart! : now, options.departureAfter ?? dateStart ?? now);
    const realtimePromise = !futureDate && arrival.viaTransfer ? Promise.all(line.realtime.map(async (resource) => {
      try { return await this.providerForLine(line).realtimeFeed(resource); }
      catch (error) {
        logger.debug({ resourceId: resource.id, err: error }, "Transport connection realtime unavailable");
        return null;
      }
    })) : Promise.resolve([]);
    const traffic = futureDate ? null : await this.traffic(line, index);
    const activeRules = traffic?.rules.filter(r => ruleActive(r, now)) ?? [];
    const uncertain = activeRules.find(r => r.blocking && !r.tripIds?.size && r.unresolved);
    const endpointsClosed = traffic && [origin, arrival].some(group => group.ids.every(id => stopClosed(traffic, index, id, now)));
    if (uncertain || endpointsClosed) {
      const message = uncertain?.message ?? activeRules.find(r => r.blocking &&
        [...origin.ids, ...arrival.ids].some(id => stopAffected(r, index, id)))?.message;
      return { content: (french ? `**${MODE_NAMES[line.mode]} ${line.label} · Trajet non proposé**\n` +
        (endpointsClosed ? "Un arrêt choisi n’est pas desservi actuellement sur cette ligne." : "Une interruption empêche de confirmer ce trajet.")
        : `**${MODE_NAMES[line.mode]} ${line.label} · Journey not offered**\n` +
        (endpointsClosed ? "A selected stop is not served on this line currently." : "A disruption prevents confirming this journey.")) +
        (message ? `\n${message}` : ""), source: line.source };
    }
    if (arrival.viaTransfer) {
      const feeds = (await realtimePromise).filter((feed): feed is Uint8Array => feed !== null);
      const journeys = connectedJourneys(index, origin, arrival, scheduleReference, feeds, {
        ...options,
        departureAfter: notBefore,
        serviceDate,
      });
      return { ...connectionCards(line, index, origin, arrival, journeys, language,
        !journeys.length || journeys.some((journey) => !journey.first.realtime || !journey.second.realtime)), source: line.source };
    }
    const pairs = journeyPairs(index, new Set(origin.ids), new Set(arrival.ids));
    if (!pairs.length) return { content: french ? "Aucun trajet direct ne relie ces deux arrêts dans ce sens."
      : "No direct journey connects these stops in this direction.", source: line.source };
    const schedules = scheduledJourneys(index, pairs, scheduleReference, serviceDate ? 2 : 1)
      .filter((time) => !serviceDate || localDate(time.departureAt, timezone) === serviceDate);
    // A holiday or the last evening service must not look like a broken lookup.
    // Widen only if the ordinary window is empty, retaining the official calendar.
    const laterSchedules = futureDate || serviceDate || schedules.length ? [] : scheduledJourneys(index, pairs, now, 7);
    const [updates, idfmLive] = await Promise.all([futureDate ? Promise.resolve([]) : Promise.all(line.realtime.map(async (resource) => {
      try { return realtimeJourneys(await this.providerForLine(line).realtimeFeed(resource), pairs, now, index.metadata); }
      catch (error) {
        logger.debug({ resourceId: resource.id, err: error }, "Transport journey realtime unavailable");
        return null;
      }
    })), futureDate || !this.usesIdfm(line) ? Promise.resolve(null) : this.idfm.passages(line.routeId, index, pairs)]);
    const fresh = updates.filter((update) => update?.fresh);
    const cancelled = new Set(fresh.flatMap((update) => [...update!.cancelled]));
    const estimates = idfmLive?.times.length ? idfmLive.times :
      fresh.flatMap((update) => update!.results).filter((time) => !cancelled.has(time.tripId));
    const times = idfmLive?.cancelled ? [] : (estimates.length ? estimates : (schedules.length ? schedules : laterSchedules))
      .filter((time) => !serviceDate || localDate(time.departureAt, timezone) === serviceDate)
      .filter((time) => time.departureAt >= notBefore)
      .filter((time) => time.departureAt > now + 24 * 3600 || !cancelled.has(time.tripId));
    const enriched = withArrivalApproximations(index, pairs, times, cancelled);
    const needsArrivalTime = options.arrivalBefore !== undefined || options.maxDurationSeconds !== undefined;
    const missingArrivalCount = !needsArrivalTime ? 0 : enriched.filter((time) => {
      const at = time.arrivalAt ?? time.arrivalApproximation?.at;
      return at === undefined || at === null;
    }).length;
    const arrivalFiltered = options.arrivalBefore === undefined ? enriched : enriched.filter((time) => {
      const at = time.arrivalAt ?? time.arrivalApproximation?.at;
      return at !== undefined && at !== null && at <= options.arrivalBefore!;
    });
    const durationFiltered = options.maxDurationSeconds === undefined ? arrivalFiltered : arrivalFiltered.filter((time) => {
      const at = time.arrivalAt ?? time.arrivalApproximation?.at;
      return at !== undefined && at !== null && at - time.departureAt <= options.maxDurationSeconds!;
    });
    const allowed = durationFiltered.filter(time => !traffic || idfmTimeAllowed(traffic, index, time, origin.ids, arrival.ids));
    const deduped = [...new Map(allowed.map((time) => [`${time.tripId}:${time.departureAt}`, time])).values()]
      .sort((a, b) => a.departureAt - b.departureAt).slice(0, 6);
    const later = !estimates.length && !schedules.length && deduped.length
      ? (french ? "Aucun départ prévu dans les prochaines 24 h. Recherche étendue à 7 jours selon le calendrier publié."
        : "No departures scheduled in the next 24 hours. Published-calendar search extended to 7 days.") : "";
    const empty = french ? "Aucun départ trouvé dans les 7 prochains jours selon le calendrier publié pour ces arrêts. Cela ne signifie pas que la ligne n’existe pas."
      : "No departure found within the next 7 days in the published calendar for these stops. This does not mean the route does not exist.";
    const warning = !futureDate && !estimates.length && !idfmLive?.cancelled && (line.realtime.length || traffic)
      ? (french ? "Temps réel indisponible pour ce trajet." : "Live estimates unavailable for this journey.") : "";
    const dateNote = futureDate
      ? (french ? "Date future : horaires théoriques uniquement, sans temps réel." : "Future date: scheduled times only, no live data.")
      : "";
    const arrivalNote = missingArrivalCount > 0
      ? (french ? "Les trajets sans heure d’arrivée publiée ou estimable ont été exclus." :
        "Journeys without a published or estimated arrival time were excluded.")
      : "";
    const cancellation = cancelled.size ? (french ? "Courses annulées ou sans desserte exclues."
      : "Cancelled trips and skipped stops excluded.") : "";
    const disruptionNotes = traffic ? [
      !traffic.available ? (french ? "Alertes indisponibles : desserte non confirmée." : "Alerts unavailable: service not confirmed.") : "",
      durationFiltered.length !== allowed.length ? (french ? "Passages touchés par une fermeture exclus." : "Departures affected by a closure excluded.") : "",
      idfmLive?.cancelled ? (french ? "Passages annoncés supprimés par l’exploitant." : "Reported departures cancelled by the operator.") : "",
      ...activeRules.filter(r => !r.blocking && [...origin.ids, ...arrival.ids].some(id => stopAffected(r, index, id)))
        .slice(0, 2).map(r => r.message),
    ].filter(Boolean) : [];
    const attribution = line.source.attribution ? `${french ? "Source" : "Source"} : ${line.source.attribution}${
      line.source.updated && Number.isFinite(Date.parse(line.source.updated)) ? ` · ${
        french ? "mise à jour" : "updated"} ${new Intl.DateTimeFormat(french ? "fr-FR" : "en-GB", {
          timeZone: timezone, day: "2-digit", month: "2-digit", year: "numeric",
        }).format(new Date(line.source.updated))}` : ""}` : "";
    const emptyMessage = idfmLive?.cancelled || durationFiltered.length !== allowed.length
      ? (french ? "Aucun passage confirmé pour ce trajet après prise en compte des perturbations."
        : "No confirmed departure for this journey after accounting for disruptions.")
      : options.arrivalBefore !== undefined && enriched.length > 0 && arrivalFiltered.length === 0
        ? (french ? "Aucun départ ne permet d’arriver avant l’heure demandée."
          : "No departure arrives before the requested time.")
      : options.maxDurationSeconds !== undefined && arrivalFiltered.length > 0 && durationFiltered.length === 0
        ? (french ? "Aucun départ ne correspond à la durée maximale demandée."
          : "No departure fits within the requested maximum duration.")
      : serviceDate && deduped.length === 0
        ? (french ? "Aucun départ publié pour ce jour selon les critères choisis."
          : "No published departure for this day matches the selected options.")
      : empty;
    return { ...departureCards({ title: `${modeName(line.mode, line.territory)} ${line.label}`, origin: origin.label, arrival: arrival.label,
      multiPlatform: origin.ids.length > 1, stops: index.stops, times: deduped, timezone, now, french,
      realtime: deduped.some(t => t.realtime) || !!idfmLive?.cancelled,
      notes: [dateNote, arrivalNote, later, warning, cancellation, ...disruptionNotes, index.sourceWarning ?? "", attribution, ...(line.source.limitations ?? [])].filter(Boolean),
      empty: emptyMessage }), source: line.source };
  }
}
