import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";
import type { RealtimeDeparture } from "./gtfs-realtime.js";
import { normalizeTransitText, type PublicTransportQuery } from "./transport-query.js";
import { safeQuebecUrl } from "./quebec-sources.js";
import { lineMatches, modeMatches } from "./public-transport-matching.js";
import type { FeedResult, ScheduleResult, TransportSource } from "./public-transport-types.js";

function formatClock(epochSeconds: number, timezone: string, language: string): string {
  const locale = language === "fr" ? "fr-FR" : language === "es" ? "es-ES" : "en-GB";
  try {
    return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", timeZone: timezone }).format(new Date(epochSeconds * 1000));
  } catch {
    return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" }).format(new Date(epochSeconds * 1000));
  }
}

export function filterDepartures(
  departures: RealtimeDeparture[],
  query: PublicTransportQuery,
  datasetModes: string[] | undefined,
): RealtimeDeparture[] {
  return departures.filter((departure) => {
    if (query.mode && departure.mode && departure.mode !== query.mode) return false;
    if (query.mode && !departure.mode && !modeMatches(query.mode, datasetModes)) return false;
    if (query.line && !lineMatches(query.line, [departure.line, departure.routeId])) return false;
    if (query.direction && !normalizeTransitText(departure.destination).includes(normalizeTransitText(query.direction))) return false;
    return true;
  });
}

export function makeReply(results: FeedResult[], query: PublicTransportQuery, language: string, nowSeconds: number): string {
  const french = language === "fr";
  const usable = results.filter((result) => !result.stale);
  if (!usable.length) {
    const latest = results
      .filter((result) => result.updatedAt != null)
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0];
    if (latest?.updatedAt != null) {
      const age = Math.max(1, Math.round((nowSeconds - latest.updatedAt) / 60));
      return french
        ? `Le flux de ${latest.sourceName} n’a pas été actualisé depuis ${age} min. Je ne peux pas présenter ses horaires comme du temps réel fiable.`
        : `${latest.sourceName}'s feed has not updated for ${age} minutes. I can't present its times as reliable real-time data.`;
    }
    return french
      ? "Le flux de ce réseau ne fournit pas d’horodatage fiable. Je préfère ne pas annoncer un temps d’attente comme s’il était à jour."
      : "This network feed does not provide a reliable update timestamp, so I won't present its wait times as current.";
  }

  const departures = usable.flatMap((result) => result.departures.map((departure) => ({ result, departure })))
    .sort((a, b) => a.departure.departureAt - b.departure.departureAt)
    .slice(0, 8);
  if (!departures.length) {
    const stopName = usable[0]?.stopName ?? query.place;
    const routeHint = query.line ? ` de la ligne **${query.line}**` : "";
    const directionHint = query.direction ? ` en direction de **${query.direction}**` : "";
    return french
      ? `Je n’ai trouvé aucun passage${routeHint}${directionHint} à **${stopName}** dans les flux temps réel disponibles.`
      : `I found no matching real-time departures${routeHint}${directionHint} at **${stopName}** in the available feeds.`;
  }

  const lines = departures.map(({ departure, result }) => {
    const minutes = Math.max(0, Math.round((departure.departureAt - nowSeconds) / 60));
    const time = formatClock(departure.departureAt, result.timezone, language);
    const wait = minutes <= 1
      ? (french ? "à l’instant" : "now")
      : (french ? `dans ${minutes} min` : `in ${minutes} min`);
    const destination = departure.destination ? ` → ${departure.destination}` : "";
    const delay = departure.delaySeconds == null || Math.abs(departure.delaySeconds) < 60
      ? ""
      : departure.delaySeconds > 0
        ? (french ? ` · retard ${Math.round(departure.delaySeconds / 60)} min` : ` · ${Math.round(departure.delaySeconds / 60)} min late`)
        : (french ? ` · ${Math.round(Math.abs(departure.delaySeconds) / 60)} min d’avance` : ` · ${Math.round(Math.abs(departure.delaySeconds) / 60)} min early`);
    return `• **${departure.line}**${destination} — ${wait} (${time})${delay}`;
  });

  const stopNames = [...new Set(usable.map((result) => result.stopName))];
  const latestUpdated = Math.max(...usable.map((result) => result.updatedAt ?? 0));
  const updatedNote = latestUpdated
    ? (french ? `Flux actualisé à ${formatClock(latestUpdated, usable[0]?.timezone ?? "Europe/Paris", language)}.` : `Feed updated at ${formatClock(latestUpdated, usable[0]?.timezone ?? "Europe/Paris", language)}.`)
    : (french ? "Horodatage du flux indisponible." : "Feed timestamp unavailable.");
  const stopLine = stopNames.length === 1 ? stopNames[0]! : stopNames.join(" / ");
  const primarySource = departures[0]?.result.sourceName;
  const sourcesLine = primarySource ? `\nSource : ${primarySource}` : "";
  return `${french ? "Prochains passages" : "Next departures"} à **${stopLine}**\n${lines.join("\n")}\n\n${french ? "Temps réel · " : "Real time · "}${updatedNote}${sourcesLine}`;
}

export function makeScheduledReply(results: ScheduleResult[], query: PublicTransportQuery, language: string, nowSeconds: number): string {
  const french = language === "fr";
  const departures = results.flatMap((result) => result.departures.map((departure) => ({ result, departure })))
    .sort((a, b) => a.departure.departureAt - b.departure.departureAt)
    .slice(0, 8);
  const stopNames = [...new Set(results.map((result) => result.stopName))];
  const stopLine = stopNames.length ? stopNames.join(" / ") : query.place;
  if (!departures.length) {
    const routeHint = query.line ? ` de la ligne **${query.line}**` : "";
    const directionHint = query.direction ? ` en direction de **${query.direction}**` : "";
    return french
      ? `Je n’ai pas trouvé de passage programmé${routeHint}${directionHint} dans les trois prochaines heures à **${stopLine}**. Les horaires disponibles sont théoriques, pas en temps réel.`
      : `I found no scheduled departure${routeHint}${directionHint} in the next three hours at **${stopLine}**. Available timetable data is scheduled, not real time.`;
  }

  const lines = departures.map(({ departure, result }) => {
    const minutes = Math.max(0, Math.round((departure.departureAt - nowSeconds) / 60));
    const time = formatClock(departure.departureAt, result.timezone, language);
    const wait = minutes <= 1
      ? (french ? "à l’instant" : "now")
      : (french ? `dans ${minutes} min` : `in ${minutes} min`);
    const destination = departure.destination ? ` → ${departure.destination}` : "";
    return `• **${departure.line}**${destination} — ${wait} (${time})`;
  });
  const primarySource = departures[0]?.result.sourceName;
  const sourcesLine = primarySource ? `\nSource : ${primarySource}` : "";
  return `${french ? "Horaires théoriques (non temps réel)" : "Scheduled times (not real time)"} à **${stopLine}**\n${lines.join("\n")}${sourcesLine}`;
}

export function sourceButton(source: TransportSource | undefined, language: string): ActionRowBuilder<ButtonBuilder>[] {
  if (!source) return [];
  try {
    const url = new URL(source.url);
    if (url.protocol !== "https:") return [];
    if (!["transport.data.gouv.fr", "tfl.gov.uk", "data.bus-data.dft.gov.uk", "data.gov.ie",
      "www.transportforireland.ie", "data.public.lu", "download.data.public.lu"].includes(url.hostname)) {
      try { safeQuebecUrl(url.href); } catch { return []; }
    }
    return [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setLabel(language === "fr" ? "Ouvrir la source" : "Open source")
          .setStyle(ButtonStyle.Link)
          .setURL(url.href),
      ),
    ];
  } catch {
    return [];
  }
}
