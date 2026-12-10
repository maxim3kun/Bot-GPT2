import { ActionRowBuilder, ButtonBuilder } from "discord.js";
import { MODE_NAMES, arrivalOptions, modeName, originOptions } from "./transport-browser.js";
import { lineMatches, sourceButton, type CatalogDataset } from "./public-transport.js";
import { isMobilityTerritory, territoryLabel } from "./transport-provider.js";
import { normalizeTransitText, type TransitMode } from "./transport-query.js";
import { logger } from "../lib/logger.js";
import { normalizeCityName, resolveBusJourney } from "./bus-journey.js";
import { TransportDataError } from "./transport-data-error.js";
import { irelandCountyFromSearch } from "./ireland-regions.js";
import { compareRouteNumbers, transportDeadline, type TransportMenuSession } from "./transport-menu-context.js";
import { cityInput, render } from "./transport-menu-render.js";
import { showDepartures } from "./transport-menu-result.js";

export async function loadModeChoices(s: TransportMenuSession) {
  s.availableModes = typeof s.service.availableModes === "function"
    ? await s.service.availableModes(s.territory!)
    : Object.keys(MODE_NAMES) as TransitMode[];
  if (!s.availableModes.length) {
    s.stage = "error";
    await s.edit(s.text("Aucun mode de transport n’est confirmé dans le flux officiel actuellement disponible.",
      "No transport mode is confirmed in the currently available official feed."),
    [new ActionRowBuilder<ButtonBuilder>().addComponents(
      s.button("retry", s.text("Réessayer", "Retry")), s.iconButton("favorites", "⭐"),
      s.button("cancel", s.text("Annuler", "Cancel")))]);
    return false;
  }
  return true;
}

export async function run(s: TransportMenuSession, work: () => Promise<void>) {
  if (!s.live) return;
  s.busy = true;
  const current = ++s.sequence;
  try {
    if (s.authorize) {
      let permitted = false;
      try { permitted = await s.authorize(); } catch { /* Authorization failures are closed, not provider failures. */ }
      if (!permitted) { s.collector.stop("denied"); return; }
    }
    if (!s.live || current !== s.sequence) return;
    const deadline = s.territory === "ie" || s.territory === "lu" || s.territory === "ch" || s.territory === "no" ||
      s.territory === "is" || s.territory === "sg" || s.territory === "lv" || s.territory === "cz" ||
      s.territory === "pt" || s.territory === "au" || s.territory === "ua" || isMobilityTerritory(s.territory)
      ? Math.max(s.lookupTimeoutMs, 90_000) : s.lookupTimeoutMs;
    await transportDeadline(work(), deadline);
  } catch (error) {
    if (!s.live || current !== s.sequence) return;
    const failedStage = s.stage;
    s.stage = "error";
    logger.warn({ err: error, mode: s.selectedMode, cityId: s.city?.id, stage: failedStage, territory: s.territory, regionCode: s.region?.code },
      "Transport menu lookup failed");
    if (error instanceof Error && error.message === "Transport lookup timed out") {
      s.collector.stop("timeout");
      return;
    }
    await s.edit(error instanceof TransportDataError ? `${s.network?.title ?? s.city?.label ?? ""}\n${error.message}` :
      s.text("La recherche n’a pas abouti à temps ou une source est indisponible. Tu peux réessayer; aucune ligne ne sera inventée.",
       "The lookup timed out or a source is unavailable. You can retry; routes will not be invented."),
    [new ActionRowBuilder<ButtonBuilder>().addComponents(s.button("retry", s.text("Réessayer", "Retry")),
        s.button(s.region?.territory === "ie" || s.territory === "fr" ? "zones" : "city",
          s.region?.territory === "ie" || s.territory === "fr"
            ? s.text("Changer de zone", "Change area") : s.text("Changer de commune", "Change city")),
        s.iconButton("favorites", "⭐"),
       s.button("cancel", s.text("Annuler", "Cancel")))]);
  } finally { if (current === s.sequence) s.busy = false; }
}

export async function loadCities(s: TransportMenuSession) {
  if (!s.live) return;
  if (s.territory === "ie" && s.selectedMode && (!s.place || irelandCountyFromSearch(s.place))) {
    const warmup = s.service.prewarmRegionIndex?.("ie", s.selectedMode);
    if (warmup) void warmup.catch(error =>
      logger.warn({ err: error, mode: s.selectedMode }, "Ireland route index prewarm failed"));
  }
  s.line = undefined; s.index = undefined; s.origin = undefined; s.arrival = undefined; s.city = undefined; s.network = undefined; s.region = undefined;
  s.province = "";
  if (!s.place) { await cityInput(s); return; }
  if (typeof s.service.region === "function" && (s.stage === "regions" || s.territory === "fr" || s.territory === "ie")) {
    const scope = await s.service.region(s.place, s.territory);
    if (!s.live) return;
    if (scope) {
      s.region = scope;
      s.province = scope.parentName ?? "";
      if (!s.selectedMode) { s.stage = "mode"; await render(s); return; }
      await loadNetworks(s); return;
    }
  }
  await s.edit(s.territory && isMobilityTerritory(s.territory)
    ? s.text("Recherche de lieux, adresses et arrêts…", "Looking up places, addresses and stops…")
    : s.selectedMode === "rail" && s.territory === "fr" ? s.text("Recherche des gares…", "Looking up stations…")
    : s.text("Recherche des communes…", "Looking up cities…"));
  s.cities = await s.service.cities(s.place, s.territory, s.selectedMode);
  if (!s.direction && !/(?:\s+|\s*\()(\d{2,5}|2[ab])\)?$/i.test(s.place) &&
    !s.cities.some((candidate) => normalizeCityName(candidate.name) === normalizeCityName(s.place))) {
    const journey = await resolveBusJourney(s.place, async (name) => {
      const candidates = name === s.place ? s.cities : await s.service.cities(name, s.territory, s.selectedMode);
      return candidates.find((candidate) => normalizeCityName(candidate.name) === normalizeCityName(name))?.name ?? null;
    });
    if (journey.direction) {
      s.place = journey.place;
      s.direction = journey.direction;
      s.cities = await s.service.cities(s.place, s.territory, s.selectedMode);
    }
  }
  if (!s.live) return;
  if (s.resumeFavorite) {
    const favorite = s.resumeFavorite;
    s.city = s.cities.find(candidate => candidate.id === favorite.cityId);
    if (!s.city) {
      s.stage = "error";
      await s.edit(s.text("Le lieu exact de ce favori n’est plus disponible. Relance une recherche pour choisir un autre lieu.",
        "The exact location for this favorite is no longer available. Start a new search to choose another place."));
      return;
    }
    await afterCity(s);
    return;
  }
  if (!s.cities.length) {
    await cityInput(s);
    await s.prompt.edit({ content: s.selectedMode === "rail" && s.territory === "fr"
      ? s.text(`Aucune gare trouvée dans le référentiel voyageurs pour « ${s.place} ». Cela ne confirme pas une absence de trains. Essaie une ville ou une gare voisine.`,
        `No passenger-reference station found for “${s.place}”. This does not establish that there are no trains. Try a nearby city or station.`)
      : s.territory && isMobilityTerritory(s.territory)
        ? s.text(`Aucune ville, adresse ou arrêt trouvé pour « ${s.place} » dans ${territoryLabel(s.territory, "fr")}. Vérifie l’orthographe.`,
          `No town, address or stop found for “${s.place}” in ${territoryLabel(s.territory, "en")}. Check the spelling.`)
        : s.text(`Je ne trouve pas de commune pour « ${s.place} ». Indique une ville, un département ou un code postal.`,
          `No city found for “${s.place}”. Enter a city, department or postal code.`) });
    return;
  }
  s.filter = ""; s.page = 0;
  const queryName = normalizeCityName(s.place);
  const solePrefixSuggestion = s.cities.length === 1 && queryName.length >= 3 &&
    normalizeCityName(s.cities[0]!.name).startsWith(queryName) &&
    normalizeCityName(s.cities[0]!.name) !== queryName;
  if (s.cities.length === 1 && !solePrefixSuggestion) { s.city = s.cities[0]; await afterCity(s); }
  else { s.stage = "cities"; await render(s); }
}

export async function afterCity(s: TransportMenuSession) {
  if (s.territory === "qc" || s.territory === "en" || s.territory === "ie" || s.territory === "lu" ||
    s.territory === "ch" || s.territory === "no" || s.territory === "is" || s.territory === "sg" ||
    s.territory === "lv" || s.territory === "cz" || s.territory === "pt" || s.territory === "au" || s.territory === "ua" ||
    isMobilityTerritory(s.territory)) await loadNetworks(s);
  else await loadLines(s);
}

export async function loadNetworks(s: TransportMenuSession) {
  if (!s.live || (!s.city && !s.region) || !s.selectedMode) return;
  s.network = undefined; s.line = undefined; s.index = undefined; s.origin = undefined; s.arrival = undefined;
  await s.edit(s.region ? `${s.region.name} · ${s.text("Recherche des réseaux…", "Looking up networks…")}`
    : s.territory && isMobilityTerritory(s.territory)
      ? s.text(`Recherche des flux ouverts en ${territoryLabel(s.territory, "fr")}…`,
        `Looking up open feeds in ${territoryLabel(s.territory, "en")}…`)
    : s.territory === "en" ? s.text("Recherche des réseaux anglais…", "Looking up English networks…")
      : s.territory === "ie" || s.territory === "lu" || s.territory === "ch" || s.territory === "no" ||
        s.territory === "is" || s.territory === "sg" || s.territory === "lv" || s.territory === "cz" ||
        s.territory === "pt" || s.territory === "au" || s.territory === "ua"
      ? s.text(`Recherche des réseaux officiels en ${territoryLabel(s.territory, "fr")}…`,
        `Looking up official networks in ${territoryLabel(s.territory, "en")}…`)
      : s.text("Recherche des réseaux québécois…", "Looking up Québec networks…"));
  s.networks = s.region ? await s.service.regionNetworks(s.region, s.selectedMode) : await s.service.networks(s.city!, s.selectedMode);
  if (!s.live) return;
  if (!s.networks.length && s.region?.territory === "ie") {
    s.stage = "error";
    await s.edit(`**${s.region.name}**\n${s.text(
      `Aucune source irlandaise ne publie le mode ${modeName(s.selectedMode, s.territory)} pour cette zone.`,
      `No Irish source publishes ${modeName(s.selectedMode, s.territory)} for this area.`,
    )}`,
    [new ActionRowBuilder<ButtonBuilder>().addComponents(
      s.button("back", s.text("Changer de mode", "Change mode")),
      s.button("zones", s.text("Changer de zone", "Change area")),
      s.button("cancel", s.text("Annuler", "Cancel")),
    )]);
    return;
  }
  if (s.resumeFavorite?.networkId) {
    const favorite = s.resumeFavorite;
    const exactNetwork = s.networks.find(candidate => candidate.id === favorite.networkId);
    if (!exactNetwork) {
      s.stage = "error";
      await s.edit(s.text("Le réseau exact de ce favori n’est plus disponible. Relance une recherche pour choisir un autre réseau.",
        "The exact network for this favorite is no longer available. Start a new search to choose another network."));
      return;
    }
    await selectNetwork(s, exactNetwork);
    return;
  }
  if ((isMobilityTerritory(s.territory) ||
    ["en", "ie", "lu", "ch", "no", "is", "sg", "lv", "cz", "pt", "au", "ua"].includes(s.territory ?? "")) &&
    s.networks.length === 1) { await selectNetwork(s, s.networks[0]!); return; }
  s.filter = ""; s.page = 0; s.stage = "networks";
  await render(s);
}

export async function selectNetwork(s: TransportMenuSession, value: CatalogDataset) {
  s.network = value;
  if (value.resources.length) { await loadLines(s); return; }
  s.stage = "error";
  await s.edit(`**${value.title}**\n${(value.limitations ?? []).join("\n")}`,
    [new ActionRowBuilder<ButtonBuilder>().addComponents(
      s.button("networks", s.text("Autre réseau", "Other network")),
      ...sourceButton({ name: value.title, url: value.page_url }, s.language).flatMap(row => row.components),
      s.button("cancel", s.text("Fermer", "Close")))]);
}

export async function loadLines(s: TransportMenuSession) {
  if (!s.live || (!s.city && !s.region) || !s.selectedMode) return;
  s.line = undefined; s.index = undefined; s.origin = undefined; s.arrival = undefined;
  s.serviceNote = "";
  const location = s.region?.name ?? s.city!.label;
  const loading = s.selectedMode === "metro"
    ? s.text("Recherche des stations de métro…", "Looking up metro stations…")
    : s.text("Chargement des lignes…", "Loading routes…");
  await s.edit(`**${location}**${s.selectedMode === "metro" && s.lineFilter ? ` · **${modeName(s.selectedMode, s.territory)} ${s.lineFilter}**` : ""}\n${loading}`);
  const result = s.region && s.network ? await s.service.regionLines(s.network, s.selectedMode, s.lineFilter, s.region)
    : await s.service.lines(s.city!, s.selectedMode, s.lineFilter, s.network?.id);
  if (!s.live) return;
  s.lines = [...result.lines].sort(compareRouteNumbers);
  logger.info({ cityId: s.city?.id, regionCode: s.region?.code, mode: s.selectedMode, routes: s.lines.length, unavailable: result.unavailable },
    "Transport routes loaded");
  const listingNotices = new Set<string>();
  if (result.refreshing) listingNotices.add(s.text("Lignes en cache; actualisation en cours.",
    "Cached lines; refresh in progress."));
  for (const issue of result.issues ?? []) listingNotices.add(issue);
  if (result.centerFallback) listingNotices.add(s.text("Repère du centre-ville indisponible : recherche autour du point géographique de la commune; liste potentiellement incomplète.",
    "Town-centre reference unavailable: searching around the municipality's geographic point; results may be incomplete."));
  if (result.targeted) listingNotices.add(s.text("Recherche ciblée sur la ligne demandée; les autres réseaux ne sont pas tous parcourus.",
    "Targeted search for the requested line; not all other networks were searched."));
  else if (result.networkScoped) listingNotices.add(s.territory === "qc"
    ? s.text("Seul le réseau sélectionné a été parcouru.", "Only the selected network was searched.")
    : s.text(`Source : ${s.lines[0]?.source.name ?? "réseau officiel"}. Liste limitée à ce réseau.`,
      `Source: ${s.lines[0]?.source.name ?? "official network"}. Results are limited to this network.`));
  s.listingNote = [...listingNotices].map(note => `\n${note}`).join("").slice(0, 700);
  if (!s.lines.length) {
    s.stage = "error";
    const irishSourceUnavailable = s.territory === "ie" && result.unavailable > 0;
    const unavailableMessage = s.text("Les sources de ce réseau n’ont pas pu être chargées. Cela ne signifie pas qu’aucune ligne n’existe.",
      "The network sources could not be loaded. This does not mean no routes exist.");
    const details = irishSourceUnavailable ? unavailableMessage
      : result.issues?.length ? result.issues.join("\n") : result.unavailable
        ? unavailableMessage
        : s.network?.id.startsWith("mobilitydatabase:") ? s.text(
          "Aucune ligne correspondante n’a été confirmée dans ce flux GTFS. Cela ne confirme pas l’absence de service.",
          "No matching route was confirmed in this GTFS feed. This does not confirm that no service exists.")
        : s.region ? s.text("Aucune ligne correspondante n’a été trouvée dans cette source. Essaie une autre source ou retire le filtre de ligne.",
          "No matching route was found in this source. Try another source or clear the route filter.")
          : s.text("Aucune ligne de ce mode n’a été repérée dans les données ouvertes près du centre de cette commune.",
            "No routes of this mode were found in open data near this city centre.");
    const networkTitle = irishSourceUnavailable ? "" : s.network ? `\n${s.network.title}` : "";
    await s.edit(`${s.region?.name ?? s.city!.label}${networkTitle}\n${details}`,
     [new ActionRowBuilder<ButtonBuilder>().addComponents(s.button("back", s.text("Changer de mode", "Change mode")),
         s.button(s.region?.territory === "ie" || s.territory === "fr" ? "zones" : "city",
           s.region?.territory === "ie" || s.territory === "fr"
             ? s.text("Changer de zone", "Change area") : s.text("Changer de commune", "Change city")),
        s.button("retry", s.text("Réessayer", "Retry")),
        s.button("cancel", s.text("Annuler", "Cancel")))]);
    return;
  }
  if (s.resumeFavorite) {
    const favorite = s.resumeFavorite;
    s.line = s.lines.find(candidate => candidate.routeId === favorite.routeId &&
      candidate.resource.id === favorite.resourceId);
    if (!s.line) {
      s.stage = "error";
      await s.edit(s.text("La ligne exacte de ce favori n’est plus publiée dans cette source. Relance une recherche pour choisir une ligne.",
        "The exact route for this favorite is no longer published in this source. Start a new search to choose a route."));
      return;
    }
    await loadOrigins(s);
    return;
  }
  const matching = s.lineFilter ? s.lines.filter((option) => lineMatches(s.lineFilter, [option.label, option.description, option.routeId])) : [];
  if (matching.length === 1) { s.line = matching[0]; await loadOrigins(s); return; }
  s.stage = "lines"; s.filter = s.lineFilter; s.page = 0;
  await render(s);
}

export async function loadOrigins(s: TransportMenuSession) {
  if (!s.live || !s.line) return;
  await s.edit(s.text(`${modeName(s.line.mode, s.line.territory)} ${s.line.label} · Chargement des arrêts…`,
    `${modeName(s.line.mode, s.line.territory)} ${s.line.label} · Loading stops…`));
  s.index = await s.service.index(s.line);
  if (!s.live) return;
  s.origins = originOptions(s.index, s.line);
  if (typeof s.service.availableStops === "function") {
    const available = await s.service.availableStops(s.line, s.index, s.origins, s.language);
    if (!s.live) return;
    s.origins = available.options; s.serviceNote = available.note;
  }
  if (s.resumeFavorite) {
    const favorite = s.resumeFavorite;
    s.origin = s.origins.find(group => favorite.originIds.some(id => group.ids.includes(id)));
    if (!s.origin) {
      s.stage = "error";
      await s.edit(s.text("L’arrêt de départ exact de ce favori n’est plus desservi ou disponible.",
        "The exact departure stop for this favorite is no longer served or available."));
      return;
    }
    await loadArrivals(s);
    return;
  }
  if (s.origins.length === 1) {
    s.origin = s.origins[0]!;
    await loadArrivals(s);
    return;
  }
  s.stage = "origins"; s.origin = undefined; s.arrival = undefined; s.filter = ""; s.page = 0;
  await render(s);
}

export async function loadArrivals(s: TransportMenuSession) {
  if (!s.live || !s.index || !s.origin) return;
  s.arrivals = arrivalOptions(s.index, s.origin);
  if (s.line && typeof s.service.availableStops === "function") {
    const available = await s.service.availableStops(s.line, s.index, s.arrivals, s.language);
    if (!s.live) return;
    s.arrivals = available.options; s.serviceNote = available.note;
  }
  if (s.direction) {
    const wanted = normalizeTransitText(s.direction);
    s.arrivals.sort((a, b) => Number(normalizeTransitText(b.label).includes(wanted)) -
      Number(normalizeTransitText(a.label).includes(wanted)));
  }
  if (s.resumeFavorite) {
    const favorite = s.resumeFavorite;
    s.arrival = s.arrivals.find(group => favorite.arrivalIds.some(id => group.ids.includes(id)) &&
      Boolean(group.viaTransfer) === Boolean(favorite.arrivalViaTransfer));
    if (!s.arrival) {
      s.stage = "error";
      await s.edit(s.text("L’arrêt d’arrivée exact de ce favori n’est plus desservi ou disponible.",
        "The exact arrival stop for this favorite is no longer served or available."));
      return;
    }
    await showDepartures(s);
    return;
  }
  s.stage = "arrivals"; s.arrival = undefined; s.filter = ""; s.page = 0;
  await render(s);
}
