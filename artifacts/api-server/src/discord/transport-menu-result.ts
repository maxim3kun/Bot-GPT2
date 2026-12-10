import { createHash } from "node:crypto";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder } from "discord.js";
import { connectionPaths } from "./gtfs-connections.js";
import { journeyPairs, type JourneyIndex } from "./gtfs-journey.js";
import type { TransportFavorite } from "./transport-preferences.js";
import { bestEffortPreference, displayLocalDate, displayLocalTime,
  type TransportMenuSession } from "./transport-menu-context.js";

export async function showDepartures(s: TransportMenuSession, reload = true) {
  if (!s.live || !s.line || !s.index || !s.origin || !s.arrival) return;
  if (reload || !s.lastResult) {
    await s.edit(s.text("Recherche des prochains départs…", "Looking up upcoming departures…"));
    s.lastResult = await s.service.departures(s.line, s.index, s.origin, s.arrival, s.language, s.timeOptions);
    s.expanded = false;
  }
  const result = s.lastResult;
  if (!s.live) return;
  s.stage = "result";
  const favorite = favoriteForCurrentJourney(s);
  const saved = favorite ? (await bestEffortPreference(s.preferencesStore.get(s.message.author.id), null))
    ?.favorites.some(item => item.key === favorite.key) ?? false : false;
  const favoriteButton = favorite ? new ButtonBuilder().setCustomId(`${s.id}:favorite`).setEmoji("⭐")
    .setLabel(s.text("Favori", "Favorite")).setStyle(saved ? ButtonStyle.Success : ButtonStyle.Secondary) : undefined;
  const primary = new ActionRowBuilder<ButtonBuilder>().addComponents(
    s.button("return", s.text("Retour", "Return journey")),
    s.button("options", s.text("Options", "Options"), ButtonStyle.Primary),
    s.button("refresh", s.text("Actualiser", "Refresh")),
    ...(favoriteButton ? [favoriteButton] : []));
  const secondary = new ActionRowBuilder<ButtonBuilder>().addComponents(
    ...(result.hasMore ? [s.button("more", s.expanded ? s.text("Réduire les départs", "Show fewer departures")
      : s.text("Plus de départs", "More departures"))] : []),
    s.button("cancel", s.text("Fermer", "Close")));
  const components: Array<ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<StringSelectMenuBuilder>> = [primary, secondary];
  const embed = s.expanded ? result.expandedEmbed ?? result.embed : result.embed;
  const content = s.expanded ? result.expandedContent ?? result.content : result.content;
  let cardEmbed = embed && s.arrival?.viaTransfer && s.city?.label
    ? { ...embed, description: `${s.city.label}\n\n${embed.description ?? ""}`.slice(0, 4096) }
    : embed;
  let cardContent = s.city?.label ? `${s.city.label}\n${content}` : content;
  if (s.showPreviousStops) {
    const names = selectedIntermediateStops(s);
    const title = s.text("Arrêts intermédiaires", "Intermediate stops");
    const stopText = names === undefined ? s.text("Le détail des arrêts n’est pas disponible pour ce trajet.",
      "Stop details are unavailable for this journey.")
      : names.length ? names.slice(0, 12).map((name, i) => `${i + 1}. ${name.slice(0, 72)}`).join("\n") +
        (names.length > 12 ? `\n… ${names.length - 12} ${s.text("autres arrêts", "more stops")}` : "")
      : s.text("Aucun arrêt intermédiaire publié sur ce trajet.", "No intermediate stops are published for this journey.");
    if (cardEmbed) {
      cardEmbed = { ...cardEmbed, fields: [...(cardEmbed.fields ?? []).slice(0, 24), { name: title, value: stopText.slice(0, 1024), inline: false }] };
    } else cardContent += `\n\n**${title}**\n${stopText}`;
  }
  if (s.timeOptions.serviceDate || s.timeOptions.departureAfter || s.timeOptions.arrivalBefore ||
    s.timeOptions.maxDurationSeconds !== undefined || s.timeOptions.connectionAfter ||
    s.timeOptions.minimumWaitSeconds !== undefined) {
    const timezone = s.index?.metadata?.timezone || "Europe/Paris";
    const summary = [
      ...(s.timeOptions.serviceDate ? [s.text(`Jour : ${displayLocalDate(s.timeOptions.serviceDate, timezone, s.language)}`,
        `Day: ${displayLocalDate(s.timeOptions.serviceDate, timezone, s.language)}`)] : []),
      ...(s.timeOptions.departureAfter ? [s.text(`Départ après ${displayLocalTime(s.timeOptions.departureAfter, timezone)}`,
        `Depart after ${displayLocalTime(s.timeOptions.departureAfter, timezone)}`)] : []),
      ...(s.timeOptions.arrivalBefore ? [s.text(`Arrivée avant ${displayLocalTime(s.timeOptions.arrivalBefore, timezone)}`,
        `Arrive before ${displayLocalTime(s.timeOptions.arrivalBefore, timezone)}`)] : []),
      ...(s.timeOptions.maxDurationSeconds !== undefined ? [s.text(`Durée max : ${Math.round(s.timeOptions.maxDurationSeconds / 60)} min`,
        `Max duration: ${Math.round(s.timeOptions.maxDurationSeconds / 60)} min`)] : []),
      ...(s.arrival?.viaTransfer ? [
        s.timeOptions.connectionAfter
          ? s.text(`Correspondance après ${displayLocalTime(s.timeOptions.connectionAfter, timezone)}`,
            `Connection after ${displayLocalTime(s.timeOptions.connectionAfter, timezone)}`)
          : "",
        s.timeOptions.minimumWaitSeconds !== undefined
          ? s.text(`Attente minimale : ${Math.round(s.timeOptions.minimumWaitSeconds / 60)} min`,
            `Minimum wait: ${Math.round(s.timeOptions.minimumWaitSeconds / 60)} min`)
          : "",
      ] : []),
    ].filter(Boolean).join(" · ");
    if (cardEmbed) cardEmbed = { ...cardEmbed, fields: [
      ...(cardEmbed.fields ?? []).slice(0, 23),
      { name: s.text("Options du trajet", "Journey options"), value: summary, inline: false },
    ] };
    else cardContent += `\n\n**${s.text("Options du trajet", "Journey options")}**\n${summary}`;
  }
  if (s.favoriteNotice) cardContent = `${s.favoriteNotice}\n${cardContent}`;
  const voiceInstruction = s.arrival?.viaTransfer
    ? s.text("Tu peux dire l’heure de départ souhaitée. Pour la correspondance, dis aussi l’heure du second train ou l’attente minimale.",
      "Say the desired departure time. For a transfer, you can also say the second-train time or minimum wait.")
    : s.text("Tu peux dire l’heure de départ souhaitée, par exemple : partir à 8 h 30.",
      "Say the desired departure time, for example: leave at 8:30.");
  await s.edit(cardContent, components, cardEmbed, s.voiceOptions ? voiceInstruction : undefined);
}

export function favoriteForCurrentJourney(s: TransportMenuSession): TransportFavorite | null {
  if (!s.territory || !s.selectedMode || !s.line || !s.origin || !s.arrival || (!s.city && !s.region)) return null;
  const identity = [s.territory, s.selectedMode, s.city?.id ?? "", s.region?.code ?? "", s.network?.id ?? "",
    s.line.resource.id, s.line.routeId, [...s.origin.ids].sort(), [...s.arrival.ids].sort(), Boolean(s.arrival.viaTransfer)];
  const key = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  return {
    key, territory: s.territory, mode: s.selectedMode, place: s.region?.name ?? s.city?.name ?? s.place,
    ...(s.city ? { cityId: s.city.id } : {}), ...(s.region ? { region: s.region.name } : {}),
    ...(s.network ? { networkId: s.network.id } : {}), routeId: s.line.routeId, resourceId: s.line.resource.id,
    lineLabel: s.line.label, originIds: [...s.origin.ids], originLabel: s.origin.label,
    arrivalIds: [...s.arrival.ids], arrivalLabel: s.arrival.label,
    ...(s.arrival.viaTransfer ? { arrivalViaTransfer: true } : {}),
  };
}

export function selectedIntermediateStops(s: TransportMenuSession): string[] | undefined {
  if (!s.index || !s.line || !s.origin || !s.arrival) return undefined;
  const names = (feed: JourneyIndex, visits: Array<{ stopId: string }>) => visits.map(({ stopId }) => {
    const stop = feed.stops.get(stopId);
    return stop?.stationName || stop?.name || stopId;
  }).filter((name, i, all) => i === 0 || name !== all[i - 1]);
  const direct = journeyPairs(s.index, new Set(s.origin.ids), new Set(s.arrival.ids))
    .filter(pair => s.index!.metadata.trips.get(pair.tripId)?.routeId === s.line!.routeId);
  const pair = direct[0];
  if (pair) {
    const visits = s.index.visits.get(pair.tripId) ?? [];
    const from = visits.findIndex(visit => visit.sequence === pair.origin.sequence && s.origin!.ids.includes(visit.stopId));
    const to = visits.findIndex(visit => visit.sequence === pair.destination.sequence && s.arrival!.ids.includes(visit.stopId));
    if (from >= 0 && to > from) return names(s.index, visits.slice(from + 1, to));
  }
  if (!s.arrival.viaTransfer || !s.index.connections) return undefined;
  try {
    const path = connectionPaths(s.index, new Set(s.origin.ids))
      .find(candidate => s.arrival!.ids.includes(candidate.second.destination.stopId));
    if (!path) return undefined;
    const firstVisits = s.index.visits.get(path.first.tripId) ?? [];
    const firstFrom = firstVisits.findIndex(visit => visit.sequence === path.first.origin.sequence &&
      s.origin!.ids.includes(visit.stopId));
    if (firstFrom < 0) return undefined;
    const firstTo = firstVisits.findIndex(visit => visit.sequence === path.first.destination.sequence);
    const secondVisits = s.index.connections.network.visits.get(path.second.tripId) ?? [];
    const secondFrom = secondVisits.findIndex(visit => visit.sequence === path.second.origin.sequence);
    const secondTo = secondVisits.findIndex(visit => visit.sequence === path.second.destination.sequence);
    if (firstTo <= firstFrom || secondFrom < 0 || secondTo <= secondFrom) return undefined;
    return [
      ...names(s.index, firstVisits.slice(firstFrom + 1, firstTo)),
      ...names(s.index.connections.network, [path.first.destination, path.second.origin]),
      ...names(s.index.connections.network, secondVisits.slice(secondFrom + 1, secondTo)),
    ].filter((name, i, all) => i === 0 || name !== all[i - 1]);
  } catch { return undefined; }
}

export async function showReturn(s: TransportMenuSession) {
  if (!s.live || !s.line || !s.index || !s.origin || !s.arrival) return;
  await s.edit(s.text("Vérification du trajet retour et de ses quais…", "Checking the return journey and its platforms…"));
  const reverse = await s.service.reverse(s.line, s.index, s.origin, s.arrival, s.language);
  if (!s.live) return;
  if (!reverse) {
    s.stage = "error"; s.lastResult = undefined;
    await s.edit(`**${s.arrival.label} → ${s.origin.label}**\n` +
      s.text("Aucun trajet retour n’a pu être confirmé entre ces arrêts dans les sources disponibles. Le trajet aller n’est pas réutilisé.",
        "No return journey could be confirmed between these stops in the available sources. Outbound departures are not reused."),
    [new ActionRowBuilder<ButtonBuilder>().addComponents(
      s.button("refreshReturn", s.text("Réessayer le retour", "Retry return")),
      s.button("modify", s.text("Arrêts", "Stops")),
      s.button("refresh", s.text("Voir l’aller", "Show outbound")),
      s.button("cancel", s.text("Fermer", "Close")))]);
    return;
  }
  s.line = reverse.line; s.index = reverse.index; s.origin = reverse.origin; s.arrival = reverse.arrival;
  s.selectedMode = s.line.mode;
  if (!s.lines.some(option => option.routeId === s.line!.routeId && option.resource.id === s.line!.resource.id))
    s.lines = [s.line, ...s.lines.filter(option => option.mode === s.line!.mode)];
  s.direction = ""; s.serviceNote = ""; s.lastResult = undefined;
  await showDepartures(s);
}
