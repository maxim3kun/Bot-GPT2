import { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder } from "discord.js";
import { MODE_NAMES, modeName } from "./transport-browser.js";
import { administrativeRegionCountryCode, isMobilityTerritory, supportsAdministrativeRegionBrowsing,
  territoryFlag, territoryLabel, type TransportTerritory } from "./transport-provider.js";
import { normalizeTransitText, type TransitMode } from "./transport-query.js";
import { IRELAND_PROVINCES, irelandCounties } from "./ireland-regions.js";
import { looksLikeNewSpokenTransportRequest, matchSpokenTransportChoice, parseSpokenTransportResultAction,
  parseSpokenTransportTimeRequest } from "./transport-voice.js";
import { bestEffortPreference, localTimeAfter, transportDeadline, voiceSessions,
  type Choice, type Stage, type TransportMenuSession } from "./transport-menu-context.js";
import { run } from "./transport-menu-loaders.js";
import { favoriteForCurrentJourney, showDepartures, showReturn } from "./transport-menu-result.js";
import { applyChoice, goBack } from "./transport-menu-interactions.js";
import { loadOrigins } from "./transport-menu-loaders.js";

export async function cityInput(s: TransportMenuSession) {
  s.stage = "city";
  const cityButtons = [
    s.iconButton("back", "⬅️"),
    s.button("city", s.text("Saisir un lieu", "Enter a place"), ButtonStyle.Primary),
    s.button("zones", s.text("Par zones", "Browse areas")),
    s.iconButton("favorites", "⭐"),
  ];
  await s.edit(`**Transport · ${s.territory ? territoryLabel(s.territory, s.language === "fr" ? "fr" : "en") : ""}**\n` +
    (s.territory && isMobilityTerritory(s.territory)
    ? s.text("Saisis une ville, une adresse ou un arrêt. Le bot propose les lieux correspondants et ne garde que les modes avec des lignes vérifiées.",
      "Enter a town, address or stop. The bot suggests matching places and offers only modes with verified routes.")
    : s.territory === "en"
    ? s.selectedMode === "rail" ? s.text("Trains anglais : accès National Rail en attente de validation. Les bus et le métro londonien restent disponibles.",
        "English trains: National Rail access awaits approval. Buses and the London Underground remain available.")
      : s.text("Indique une ville anglaise (ex. London / Londres, Cambridge). Bus BODS hors Londres ; métro et bus TfL à Londres. Les homonymes seront proposés.",
        "Enter an English town (e.g. London, Cambridge). BODS buses outside London; TfL Underground and buses in London. Matching places will be offered.")
    : s.territory === "ie" || s.territory === "lu" || s.territory === "ch" || s.territory === "no" ||
      s.territory === "is" || s.territory === "sg" || s.territory === "lv" || s.territory === "cz" ||
      s.territory === "pt" || s.territory === "au" || s.territory === "ua"
    ? s.territory === "no"
      ? s.text("Indique une ville norvégienne. Horaires NeTEx Entur; géocodage © OpenStreetMap contributors (openstreetmap.org/copyright).",
        "Enter a Norwegian town. Entur NeTEx timetables; geocoding © OpenStreetMap contributors (openstreetmap.org/copyright).")
      : s.territory === "is"
      ? s.text("Indique une localité islandaise. Bus et horaires GTFS Strætó uniquement; géocodage © OpenStreetMap contributors.",
        "Enter an Icelandic place. Strætó GTFS buses and timetables only; geocoding © OpenStreetMap contributors.")
      : s.territory === "sg"
      ? s.text("Indique une localité de Singapour. Bus LTA et horaires GTFS des trains; estimations temps réel selon disponibilité.",
        "Enter a Singapore locality. LTA buses and train GTFS timetables; real-time estimates where available.")
      : s.territory === "lv"
      ? s.text("Indique une ville lettone. Autobus ATD et trains Vivi; horaires théoriques.",
        "Enter a Latvian town. ATD buses and Vivi trains; scheduled times.")
      : s.territory === "cz"
      ? s.text("Indique une ville de Prague ou de sa région. Le réseau PID ne couvre pas tous les opérateurs tchèques.",
        "Enter a town in Prague or its region. PID does not cover every Czech operator.")
      : s.territory === "pt"
      ? s.text("Indique une station desservie par le métro de Lisbonne; les autres réseaux portugais ne sont pas inclus.",
        "Enter a place served by Lisbon Metro; other Portuguese networks are not included.")
      : s.territory === "au"
      ? s.text("Indique Brisbane/SEQ, Bowen, Bundaberg ou Cairns. Seules ces zones du Queensland sont couvertes.",
        "Enter Brisbane/SEQ, Bowen, Bundaberg or Cairns. Only these Queensland areas are covered.")
      : s.territory === "ua"
      ? s.text("Indique une localité de la région de Lviv. Autobus et tram; horaires théoriques.",
        "Enter a place in the Lviv area. Buses and trams; scheduled times.")
      : s.text(`Indique une ville de ${territoryLabel(s.territory, "fr")}. Horaires du GTFS national; géocodage © OpenStreetMap contributors (openstreetmap.org/copyright).`,
        `Enter a town in ${territoryLabel(s.territory, "en")}. National GTFS timetables; geocoding © OpenStreetMap contributors (openstreetmap.org/copyright).`)
    : s.territory === "qc"
    ? s.text("Indique une localité québécoise. Les homonymes seront proposés avec leur région.", "Enter a Québec locality. Matching places include their region.")
    : s.text("Saisis une région, une ville ou une gare.",
        "Enter a region, city or station.")),
    [new ActionRowBuilder<ButtonBuilder>().addComponents(...cityButtons)]);
}

export async function showZonesUnavailable(s: TransportMenuSession) {
  s.stage = "city";
  const building = !!s.territory && supportsAdministrativeRegionBrowsing(s.territory) && s.selectedMode &&
    s.service.regionIndexStatus?.(s.territory, s.selectedMode) === "building";
  const zonesMessage = building
    ? s.text("La liste des zones vérifiées se prépare en arrière-plan. Saisis une commune ou réessaie dans un instant.",
      "The verified area list is being prepared in the background. Enter a town or try again shortly.")
    : s.text("Aucune liste de zones avec lignes vérifiées n’est disponible pour ce pays. Choisis « Saisir une commune » pour continuer.",
      "No area list with verified routes is available for this country. Choose “Enter a town” to continue.");
  await s.edit(zonesMessage, [new ActionRowBuilder<ButtonBuilder>().addComponents(
    s.iconButton("back", "⬅️"),
    s.button("city", s.text("Saisir un lieu", "Enter a place"), ButtonStyle.Primary),
    ...(s.territory && supportsAdministrativeRegionBrowsing(s.territory)
      ? [s.button("zones", s.text("Réessayer", "Try again"))] : []),
    s.iconButton("favorites", "⭐"),
  )]);
}

export function choices(s: TransportMenuSession): Choice[] {
  if (s.stage === "territory") {
    const territories: TransportTerritory[] = [
      ...(s.service.territories ?? ["fr"] as const),
    ];
    if (s.preferredTerritory && territories.includes(s.preferredTerritory)) {
      territories.splice(territories.indexOf(s.preferredTerritory), 1);
      territories.unshift(s.preferredTerritory);
    }
    const displayTerritory = (value: TransportTerritory) => {
      const name = territoryLabel(value, s.language === "fr" ? "fr" : "en").replace(/ · Mobility Database$/, "");
      return `${territoryFlag(value)} • ${name}`;
    };
    const builtIn = territories.map(value => ({ value, label: displayTerritory(value) }));
    const builtInCountryCodes = new Set(territories.map(administrativeRegionCountryCode)
      .filter((code): code is string => Boolean(code)));
    const discovered = (s.mobilityCoverage?.countries ?? [])
      .filter(country => country.covered && country.modes.length > 0 && country.code !== "GB" &&
        !builtInCountryCodes.has(country.code) && (!s.selectedMode || country.modes.includes(s.selectedMode)))
      .map(country => ({
      value: `mobility:${country.code}`,
      label: displayTerritory(`mobility:${country.code}`),
    }));
    return s.showingOtherTerritories ? discovered : builtIn;
  }
  if (s.stage === "mode") return (s.availableModes ?? Object.keys(MODE_NAMES) as TransitMode[])
    .map((value) => ({ value, label: modeName(value, s.territory) }));
  if (s.stage === "regions") return s.regions.map(value => ({ value, label: value }));
  if (s.stage === "provinces") return IRELAND_PROVINCES.map(value => ({ value, label: value }));
  if (s.stage === "counties") return irelandCounties(s.province).map(value => ({
    value: value.code, label: `${value.name} · ${value.province}`,
  }));
  if (s.stage === "networks") return s.networks.map((d, i) => ({ value: String(i), label: d.title,
    description: d.id.startsWith("mobilitydatabase:")
      ? s.text(`Catalogue Mobility Database · GTFS statique · licence ${d.licence} · mode à confirmer`,
        `Mobility Database catalog · static GTFS · ${d.licence} license · mode to verify`)
      : /agr[eé]gat/i.test(d.title) ? s.text("Source agrégée · peut recouvrir les réseaux listés", "Aggregate source · may overlap listed networks")
      : d.resources.length ? s.text("Source officielle · horaires selon disponibilité", "Official source · timetables where available")
      : s.text("Pas de flux exploitable configuré · lien officiel", "No usable feed configured · official link") }));
  if (s.stage === "cities") return s.cities.map((value, i) => ({ value: String(i), label: value.name, description: value.label }));
  if (s.stage === "lines") return s.lines.map((value, i) => ({
    value: String(i), label: `${value.label} · ${value.description}`, description: value.source.name,
  }));
  return (s.stage === "origins" ? s.origins : s.arrivals).map((value, i) => ({ value: String(i), label: value.label,
    ...(s.stage === "arrivals" ? { description: value.viaTransfer ? s.text("1 correspondance · délai officiel", "1 transfer · official minimum")
      : s.text("Trajet direct", "Direct journey") } : {}) }));
}

export async function render(s: TransportMenuSession) {
  if (s.stage === "territory" && !s.mobilityCoverageLoaded && typeof s.service.mobilityCountries === "function") {
    s.mobilityCoverageLoaded = true;
    try { s.mobilityCoverage = await transportDeadline(s.service.mobilityCountries(), 500); }
    catch { s.mobilityCoverage = undefined; }
  }
  const all = choices(s);
  const matching = all.filter((choice) => normalizeTransitText(`${choice.label} ${choice.description ?? ""}`).includes(normalizeTransitText(s.filter)));
  const pages = Math.max(1, Math.ceil(matching.length / 25));
  s.page = Math.max(0, Math.min(s.page, pages - 1));
  const titles: Partial<Record<Stage, string>> = {
    territory: s.showingOtherTerritories
      ? s.text("Autres pays avec lignes vérifiées", "Other countries with verified routes")
      : s.text("Choisis le territoire", "Choose the territory"),
    mode: s.text("Choisis un moyen de transport", "Choose a transport mode"),
    regions: s.text("Choisis une région desservie", "Choose a served region"),
    provinces: s.text("Choisis une province irlandaise", "Choose an Irish province"),
    counties: s.text("Choisis un comté", "Choose a county"),
    networks: s.text("Choisis un réseau", "Choose a network"),
    cities: s.cities.length && s.cities.every(c => c.kind === "station")
      ? s.text("Quelle gare de départ ?", "Which departure station?")
      : s.cities.some(c => c.kind === "address")
        ? s.text("Choisis une adresse ou un arrêt", "Choose an address or stop")
        : s.text("Quelle commune de départ ?", "Which departure city?"),
    lines: s.text("Choisis une ligne", "Choose a route"),
    origins: s.selectedMode === "metro" ? s.text("Choisis ta station de départ", "Choose your departure station")
      : s.text("Choisis ton arrêt de départ", "Choose your departure stop"),
    arrivals: s.selectedMode === "metro" ? s.text("Choisis ta station d’arrivée", "Choose your arrival station")
      : s.text("Choisis ton arrêt d’arrivée", "Choose your arrival stop"),
  };
  const context = [s.territory ? territoryLabel(s.territory, s.language === "fr" ? "fr" : "en") : "", s.region?.parentName ?? s.province, s.region?.name, s.city?.label,
    s.network?.title, s.selectedMode ? modeName(s.selectedMode, s.territory) : "", s.line ? `${s.text("Ligne", "Route")} ${s.line.label}` : "",
    s.origin ? `${s.text("Départ", "From")} : ${s.origin.label}` : ""].filter(Boolean).join(" · ");
  const rows: Array<ActionRowBuilder<StringSelectMenuBuilder> | ActionRowBuilder<ButtonBuilder>> = [];
  if (matching.length) {
    rows.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`${s.id}:choose`).setPlaceholder(titles[s.stage] ?? s.text("Choisir", "Choose"))
      .addOptions(matching.slice(s.page * 25, (s.page + 1) * 25).map((choice) => ({
        ...choice, label: choice.label.slice(0, 100),
        ...(choice.description ? { description: choice.description.slice(0, 100) } : {}),
      })))));
  }
  const controls = new ActionRowBuilder<ButtonBuilder>();
  if (pages > 1) controls.addComponents(s.button("prev", "←").setDisabled(s.page === 0),
    s.button("next", "→").setDisabled(s.page === pages - 1));
  if (s.stage !== "mode" && s.stage !== "territory") controls.addComponents(s.button("back", s.text("Retour", "Back")));
  const builtInCountryCodes = new Set((s.service.territories ?? ["fr"] as const)
    .map(administrativeRegionCountryCode).filter((code): code is string => Boolean(code)));
  const hasOtherTerritories = s.stage === "territory" && (s.mobilityCoverage?.countries ?? []).some(country =>
    country.covered && country.modes.length > 0 && country.code !== "GB" &&
    !builtInCountryCodes.has(country.code) && (!s.selectedMode || country.modes.includes(s.selectedMode)));
  if (hasOtherTerritories) controls.addComponents(s.button("otherTerritories",
    s.showingOtherTerritories ? s.text("Territoires principaux", "Main territories") : s.text("Autres pays", "Other countries")));
  if (s.stage === "territory" || s.stage === "cities" || s.stage === "networks" || s.stage === "lines" || s.stage === "origins" || s.stage === "arrivals")
    controls.addComponents(s.button("filter", s.text("Rechercher", "Search")));
  if (s.stage === "networks" && controls.components.length < 4)
    controls.addComponents(s.button("networks", s.text("Actualiser", "Refresh")));
  const canShowFavorites = s.stage !== "result" && s.stage !== "error";
  const favoritesButton = s.iconButton("favorites", "⭐");
  const favoritesInPrimaryRow = canShowFavorites && controls.components.length < 4;
  if (favoritesInPrimaryRow) controls.addComponents(favoritesButton);
  controls.addComponents(s.button("cancel", s.text("Annuler", "Cancel")));
  rows.push(controls);
  if (canShowFavorites && !favoritesInPrimaryRow)
    rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(favoritesButton));
  if (s.filter) rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(s.button("clear", s.text("Tout afficher", "Show all"))));
  const empty = s.stage === "networks" && isMobilityTerritory(s.territory)
    ? s.text("Aucune ligne vérifiée trouvée pour cette zone et ce mode.",
      "No verified routes were found for this area and mode.")
    : s.text("Aucun choix ne correspond à cette recherche.", "No choices match this search.");
  const note = s.stage === "arrivals" ? (s.line?.selection
    ? s.territory === "ie" || s.territory === "lu" || s.territory === "ch" || s.territory === "no" ||
      s.territory === "is" || s.territory === "sg" || s.territory === "lv" || s.territory === "cz" ||
      s.territory === "pt" || s.territory === "au" || s.territory === "ua" || isMobilityTerritory(s.territory)
      ? s.text("\nSeuls les trajets directs de cette ligne sont calculés; les correspondances ne sont pas vérifiées.",
        "\nOnly direct journeys on this route are calculated; transfers are not checked.")
      : ""
    : s.text("\nTrajets directs ou avec 1 correspondance publiée, dans la même source officielle. Tous modes à l’arrivée; autres réseaux et marche non calculés. Horaires vérifiés après sélection.",
      "\nDirect journeys or 1 published transfer within the same official source. Any arrival mode; other networks and walking not calculated. Times checked after selection.")) +
    (s.index?.connections?.limited ? s.text("\nListe partielle : limite de lignes atteinte.", "\nPartial list: route limit reached.") : "") +
    (s.index?.connectionsUnavailable && !s.line?.selection ? s.text("\nRecherche des correspondances indisponible ou trop volumineuse : seuls les trajets directs sont proposés.",
      "\nTransfer search unavailable or too large: only direct journeys are offered.") : "") : "";
  const regionalNote = s.region && (s.stage === "networks" || s.stage === "lines")
    ? s.region.territory === "ie"
      ? s.text("\nLignes avec au moins un arrêt dans ce comté; horaires ensuite proposés sur toute la ligne. Limites © OpenStreetMap.",
        "\nRoutes with at least one stop in this county; the timetable is then available for the whole route. Boundaries © OpenStreetMap.")
      : s.text(
        "\nSources publiées pour cette région. Les agrégats peuvent recouvrir les réseaux opérateurs. Choisis une source pour voir ses lignes; les passages seront vérifiés après le choix des arrêts.",
        "\nPublished sources for this region. Aggregates may overlap operator networks. Choose a source to see its routes; departures are checked after stop selection.")
    : "";
  const zoneNote = s.stage === "counties" ? s.text(
    "\nComtés de la République d’Irlande uniquement · © OpenStreetMap contributors.",
    "\nRepublic of Ireland counties only · © OpenStreetMap contributors.") : "";
  const countLabel = s.stage === "lines"
    ? matching.length === 1 ? s.text("ligne", "route") : s.text("lignes", "routes")
    : s.stage === "origins" || s.stage === "arrivals" ? s.selectedMode === "metro"
      ? matching.length === 1 ? s.text("station", "station") : s.text("stations", "stations")
      : matching.length === 1 ? s.text("arrêt", "stop") : s.text("arrêts", "stops")
      : matching.length === 1 ? s.text("choix", "choice") : s.text("choix", "choices");
  const pageHint = s.stage === "lines" && pages > 1
    ? s.text("\n25 lignes par page · utilise Rechercher ou Suivant pour parcourir les lignes.",
      "\n25 routes per page · use Search or Next to browse routes.") : "";
  const regionListNote = s.stage === "regions" ? s.text(
    "\nRégions où une source publie des horaires pour ce mode; les lignes sont vérifiées à l’étape suivante.",
    "\nRegions where a source publishes timetables for this mode; routes are verified in the next step.",
  ) : "";
  const boundaryAttribution = s.stage === "regions" && s.territory && supportsAdministrativeRegionBrowsing(s.territory) &&
    typeof s.service.regionBoundaryAttribution === "function"
    ? `\n${await s.service.regionBoundaryAttribution(s.territory)}` : "";
  const voiceChoices = matching.slice(0, 6).map(choice => choice.label);
  const spokenPrompt = s.stage === "result"
    ? s.arrival?.viaTransfer
      ? s.text("Dis l’heure de départ souhaitée, par exemple : partir à 8 h 30. Pour la correspondance, tu peux aussi dire l’heure du second train et l’attente minimale.",
        "Say the desired departure time, for example: leave at 8:30. For a transfer, you can also say the second-train time and minimum wait.")
      : s.text("Dis l’heure de départ souhaitée, par exemple : partir à 8 h 30.",
        "Say the desired departure time, for example: leave at 8:30.")
    : matching.length
    ? `${titles[s.stage]}. ${context}. ${s.text(
      `Dis le nom du choix souhaité, par exemple : ${voiceChoices.join(", ")}.`,
      `Say the name of the choice you want, for example: ${voiceChoices.join(", ")}.`,
    )}`
    : `${titles[s.stage]}. ${empty}`;
  const voiceOptions = s.voiceOptions;
  if (voiceOptions) {
    s.voiceHandler = async input => {
      if (!s.live) return false;
      const spokenAction = parseSpokenTransportResultAction(input);
      const timeRequest = s.stage === "result" ? parseSpokenTransportTimeRequest(input) : null;
      if (timeRequest) {
        if (s.busy) {
          await voiceOptions.speak(s.text("La recherche est en cours. Patiente un instant.", "The lookup is running. Please wait."));
          return true;
        }
        if ((timeRequest.kind === "connection" || timeRequest.kind === "wait") && !s.arrival?.viaTransfer) {
          await voiceOptions.speak(s.text("Cette recherche n’a pas de correspondance à régler.", "This journey has no transfer to configure."));
          return true;
        }
        if (timeRequest.kind === "wait") {
          if (timeRequest.minutes === null) {
            await voiceOptions.speak(s.text("Indique une attente minimale entre 0 et 360 minutes.",
              "Say a minimum wait between 0 and 360 minutes."));
            return true;
          }
          s.timeOptions = { ...s.timeOptions, minimumWaitSeconds: timeRequest.minutes * 60 };
        } else {
          if (!timeRequest.time) {
            await voiceOptions.speak(s.text("Je n’ai pas reconnu l’heure. Dis une heure comme 8 h 30.",
              "I couldn’t recognize the time. Say a time such as 8:30."));
            return true;
          }
          const timezone = s.index?.metadata.timezone || "Europe/Paris";
          const reference = timeRequest.kind === "connection"
            ? s.timeOptions.departureAfter ?? s.service.currentTimeSeconds()
            : s.service.currentTimeSeconds();
          const epoch = localTimeAfter(timeRequest.time, reference, timezone);
          if (epoch === null || epoch === undefined) {
            await voiceOptions.speak(s.text("Heure invalide. Dis une heure entre 0 h et 23 h 59.",
              "Invalid time. Say a time between 00:00 and 23:59."));
            return true;
          }
          s.timeOptions = timeRequest.kind === "connection"
            ? { ...s.timeOptions, connectionAfter: epoch }
            : { ...s.timeOptions, departureAfter: epoch };
        }
        s.showPreviousStops = false;
        await run(s, () => showDepartures(s));
        if (s.stage === "result") {
          const confirmation = timeRequest.kind === "wait"
            ? s.text(`Attente minimale réglée à ${timeRequest.minutes} minutes; horaires recalculés.`,
              `Minimum wait set to ${timeRequest.minutes} minutes; timetables recalculated.`)
            : s.text(`Recherche recalculée avec ${timeRequest.kind === "connection" ? "le second train" : "un départ"} après ${timeRequest.time}.`,
              `Search recalculated with ${timeRequest.kind === "connection" ? "the second train" : "a departure"} after ${timeRequest.time}.`);
          await voiceOptions.speak(confirmation);
        }
        return true;
      }
      if (s.stage !== "result" && (spokenAction === "nextPage" || spokenAction === "previousPage")) {
        if (s.busy) {
          await voiceOptions.speak(s.text("La recherche est en cours. Patiente un instant.", "The lookup is running. Please wait."));
          return true;
        }
        const count = choices(s).filter(choice =>
          normalizeTransitText(`${choice.label} ${choice.description ?? ""}`).includes(normalizeTransitText(s.filter))).length;
        const pages = Math.max(1, Math.ceil(count / 25));
        const nextPage = s.page + (spokenAction === "nextPage" ? 1 : -1);
        if (nextPage < 0 || nextPage >= pages) {
          await voiceOptions.speak(nextPage < 0
            ? s.text("Tu es déjà sur la première page.", "You are already on the first page.")
            : s.text("Tu es déjà sur la dernière page.", "You are already on the last page."));
          return true;
        }
        s.busy = true;
        s.page = nextPage;
        await run(s, () => render(s));
        return true;
      }
      if (s.stage !== "result" && spokenAction === "return") {
        if (s.busy) {
          await voiceOptions.speak(s.text("La recherche est en cours. Patiente un instant.", "The lookup is running. Please wait."));
          return true;
        }
        s.busy = true;
        await run(s, () => goBack(s));
        return true;
      }
      const action = s.stage === "result" &&
        (spokenAction === "refresh" || spokenAction === "return" || spokenAction === "more" ||
          spokenAction === "stops" || spokenAction === "modify" || spokenAction === "favorite" ||
          spokenAction === "cancel")
        ? spokenAction : spokenAction === "cancel" ? "cancel" : null;
      if (action) {
        if (s.busy) {
          await voiceOptions.speak(s.text("La recherche est en cours. Patiente un instant.", "The lookup is running. Please wait."));
          return true;
        }
        s.busy = true;
        if (action === "cancel") {
          s.collector.stop("cancelled");
          await voiceOptions.speak(s.text("Recherche terminée.", "Search finished."));
          return true;
        }
        await run(s, async () => {
          if (action === "refresh") { s.showPreviousStops = false; await showDepartures(s); }
          else if (action === "return") { s.showPreviousStops = false; await showReturn(s); }
          else if (action === "more") { s.expanded = !s.expanded; await showDepartures(s, false); }
          else if (action === "stops") { s.showPreviousStops = !s.showPreviousStops; await showDepartures(s, false); }
          else if (action === "modify") { s.resumeFavorite = undefined; s.showPreviousStops = false; await loadOrigins(s); }
          else if (action === "favorite") {
            const favorite = favoriteForCurrentJourney(s);
            if (!favorite) return;
            const result = await bestEffortPreference(s.preferencesStore.toggleFavorite(s.message.author.id, favorite),
              { ok: false, saved: false });
            s.favoriteNotice = result.ok
              ? s.text(result.saved ? "Trajet ajouté aux favoris." : "Trajet retiré des favoris.",
                result.saved ? "Journey saved to favorites." : "Journey removed from favorites.")
              : s.text("Les favoris ne peuvent pas être enregistrés pour le moment.",
                "Favorites cannot be saved right now.");
            await showDepartures(s, false);
          }
        });
        return true;
      }
      const value = s.stage === "result" ? null : matchSpokenTransportChoice(input, matching);
      if (value !== null) {
        if (s.busy) {
          await voiceOptions.speak(s.text("La recherche est en cours. Patiente un instant.", "The lookup is running. Please wait."));
          return true;
        }
        s.busy = true;
        await run(s, () => applyChoice(s, value));
        return true;
      }
      if (looksLikeNewSpokenTransportRequest(input)) {
        voiceSessions.delete(s.sessionKey);
        return false;
      }
      await voiceOptions.speak(`${s.text("Je n’ai pas reconnu ce choix.", "I didn’t recognize that choice.")} ${spokenPrompt}`);
      return true;
    };
    voiceSessions.set(s.sessionKey, s.voiceHandler);
  }
  const choiceSummary = s.stage === "territory"
    ? pages > 1 ? `${s.page + 1}/${pages}` : ""
    : `${matching.length} ${countLabel} · ${s.page + 1}/${pages}`;
  await s.edit(`**${titles[s.stage]}**${context ? `\n${context}` : ""}${choiceSummary ? `\n${choiceSummary}` : ""}${matching.length ? "" : `\n${empty}`}${pageHint}${s.filter ? `\n${s.text("Filtre", "Filter")} : ${s.filter}` : ""}${regionListNote}${boundaryAttribution}${note}${regionalNote}${zoneNote}${s.stage === "lines" ? s.listingNote : ""}${(s.stage === "origins" || s.stage === "arrivals") && s.serviceNote ? `\n${s.serviceNote}` : ""}${s.stage === "cities" && (isMobilityTerritory(s.territory) || s.territory === "ie" || s.territory === "lu" || s.territory === "ch" || s.territory === "no" || s.territory === "is" || s.territory === "sg" || s.territory === "lv" || s.territory === "cz" || s.territory === "pt" || s.territory === "au" || s.territory === "ua") ? "\n© OpenStreetMap contributors · openstreetmap.org/copyright" : ""}`,
    rows, undefined, s.voiceOptions ? spokenPrompt : undefined);
}
