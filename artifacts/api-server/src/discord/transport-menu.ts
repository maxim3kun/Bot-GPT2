import { createHash, randomUUID } from "node:crypto";
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, LabelBuilder, ModalBuilder, StringSelectMenuBuilder,
  TextInputBuilder, TextInputStyle,
   type APIEmbed,
   type Message, type MessageComponentInteraction, type MessageCreateOptions,
} from "discord.js";
import { TransportBrowserClient, MODE_NAMES, modeName, originOptions, arrivalOptions, type TransportLine, type StopGroup,
  type TransportDepartureResult, type TransportTimeOptions } from "./transport-browser.js";
import { sourceButton, lineMatches, type TransportLocation, type CatalogDataset } from "./public-transport.js";
import { administrativeRegionCountryCode, isMobilityTerritory, supportsAdministrativeRegionBrowsing, territoryLabel,
  territoryFlag, type TransportTerritory } from "./transport-provider.js";
import { normalizeTransitText, type TransitMode } from "./transport-query.js";
import { journeyPairs, type JourneyIndex } from "./gtfs-journey.js";
import { connectionPaths } from "./gtfs-connections.js";
import { logger } from "../lib/logger.js";
import { resolveBusJourney, normalizeCityName } from "./bus-journey.js";
import { TransportDataError } from "./transport-data-error.js";
import { parseTransportCommand } from "./transport-command-query.js";
import type { TransportRegion } from "./transport-regions.js";
import { addDays, localDate, scheduledEpoch } from "./gtfs-realtime.js";
import { transportPreferences, type TransportFavorite, type TransportPreferencesStore } from "./transport-preferences.js";
import { IRELAND_PROVINCES, irelandCounties, irelandCountyByCode, irelandCountyFromSearch } from "./ireland-regions.js";
import type { MobilityCountryCoverage } from "./mobility-database-transport.js";
import { looksLikeNewSpokenTransportRequest, matchSpokenTransportChoice, parseSpokenTransportResultAction,
  parseSpokenTransportTimeRequest } from "./transport-voice.js";
export { parseTransportCommand } from "./transport-command-query.js";

const browser = new TransportBrowserClient().enableMobilityDatabase();
const active = new Map<string, () => void>();
const voiceSessions = new Map<string, (input: string) => Promise<boolean>>();
type Stage = "territory" | "mode" | "city" | "regions" | "provinces" | "counties" | "cities" | "networks" | "lines" | "origins" | "arrivals" | "result" | "error";
type Choice = { label: string; description?: string; value: string };

export interface TransportVoiceOptions {
  speak: (text: string) => Promise<void>;
}

export async function handleTransportVoiceInput(message: Message, input: string): Promise<boolean> {
  const sessionKey = `${message.channelId}:${message.author.id}`;
  const session = voiceSessions.get(sessionKey);
  return session ? session(input) : false;
}

export function prewarmIrishBusRouteIndex(): void {
  void browser.prewarmRegionIndex("ie", "bus")
    .then(() => logger.info("Irish bus route index is ready"))
    .catch(error => logger.warn({ err: error }, "Irish bus route index prewarm failed"));
}

function compareRouteNumbers(a: TransportLine, b: TransportLine) {
  const left = a.label.trim(), right = b.label.trim();
  const leftNumeric = /^\d+$/.test(left), rightNumeric = /^\d+$/.test(right);
  if (leftNumeric && rightNumeric) {
    const difference = Number(left) - Number(right);
    if (difference) return difference;
  } else if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
  return left.localeCompare(right, "fr", { numeric: true, sensitivity: "base" }) ||
    a.routeId.localeCompare(b.routeId, "fr", { numeric: true, sensitivity: "base" });
}

function journeyDateOption(value: string, reference: number, timezone: string): string | null {
  const input = value.trim();
  const today = localDate(reference, timezone);
  let date = today;
  if (input) {
    const frenchMatch = input.match(/^(\d{2})[/.-](\d{2})[/.-](\d{4})$/);
    if (frenchMatch) {
      date = `${frenchMatch[3]}-${frenchMatch[2]}-${frenchMatch[1]}`;
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(input)) {
      date = input;
    } else {
      return null;
    }
  }
  const start = scheduledEpoch(date, "12:00:00", timezone);
  if (start === null || localDate(start, timezone) !== date) return null;
  if (date < today || date > addDays(today, 7)) return null;
  return date;
}

function formatDateInput(date: string, language: string): string {
  const match = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return date;
  return language === "fr" ? `${match[3]}/${match[2]}/${match[1]}` : date;
}

function localTimeOption(value: string, date: string, timezone: string): number | null | undefined {
  const input = value.trim();
  if (!input) return undefined;
  const match = input.match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  if (!match) return null;
  return scheduledEpoch(date, `${match[1]}:${match[2]}:00`, timezone);
}

function localTimeAfter(value: string, reference: number, timezone: string): number | null | undefined {
  const date = localDate(reference, timezone);
  let result = localTimeOption(value, date, timezone);
  if (result !== undefined && result !== null && result < reference)
    result = localTimeOption(value, addDays(date, 1), timezone);
  return result;
}

function displayLocalTime(epoch: number, timezone: string) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .format(new Date(epoch * 1000));
}

function displayLocalDate(date: string, timezone: string, language: string) {
  const at = scheduledEpoch(date, "12:00:00", timezone);
  return at === null ? date : new Intl.DateTimeFormat(language === "fr" ? "fr-FR" : "en-GB", {
    timeZone: timezone, day: "2-digit", month: "2-digit", year: "numeric",
  }).format(new Date(at * 1000));
}

function parseTransferOptions(value: string): { connectionTime?: string; waitMinutes?: number } | null {
  const input = value.trim();
  if (!input) return {};
  const match = input.match(/^\s*(?:(\d{2}:\d{2})(?:\s*[/,;]\s*|\s+)?)?(?:(\d{1,3})\s*(?:min(?:ute)?s?)?)?\s*$/i);
  if (!match) return null;
  return {
    ...(match[1] ? { connectionTime: match[1] } : {}),
    ...(match[2] ? { waitMinutes: Number(match[2]) } : {}),
  };
}

export async function transportDeadline<T>(work: Promise<T>, milliseconds = 45_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Transport lookup timed out")), milliseconds);
      timer.unref();
    })]);
  } finally { if (timer) clearTimeout(timer); }
}

async function bestEffortPreference<T>(work: Promise<T>, fallback: T, milliseconds = 1_000): Promise<T> {
  try { return await transportDeadline(work, milliseconds); }
  catch { return fallback; }
}

export async function handleTransportCommand(
  message: Message, args: string[], language: string, prefix = "!", mode: TransitMode | null = null,
  service = browser, lookupTimeoutMs = 45_000, preferencesStore: TransportPreferencesStore = transportPreferences,
): Promise<void> {
  const parsed = { ...parseTransportCommand(args), mode };
  if (parsed.territory) await bestEffortPreference(
    preferencesStore.setPreferredTerritory(message.author.id, parsed.territory), false);
  return handleTransportSearch(message, parsed, language, prefix, service, lookupTimeoutMs,
    undefined, preferencesStore);
}

export async function transportCityAutocomplete(query: string) {
  const value = query.trim();
  if (normalizeTransitText(value).length < 3) return [];
  const cities = await browser.cities(value, "fr", "bus");
  return cities.slice(0, 25).map(city => ({ name: city.label.slice(0, 100), value: city.name.slice(0, 100) }));
}

export async function handleTransportFavoritesCommand(
  message: Message, language: string, prefix = "!", service = browser,
  preferencesStore: TransportPreferencesStore = transportPreferences,
  modeFilter?: TransitMode | null,
): Promise<void> {
  const favorites = ((await bestEffortPreference(preferencesStore.get(message.author.id), null))?.favorites ?? [])
    .filter(favorite => !modeFilter || favorite.mode === modeFilter);
  const french = language === "fr";
  if (!favorites.length) {
    const mode = modeFilter ? modeName(modeFilter, "fr") : "";
    await message.reply(french
      ? mode ? `Aucun favori ${mode.toLocaleLowerCase("fr")} enregistré. Ajoute un trajet avec le bouton ⭐.`
        : "Aucun favori transport enregistré. Lance un trajet puis ajoute-le avec le bouton ⭐."
      : modeFilter ? `No ${modeName(modeFilter, "en").toLocaleLowerCase("en")} favorites. Save a journey with the ⭐ button.`
        : "No saved transport favorites. Start a journey, then save it with the ⭐ button.");
    return;
  }
  if (favorites.length === 1) {
    const favorite = favorites[0]!;
    await handleTransportSearch(message, { place: favorite.place, territory: favorite.territory, mode: favorite.mode },
      language, prefix, service, 45_000, undefined, preferencesStore, favorite);
    return;
  }
  const id = `transport-favorites:${randomUUID()}`;
  const labelFor = (favorite: TransportFavorite) =>
    `${favorite.lineLabel} · ${favorite.originLabel} → ${favorite.arrivalLabel}`.slice(0, 100);
  const prompt = await message.reply({
    content: french ? "Choisis un trajet favori à recalculer avec les horaires actuels."
      : "Choose a saved journey to look up using current timetables.",
    components: [
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder()
        .setCustomId(`${id}:choose`).setPlaceholder(french ? "Choisir un favori" : "Choose a favorite")
        .addOptions(favorites.map((favorite, index) => ({
          label: labelFor(favorite), description: `${territoryLabel(favorite.territory, language === "fr" ? "fr" : "en")} · ${modeName(favorite.mode, favorite.territory)}`.slice(0, 100),
          value: String(index),
        })))),
      new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(`${id}:cancel`)
        .setLabel(french ? "Annuler" : "Cancel").setStyle(ButtonStyle.Secondary)),
    ],
    allowedMentions: { parse: [] },
  });
  const collector = prompt.createMessageComponentCollector({ time: 5 * 60_000 });
  collector.on("collect", async interaction => {
    if (!interaction.customId.startsWith(`${id}:`)) return;
    if (interaction.user.id !== message.author.id) {
      await interaction.reply({ content: french ? "Cette liste appartient à la personne qui l’a ouverte."
        : "This list belongs to the person who opened it.", ephemeral: true });
      return;
    }
    if (interaction.customId.endsWith(":cancel")) {
      await interaction.deferUpdate();
      collector.stop("cancelled");
      return;
    }
    const index = Number(interaction.isStringSelectMenu() ? interaction.values[0] : NaN);
    if (!Number.isInteger(index) || !favorites[index]) {
      await interaction.reply({ content: french ? "Ce favori n’est plus disponible." : "This favorite is no longer available.",
        ephemeral: true });
      return;
    }
    await interaction.deferUpdate();
    collector.stop("selected");
    await prompt.delete().catch(() => undefined);
    const favorite = favorites[index]!;
    try {
      await handleTransportSearch(message, { place: favorite.place, territory: favorite.territory, mode: favorite.mode },
        language, prefix, service, 45_000, undefined, preferencesStore, favorite);
    } catch (error) {
      logger.warn({ err: error }, "Could not launch selected transport favorite");
      await prompt.edit({ content: french ? "Ce favori n’a pas pu être ouvert. Relance la commande pour réessayer."
        : "This favorite could not be opened. Run the command again to retry.",
        components: [], allowedMentions: { parse: [] } });
    }
  });
  collector.on("end", (_collected, reason) => {
    if (reason === "time") void prompt.edit({
      content: french ? "La sélection des favoris a expiré." : "Favorite selection expired.",
      components: [], allowedMentions: { parse: [] },
    }).catch(() => undefined);
  });
}

export interface TransportSearch {
  place: string; direction?: string; line?: string; territory?: TransportTerritory; mode: TransitMode | null;
}
export async function handleTransportSearch(
  message: Message, parsed: TransportSearch, language: string, prefix = "!", service = browser, lookupTimeoutMs = 45_000,
  authorize?: () => Promise<boolean>, preferencesStore: TransportPreferencesStore = transportPreferences,
  favoriteToResume?: TransportFavorite,
  voiceOptions?: TransportVoiceOptions,
): Promise<void> {
  const { mode } = parsed;
  logger.info({ mode: mode ?? "choose", runtime: process.version }, "Transport command received");
  const french = language === "fr";
  const text = (fr: string, en: string) => french ? fr : en;
  const sessionKey = `${message.channelId}:${message.author.id}`;
  if (!active.has(sessionKey) && active.size >= 100) {
    await message.reply(text("Trop de recherches sont ouvertes. Réessaie dans un instant.", "Too many searches are open. Please try again shortly."));
    return;
  }
  active.get(sessionKey)?.();
  voiceSessions.delete(sessionKey);
  let place = /^(list|liste|aide|help)$/i.test(parsed.place) ? "" : parsed.place;
  let direction = parsed.direction ?? "";
  let lineFilter = parsed.line ?? "";
  let selectedMode = mode;
  const savedPreferences = await bestEffortPreference(preferencesStore.get(message.author.id), null);
  let preferredTerritory = savedPreferences?.preferredTerritory;
  let resumeFavorite = favoriteToResume;
  let territory: TransportTerritory | undefined = parsed.territory ?? (service.territories ? undefined : "fr");
  let stage: Stage = !territory ? "territory" : mode ? "city" : "mode";
  let availableModes: TransitMode[] | undefined;
  let networks: CatalogDataset[] = [];
  let network: CatalogDataset | undefined;
  let region: TransportRegion | undefined;
  let regions: string[] = [];
  let province = "";
  let city: TransportLocation | undefined;
  let cities: TransportLocation[] = [];
  let lines: TransportLine[] = [];
  let line: TransportLine | undefined;
  let index: JourneyIndex | undefined;
  let origins: StopGroup[] = [];
  let arrivals: StopGroup[] = [];
  let origin: StopGroup | undefined;
  let arrival: StopGroup | undefined;
  let filter = "";
  let page = 0;
  let busy = false;
  let modalGeneration = 0;
  let listingNote = "";
  let serviceNote = "";
  let live = true;
  let sequence = 0;
  let lastEmbed: APIEmbed | undefined;
  let lastResult: TransportDepartureResult | undefined;
  let timeOptions: TransportTimeOptions = {};
  let showPreviousStops = false;
  let favoriteNotice = "";
  let expanded = false;
  let showingOtherTerritories = false;
  let revision = 0;
  let mobilityCoverage: MobilityCountryCoverage | undefined;
  let mobilityCoverageLoaded = false;
  let validControls = new Set<string>();
  let voiceHandler: ((input: string) => Promise<boolean>) | undefined;
  const id = `transport:${randomUUID()}`;
  const prompt = await message.reply({
    content: text("Recherche de transport en cours…", "Starting transport lookup…"),
    allowedMentions: { parse: [] },
  });
  let lastContent = prompt.content;
  const collector = prompt.createMessageComponentCollector({ time: 5 * 60_000 });
  const button = (action: string, label: string, style = ButtonStyle.Secondary) =>
    new ButtonBuilder().setCustomId(`${id}:${action}`).setLabel(label).setStyle(style);
  const iconButton = (action: string, emoji: string) =>
    new ButtonBuilder().setCustomId(`${id}:${action}`).setEmoji(emoji).setStyle(ButtonStyle.Secondary);
  const edit = async (content: string, components?: NonNullable<MessageCreateOptions["components"]>, embed?: APIEmbed,
    spokenText?: string) => {
    if (!live) return;
    revision++;
    // A delayed click from the previous list cannot select item 0 in a new list.
    const serialized = JSON.parse(JSON.stringify(components ??
      [new ActionRowBuilder<ButtonBuilder>().addComponents(button("cancel", text("Annuler", "Cancel")))])) as
      Array<ReturnType<ActionRowBuilder<ButtonBuilder>["toJSON"]> | ReturnType<ActionRowBuilder<StringSelectMenuBuilder>["toJSON"]>>;
    validControls = new Set();
    for (const row of serialized) for (const component of row.components) if ("custom_id" in component && component.custom_id) {
      component.custom_id = `${id}:${revision}:${component.custom_id.split(":").at(-1)}`;
      validControls.add(component.custom_id);
    }
    lastContent = content.slice(0, 1950);
    lastEmbed = embed;
    const options = { content: embed ? "" : lastContent, embeds: embed ? [embed] : [],
      components: serialized,
      allowedMentions: { parse: [] as const } };
    try { await prompt.edit(options); }
    catch (error) {
      if (!embed || !error || typeof error !== "object" || !("code" in error) || error.code !== 50013) throw error;
      logger.warn("Transport card embedding not permitted; using compact text");
      lastEmbed = undefined;
      await prompt.edit({ ...options, content: lastContent, embeds: [] });
    }
    const speech = spokenText ?? (stage === "error" ? content : undefined);
    if (speech && voiceOptions) await voiceOptions.speak(speech).catch(() => undefined);
  };

  async function cityInput() {
    stage = "city";
    const cityButtons = [
      iconButton("back", "⬅️"),
      button("city", text("Saisir un lieu", "Enter a place"), ButtonStyle.Primary),
      button("zones", text("Par zones", "Browse areas")),
      iconButton("favorites", "⭐"),
    ];
    await edit(`**Transport · ${territory ? territoryLabel(territory, language === "fr" ? "fr" : "en") : ""}**\n` +
      (territory && isMobilityTerritory(territory)
      ? text("Saisis une ville, une adresse ou un arrêt. Le bot propose les lieux correspondants et ne garde que les modes avec des lignes vérifiées.",
        "Enter a town, address or stop. The bot suggests matching places and offers only modes with verified routes.")
      : territory === "en"
      ? selectedMode === "rail" ? text("Trains anglais : accès National Rail en attente de validation. Les bus et le métro londonien restent disponibles.",
          "English trains: National Rail access awaits approval. Buses and the London Underground remain available.")
        : text("Indique une ville anglaise (ex. London / Londres, Cambridge). Bus BODS hors Londres ; métro et bus TfL à Londres. Les homonymes seront proposés.",
          "Enter an English town (e.g. London, Cambridge). BODS buses outside London; TfL Underground and buses in London. Matching places will be offered.")
      : territory === "ie" || territory === "lu" || territory === "ch" || territory === "no" ||
        territory === "is" || territory === "sg" || territory === "lv" || territory === "cz" ||
        territory === "pt" || territory === "au" || territory === "ua"
      ? territory === "no"
        ? text("Indique une ville norvégienne. Horaires NeTEx Entur; géocodage © OpenStreetMap contributors (openstreetmap.org/copyright).",
          "Enter a Norwegian town. Entur NeTEx timetables; geocoding © OpenStreetMap contributors (openstreetmap.org/copyright).")
        : territory === "is"
        ? text("Indique une localité islandaise. Bus et horaires GTFS Strætó uniquement; géocodage © OpenStreetMap contributors.",
          "Enter an Icelandic place. Strætó GTFS buses and timetables only; geocoding © OpenStreetMap contributors.")
        : territory === "sg"
        ? text("Indique une localité de Singapour. Bus LTA et horaires GTFS des trains; estimations temps réel selon disponibilité.",
          "Enter a Singapore locality. LTA buses and train GTFS timetables; real-time estimates where available.")
        : territory === "lv"
        ? text("Indique une ville lettone. Autobus ATD et trains Vivi; horaires théoriques.",
          "Enter a Latvian town. ATD buses and Vivi trains; scheduled times.")
        : territory === "cz"
        ? text("Indique une ville de Prague ou de sa région. Le réseau PID ne couvre pas tous les opérateurs tchèques.",
          "Enter a town in Prague or its region. PID does not cover every Czech operator.")
        : territory === "pt"
        ? text("Indique une station desservie par le métro de Lisbonne; les autres réseaux portugais ne sont pas inclus.",
          "Enter a place served by Lisbon Metro; other Portuguese networks are not included.")
        : territory === "au"
        ? text("Indique Brisbane/SEQ, Bowen, Bundaberg ou Cairns. Seules ces zones du Queensland sont couvertes.",
          "Enter Brisbane/SEQ, Bowen, Bundaberg or Cairns. Only these Queensland areas are covered.")
        : territory === "ua"
        ? text("Indique une localité de la région de Lviv. Autobus et tram; horaires théoriques.",
          "Enter a place in the Lviv area. Buses and trams; scheduled times.")
        : text(`Indique une ville de ${territoryLabel(territory, "fr")}. Horaires du GTFS national; géocodage © OpenStreetMap contributors (openstreetmap.org/copyright).`,
          `Enter a town in ${territoryLabel(territory, "en")}. National GTFS timetables; geocoding © OpenStreetMap contributors (openstreetmap.org/copyright).`)
      : territory === "qc"
      ? text("Indique une localité québécoise. Les homonymes seront proposés avec leur région.", "Enter a Québec locality. Matching places include their region.")
      : text("Saisis une région, une ville ou une gare.",
          "Enter a region, city or station.")),
      [new ActionRowBuilder<ButtonBuilder>().addComponents(...cityButtons)]);
  }

  async function showZonesUnavailable() {
    stage = "city";
    const building = !!territory && supportsAdministrativeRegionBrowsing(territory) && selectedMode &&
      service.regionIndexStatus?.(territory, selectedMode) === "building";
    const message = building
      ? text("La liste des zones vérifiées se prépare en arrière-plan. Saisis une commune ou réessaie dans un instant.",
        "The verified area list is being prepared in the background. Enter a town or try again shortly.")
      : text("Aucune liste de zones avec lignes vérifiées n’est disponible pour ce pays. Choisis « Saisir une commune » pour continuer.",
        "No area list with verified routes is available for this country. Choose “Enter a town” to continue.");
    await edit(message, [new ActionRowBuilder<ButtonBuilder>().addComponents(
      iconButton("back", "⬅️"),
      button("city", text("Saisir un lieu", "Enter a place"), ButtonStyle.Primary),
      ...(territory && supportsAdministrativeRegionBrowsing(territory)
        ? [button("zones", text("Réessayer", "Try again"))] : []),
      iconButton("favorites", "⭐"),
    )]);
  }

  function choices(): Choice[] {
    if (stage === "territory") {
      const territories: TransportTerritory[] = [
        ...(service.territories ?? ["fr"] as const),
      ];
      if (preferredTerritory && territories.includes(preferredTerritory)) {
        territories.splice(territories.indexOf(preferredTerritory), 1);
        territories.unshift(preferredTerritory);
      }
      const displayTerritory = (value: TransportTerritory) => {
        const name = territoryLabel(value, language === "fr" ? "fr" : "en").replace(/ · Mobility Database$/, "");
        return `${territoryFlag(value)} • ${name}`;
      };
      const builtIn = territories.map(value => ({ value, label: displayTerritory(value) }));
      const builtInCountryCodes = new Set(territories.map(administrativeRegionCountryCode)
        .filter((code): code is string => Boolean(code)));
      const discovered = (mobilityCoverage?.countries ?? [])
        .filter(country => country.covered && country.modes.length > 0 && country.code !== "GB" &&
          !builtInCountryCodes.has(country.code) && (!selectedMode || country.modes.includes(selectedMode)))
        .map(country => ({
        value: `mobility:${country.code}`,
        label: displayTerritory(`mobility:${country.code}`),
      }));
      return showingOtherTerritories ? discovered : builtIn;
    }
    if (stage === "mode") return (availableModes ?? Object.keys(MODE_NAMES) as TransitMode[])
      .map((value) => ({ value, label: modeName(value, territory) }));
    if (stage === "regions") return regions.map(value => ({ value, label: value }));
    if (stage === "provinces") return IRELAND_PROVINCES.map(value => ({ value, label: value }));
    if (stage === "counties") return irelandCounties(province).map(value => ({
      value: value.code, label: `${value.name} · ${value.province}`,
    }));
    if (stage === "networks") return networks.map((d, i) => ({ value: String(i), label: d.title,
      description: d.id.startsWith("mobilitydatabase:")
        ? text(`Catalogue Mobility Database · GTFS statique · licence ${d.licence} · mode à confirmer`,
          `Mobility Database catalog · static GTFS · ${d.licence} license · mode to verify`)
        : /agr[eé]gat/i.test(d.title) ? text("Source agrégée · peut recouvrir les réseaux listés", "Aggregate source · may overlap listed networks")
        : d.resources.length ? text("Source officielle · horaires selon disponibilité", "Official source · timetables where available")
        : text("Pas de flux exploitable configuré · lien officiel", "No usable feed configured · official link") }));
    if (stage === "cities") return cities.map((value, i) => ({ value: String(i), label: value.name, description: value.label }));
    if (stage === "lines") return lines.map((value, i) => ({
      value: String(i), label: `${value.label} · ${value.description}`, description: value.source.name,
    }));
    return (stage === "origins" ? origins : arrivals).map((value, i) => ({ value: String(i), label: value.label,
      ...(stage === "arrivals" ? { description: value.viaTransfer ? text("1 correspondance · délai officiel", "1 transfer · official minimum")
        : text("Trajet direct", "Direct journey") } : {}) }));
  }

  async function render() {
    if (stage === "territory" && !mobilityCoverageLoaded && typeof service.mobilityCountries === "function") {
      mobilityCoverageLoaded = true;
      try { mobilityCoverage = await transportDeadline(service.mobilityCountries(), 500); }
      catch { mobilityCoverage = undefined; }
    }
    const all = choices();
    const matching = all.filter((choice) => normalizeTransitText(`${choice.label} ${choice.description ?? ""}`).includes(normalizeTransitText(filter)));
    const pages = Math.max(1, Math.ceil(matching.length / 25));
    page = Math.max(0, Math.min(page, pages - 1));
    const titles: Partial<Record<Stage, string>> = {
      territory: showingOtherTerritories
        ? text("Autres pays avec lignes vérifiées", "Other countries with verified routes")
        : text("Choisis le territoire", "Choose the territory"),
      mode: text("Choisis un moyen de transport", "Choose a transport mode"),
      regions: text("Choisis une région desservie", "Choose a served region"),
      provinces: text("Choisis une province irlandaise", "Choose an Irish province"),
      counties: text("Choisis un comté", "Choose a county"),
      networks: text("Choisis un réseau", "Choose a network"),
      cities: cities.length && cities.every(c => c.kind === "station")
        ? text("Quelle gare de départ ?", "Which departure station?")
        : cities.some(c => c.kind === "address")
          ? text("Choisis une adresse ou un arrêt", "Choose an address or stop")
          : text("Quelle commune de départ ?", "Which departure city?"),
      lines: text("Choisis une ligne", "Choose a route"),
      origins: selectedMode === "metro" ? text("Choisis ta station de départ", "Choose your departure station")
        : text("Choisis ton arrêt de départ", "Choose your departure stop"),
      arrivals: selectedMode === "metro" ? text("Choisis ta station d’arrivée", "Choose your arrival station")
        : text("Choisis ton arrêt d’arrivée", "Choose your arrival stop"),
    };
    const context = [territory ? territoryLabel(territory, language === "fr" ? "fr" : "en") : "", region?.parentName ?? province, region?.name, city?.label,
      network?.title, selectedMode ? modeName(selectedMode, territory) : "", line ? `${text("Ligne", "Route")} ${line.label}` : "",
      origin ? `${text("Départ", "From")} : ${origin.label}` : ""].filter(Boolean).join(" · ");
    const rows: Array<ActionRowBuilder<StringSelectMenuBuilder> | ActionRowBuilder<ButtonBuilder>> = [];
    if (matching.length) {
      rows.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder()
        .setCustomId(`${id}:choose`).setPlaceholder(titles[stage] ?? text("Choisir", "Choose"))
        .addOptions(matching.slice(page * 25, (page + 1) * 25).map((choice) => ({
          ...choice, label: choice.label.slice(0, 100),
          ...(choice.description ? { description: choice.description.slice(0, 100) } : {}),
        })))));
    }
    const controls = new ActionRowBuilder<ButtonBuilder>();
    if (pages > 1) controls.addComponents(button("prev", "←").setDisabled(page === 0),
      button("next", "→").setDisabled(page === pages - 1));
    if (stage !== "mode" && stage !== "territory") controls.addComponents(button("back", text("Retour", "Back")));
    const builtInCountryCodes = new Set((service.territories ?? ["fr"] as const)
      .map(administrativeRegionCountryCode).filter((code): code is string => Boolean(code)));
    const hasOtherTerritories = stage === "territory" && (mobilityCoverage?.countries ?? []).some(country =>
      country.covered && country.modes.length > 0 && country.code !== "GB" &&
      !builtInCountryCodes.has(country.code) && (!selectedMode || country.modes.includes(selectedMode)));
    if (hasOtherTerritories) controls.addComponents(button("otherTerritories",
      showingOtherTerritories ? text("Territoires principaux", "Main territories") : text("Autres pays", "Other countries")));
    if (stage === "territory" || stage === "cities" || stage === "networks" || stage === "lines" || stage === "origins" || stage === "arrivals")
      controls.addComponents(button("filter", text("Rechercher", "Search")));
    if (stage === "networks" && controls.components.length < 4)
      controls.addComponents(button("networks", text("Actualiser", "Refresh")));
    const canShowFavorites = stage !== "result" && stage !== "error";
    const favoritesButton = iconButton("favorites", "⭐");
    const favoritesInPrimaryRow = canShowFavorites && controls.components.length < 4;
    if (favoritesInPrimaryRow) controls.addComponents(favoritesButton);
    controls.addComponents(button("cancel", text("Annuler", "Cancel")));
    rows.push(controls);
    if (canShowFavorites && !favoritesInPrimaryRow)
      rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(favoritesButton));
    if (filter) rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(button("clear", text("Tout afficher", "Show all"))));
    const empty = stage === "networks" && isMobilityTerritory(territory)
      ? text("Aucune ligne vérifiée trouvée pour cette zone et ce mode.",
        "No verified routes were found for this area and mode.")
      : text("Aucun choix ne correspond à cette recherche.", "No choices match this search.");
    const note = stage === "arrivals" ? (line?.selection
      ? territory === "ie" || territory === "lu" || territory === "ch" || territory === "no" ||
        territory === "is" || territory === "sg" || territory === "lv" || territory === "cz" ||
        territory === "pt" || territory === "au" || territory === "ua" || isMobilityTerritory(territory)
        ? text("\nSeuls les trajets directs de cette ligne sont calculés; les correspondances ne sont pas vérifiées.",
          "\nOnly direct journeys on this route are calculated; transfers are not checked.")
        : ""
      : text("\nTrajets directs ou avec 1 correspondance publiée, dans la même source officielle. Tous modes à l’arrivée; autres réseaux et marche non calculés. Horaires vérifiés après sélection.",
        "\nDirect journeys or 1 published transfer within the same official source. Any arrival mode; other networks and walking not calculated. Times checked after selection.")) +
      (index?.connections?.limited ? text("\nListe partielle : limite de lignes atteinte.", "\nPartial list: route limit reached.") : "") +
      (index?.connectionsUnavailable && !line?.selection ? text("\nRecherche des correspondances indisponible ou trop volumineuse : seuls les trajets directs sont proposés.",
        "\nTransfer search unavailable or too large: only direct journeys are offered.") : "") : "";
    const regionalNote = region && (stage === "networks" || stage === "lines")
      ? region.territory === "ie"
        ? text("\nLignes avec au moins un arrêt dans ce comté; horaires ensuite proposés sur toute la ligne. Limites © OpenStreetMap.",
          "\nRoutes with at least one stop in this county; the timetable is then available for the whole route. Boundaries © OpenStreetMap.")
        : text(
          "\nSources publiées pour cette région. Les agrégats peuvent recouvrir les réseaux opérateurs. Choisis une source pour voir ses lignes; les passages seront vérifiés après le choix des arrêts.",
          "\nPublished sources for this region. Aggregates may overlap operator networks. Choose a source to see its routes; departures are checked after stop selection.")
      : "";
    const zoneNote = stage === "counties" ? text(
      "\nComtés de la République d’Irlande uniquement · © OpenStreetMap contributors.",
      "\nRepublic of Ireland counties only · © OpenStreetMap contributors.") : "";
    const countLabel = stage === "lines"
      ? matching.length === 1 ? text("ligne", "route") : text("lignes", "routes")
      : stage === "origins" || stage === "arrivals" ? selectedMode === "metro"
        ? matching.length === 1 ? text("station", "station") : text("stations", "stations")
        : matching.length === 1 ? text("arrêt", "stop") : text("arrêts", "stops")
        : matching.length === 1 ? text("choix", "choice") : text("choix", "choices");
    const pageHint = stage === "lines" && pages > 1
      ? text("\n25 lignes par page · utilise Rechercher ou Suivant pour parcourir les lignes.",
        "\n25 routes per page · use Search or Next to browse routes.") : "";
    const regionListNote = stage === "regions" ? text(
      "\nRégions où une source publie des horaires pour ce mode; les lignes sont vérifiées à l’étape suivante.",
      "\nRegions where a source publishes timetables for this mode; routes are verified in the next step.",
    ) : "";
    const boundaryAttribution = stage === "regions" && territory && supportsAdministrativeRegionBrowsing(territory) &&
      typeof service.regionBoundaryAttribution === "function"
      ? `\n${await service.regionBoundaryAttribution(territory)}` : "";
    const voiceChoices = matching.slice(0, 6).map(choice => choice.label);
    const spokenPrompt = stage === "result"
      ? arrival?.viaTransfer
        ? text("Dis l’heure de départ souhaitée, par exemple : partir à 8 h 30. Pour la correspondance, tu peux aussi dire l’heure du second train et l’attente minimale.",
          "Say the desired departure time, for example: leave at 8:30. For a transfer, you can also say the second-train time and minimum wait.")
        : text("Dis l’heure de départ souhaitée, par exemple : partir à 8 h 30.",
          "Say the desired departure time, for example: leave at 8:30.")
      : matching.length
      ? `${titles[stage]}. ${context}. ${text(
        `Dis le nom du choix souhaité, par exemple : ${voiceChoices.join(", ")}.`,
        `Say the name of the choice you want, for example: ${voiceChoices.join(", ")}.`,
      )}`
      : `${titles[stage]}. ${empty}`;
    if (voiceOptions) {
      voiceHandler = async input => {
        if (!live) return false;
        const spokenAction = parseSpokenTransportResultAction(input);
        const timeRequest = stage === "result" ? parseSpokenTransportTimeRequest(input) : null;
        if (timeRequest) {
          if (busy) {
            await voiceOptions.speak(text("La recherche est en cours. Patiente un instant.", "The lookup is running. Please wait."));
            return true;
          }
          if ((timeRequest.kind === "connection" || timeRequest.kind === "wait") && !arrival?.viaTransfer) {
            await voiceOptions.speak(text("Cette recherche n’a pas de correspondance à régler.", "This journey has no transfer to configure."));
            return true;
          }
          if (timeRequest.kind === "wait") {
            if (timeRequest.minutes === null) {
              await voiceOptions.speak(text("Indique une attente minimale entre 0 et 360 minutes.",
                "Say a minimum wait between 0 and 360 minutes."));
              return true;
            }
            timeOptions = { ...timeOptions, minimumWaitSeconds: timeRequest.minutes * 60 };
          } else {
            if (!timeRequest.time) {
              await voiceOptions.speak(text("Je n’ai pas reconnu l’heure. Dis une heure comme 8 h 30.",
                "I couldn’t recognize the time. Say a time such as 8:30."));
              return true;
            }
            const timezone = index?.metadata.timezone || "Europe/Paris";
            const reference = timeRequest.kind === "connection"
              ? timeOptions.departureAfter ?? service.currentTimeSeconds()
              : service.currentTimeSeconds();
            const epoch = localTimeAfter(timeRequest.time, reference, timezone);
            if (epoch === null || epoch === undefined) {
              await voiceOptions.speak(text("Heure invalide. Dis une heure entre 0 h et 23 h 59.",
                "Invalid time. Say a time between 00:00 and 23:59."));
              return true;
            }
            timeOptions = timeRequest.kind === "connection"
              ? { ...timeOptions, connectionAfter: epoch }
              : { ...timeOptions, departureAfter: epoch };
          }
          showPreviousStops = false;
          await run(() => showDepartures());
          if (stage === "result") {
            const confirmation = timeRequest.kind === "wait"
              ? text(`Attente minimale réglée à ${timeRequest.minutes} minutes; horaires recalculés.`,
                `Minimum wait set to ${timeRequest.minutes} minutes; timetables recalculated.`)
              : text(`Recherche recalculée avec ${timeRequest.kind === "connection" ? "le second train" : "un départ"} après ${timeRequest.time}.`,
                `Search recalculated with ${timeRequest.kind === "connection" ? "the second train" : "a departure"} after ${timeRequest.time}.`);
            await voiceOptions.speak(confirmation);
          }
          return true;
        }
        if (stage !== "result" && (spokenAction === "nextPage" || spokenAction === "previousPage")) {
          if (busy) {
            await voiceOptions.speak(text("La recherche est en cours. Patiente un instant.", "The lookup is running. Please wait."));
            return true;
          }
          const count = choices().filter(choice =>
            normalizeTransitText(`${choice.label} ${choice.description ?? ""}`).includes(normalizeTransitText(filter))).length;
          const pages = Math.max(1, Math.ceil(count / 25));
          const nextPage = page + (spokenAction === "nextPage" ? 1 : -1);
          if (nextPage < 0 || nextPage >= pages) {
            await voiceOptions.speak(nextPage < 0
              ? text("Tu es déjà sur la première page.", "You are already on the first page.")
              : text("Tu es déjà sur la dernière page.", "You are already on the last page."));
            return true;
          }
          busy = true;
          page = nextPage;
          await run(render);
          return true;
        }
        if (stage !== "result" && spokenAction === "return") {
          if (busy) {
            await voiceOptions.speak(text("La recherche est en cours. Patiente un instant.", "The lookup is running. Please wait."));
            return true;
          }
          busy = true;
          await run(goBack);
          return true;
        }
        const action = stage === "result" &&
          (spokenAction === "refresh" || spokenAction === "return" || spokenAction === "more" ||
            spokenAction === "stops" || spokenAction === "modify" || spokenAction === "favorite" ||
            spokenAction === "cancel")
          ? spokenAction : spokenAction === "cancel" ? "cancel" : null;
        if (action) {
          if (busy) {
            await voiceOptions.speak(text("La recherche est en cours. Patiente un instant.", "The lookup is running. Please wait."));
            return true;
          }
          busy = true;
          if (action === "cancel") {
            collector.stop("cancelled");
            await voiceOptions.speak(text("Recherche terminée.", "Search finished."));
            return true;
          }
          await run(async () => {
            if (action === "refresh") { showPreviousStops = false; await showDepartures(); }
            else if (action === "return") { showPreviousStops = false; await showReturn(); }
            else if (action === "more") { expanded = !expanded; await showDepartures(false); }
            else if (action === "stops") { showPreviousStops = !showPreviousStops; await showDepartures(false); }
            else if (action === "modify") { resumeFavorite = undefined; showPreviousStops = false; await loadOrigins(); }
            else if (action === "favorite") {
              const favorite = favoriteForCurrentJourney();
              if (!favorite) return;
              const result = await bestEffortPreference(preferencesStore.toggleFavorite(message.author.id, favorite),
                { ok: false, saved: false });
              favoriteNotice = result.ok
                ? text(result.saved ? "Trajet ajouté aux favoris." : "Trajet retiré des favoris.",
                  result.saved ? "Journey saved to favorites." : "Journey removed from favorites.")
                : text("Les favoris ne peuvent pas être enregistrés pour le moment.",
                  "Favorites cannot be saved right now.");
              await showDepartures(false);
            }
          });
          return true;
        }
        const value = stage === "result" ? null : matchSpokenTransportChoice(input, matching);
        if (value !== null) {
          if (busy) {
            await voiceOptions.speak(text("La recherche est en cours. Patiente un instant.", "The lookup is running. Please wait."));
            return true;
          }
          busy = true;
          await run(() => applyChoice(value));
          return true;
        }
        if (looksLikeNewSpokenTransportRequest(input)) {
          voiceSessions.delete(sessionKey);
          return false;
        }
        await voiceOptions.speak(`${text("Je n’ai pas reconnu ce choix.", "I didn’t recognize that choice.")} ${spokenPrompt}`);
        return true;
      };
      voiceSessions.set(sessionKey, voiceHandler);
    }
    const choiceSummary = stage === "territory"
      ? pages > 1 ? `${page + 1}/${pages}` : ""
      : `${matching.length} ${countLabel} · ${page + 1}/${pages}`;
    await edit(`**${titles[stage]}**${context ? `\n${context}` : ""}${choiceSummary ? `\n${choiceSummary}` : ""}${matching.length ? "" : `\n${empty}`}${pageHint}${filter ? `\n${text("Filtre", "Filter")} : ${filter}` : ""}${regionListNote}${boundaryAttribution}${note}${regionalNote}${zoneNote}${stage === "lines" ? listingNote : ""}${(stage === "origins" || stage === "arrivals") && serviceNote ? `\n${serviceNote}` : ""}${stage === "cities" && (isMobilityTerritory(territory) || territory === "ie" || territory === "lu" || territory === "ch" || territory === "no" || territory === "is" || territory === "sg" || territory === "lv" || territory === "cz" || territory === "pt" || territory === "au" || territory === "ua") ? "\n© OpenStreetMap contributors · openstreetmap.org/copyright" : ""}`,
      rows, undefined, voiceOptions ? spokenPrompt : undefined);
  }

  async function loadModeChoices() {
    availableModes = typeof service.availableModes === "function"
      ? await service.availableModes(territory!)
      : Object.keys(MODE_NAMES) as TransitMode[];
    if (!availableModes.length) {
      stage = "error";
      await edit(text("Aucun mode de transport n’est confirmé dans le flux officiel actuellement disponible.",
        "No transport mode is confirmed in the currently available official feed."),
      [new ActionRowBuilder<ButtonBuilder>().addComponents(
        button("retry", text("Réessayer", "Retry")), iconButton("favorites", "⭐"),
        button("cancel", text("Annuler", "Cancel")))]);
      return false;
    }
    return true;
  }

  async function run(work: () => Promise<void>) {
    if (!live) return;
    busy = true;
    const current = ++sequence;
    try {
      if (authorize) {
        let permitted = false;
        try { permitted = await authorize(); } catch { /* Authorization failures are closed, not provider failures. */ }
        if (!permitted) { collector.stop("denied"); return; }
      }
      if (!live || current !== sequence) return;
      const deadline = territory === "ie" || territory === "lu" || territory === "ch" || territory === "no" ||
        territory === "is" || territory === "sg" || territory === "lv" || territory === "cz" ||
        territory === "pt" || territory === "au" || territory === "ua" || isMobilityTerritory(territory)
        ? Math.max(lookupTimeoutMs, 90_000) : lookupTimeoutMs;
      await transportDeadline(work(), deadline);
    } catch (error) {
      if (!live || current !== sequence) return;
      const failedStage = stage;
      stage = "error";
      logger.warn({ err: error, mode: selectedMode, cityId: city?.id, stage: failedStage, territory, regionCode: region?.code },
        "Transport menu lookup failed");
      if (error instanceof Error && error.message === "Transport lookup timed out") {
        collector.stop("timeout");
        return;
      }
      await edit(error instanceof TransportDataError ? `${network?.title ?? city?.label ?? ""}\n${error.message}` :
        text("La recherche n’a pas abouti à temps ou une source est indisponible. Tu peux réessayer; aucune ligne ne sera inventée.",
         "The lookup timed out or a source is unavailable. You can retry; routes will not be invented."),
      [new ActionRowBuilder<ButtonBuilder>().addComponents(button("retry", text("Réessayer", "Retry")),
          button(region?.territory === "ie" || territory === "fr" ? "zones" : "city",
            region?.territory === "ie" || territory === "fr"
              ? text("Changer de zone", "Change area") : text("Changer de commune", "Change city")),
          iconButton("favorites", "⭐"),
         button("cancel", text("Annuler", "Cancel")))]);
    } finally { if (current === sequence) busy = false; }
  }

  async function loadCities() {
    if (!live) return;
    if (territory === "ie" && selectedMode && (!place || irelandCountyFromSearch(place))) {
      const warmup = service.prewarmRegionIndex?.("ie", selectedMode);
      if (warmup) void warmup.catch(error =>
        logger.warn({ err: error, mode: selectedMode }, "Ireland route index prewarm failed"));
    }
    line = undefined; index = undefined; origin = undefined; arrival = undefined; city = undefined; network = undefined; region = undefined;
    province = "";
    if (!place) { await cityInput(); return; }
    if (typeof service.region === "function" && (stage === "regions" || territory === "fr" || territory === "ie")) {
      const scope = await service.region(place, territory);
      if (!live) return;
      if (scope) {
        region = scope;
        province = scope.parentName ?? "";
        if (!selectedMode) { stage = "mode"; await render(); return; }
        await loadNetworks(); return;
      }
    }
    await edit(territory && isMobilityTerritory(territory)
      ? text("Recherche de lieux, adresses et arrêts…", "Looking up places, addresses and stops…")
      : selectedMode === "rail" && territory === "fr" ? text("Recherche des gares…", "Looking up stations…")
      : text("Recherche des communes…", "Looking up cities…"));
    cities = await service.cities(place, territory, selectedMode);
    if (!direction && !/(?:\s+|\s*\()(\d{2,5}|2[ab])\)?$/i.test(place) &&
      !cities.some((candidate) => normalizeCityName(candidate.name) === normalizeCityName(place))) {
      const journey = await resolveBusJourney(place, async (name) => {
        const candidates = name === place ? cities : await service.cities(name, territory, selectedMode);
        return candidates.find((candidate) => normalizeCityName(candidate.name) === normalizeCityName(name))?.name ?? null;
      });
      if (journey.direction) {
        place = journey.place;
        direction = journey.direction;
        cities = await service.cities(place, territory, selectedMode);
      }
    }
    if (!live) return;
    if (resumeFavorite) {
      const favorite = resumeFavorite;
      city = cities.find(candidate => candidate.id === favorite.cityId);
      if (!city) {
        stage = "error";
        await edit(text("Le lieu exact de ce favori n’est plus disponible. Relance une recherche pour choisir un autre lieu.",
          "The exact location for this favorite is no longer available. Start a new search to choose another place."));
        return;
      }
      await afterCity();
      return;
    }
    if (!cities.length) {
      await cityInput();
      await prompt.edit({ content: selectedMode === "rail" && territory === "fr"
        ? text(`Aucune gare trouvée dans le référentiel voyageurs pour « ${place} ». Cela ne confirme pas une absence de trains. Essaie une ville ou une gare voisine.`,
          `No passenger-reference station found for “${place}”. This does not establish that there are no trains. Try a nearby city or station.`)
        : territory && isMobilityTerritory(territory)
          ? text(`Aucune ville, adresse ou arrêt trouvé pour « ${place} » dans ${territoryLabel(territory, "fr")}. Vérifie l’orthographe.`,
            `No town, address or stop found for “${place}” in ${territoryLabel(territory, "en")}. Check the spelling.`)
          : text(`Je ne trouve pas de commune pour « ${place} ». Indique une ville, un département ou un code postal.`,
            `No city found for “${place}”. Enter a city, department or postal code.`) });
      return;
    }
    filter = ""; page = 0;
    const queryName = normalizeCityName(place);
    const solePrefixSuggestion = cities.length === 1 && queryName.length >= 3 &&
      normalizeCityName(cities[0]!.name).startsWith(queryName) &&
      normalizeCityName(cities[0]!.name) !== queryName;
    if (cities.length === 1 && !solePrefixSuggestion) { city = cities[0]; await afterCity(); }
    else { stage = "cities"; await render(); }
  }

  async function afterCity() {
    if (territory === "qc" || territory === "en" || territory === "ie" || territory === "lu" ||
      territory === "ch" || territory === "no" || territory === "is" || territory === "sg" ||
      territory === "lv" || territory === "cz" || territory === "pt" || territory === "au" || territory === "ua" ||
      isMobilityTerritory(territory)) await loadNetworks();
    else await loadLines();
  }

  async function loadNetworks() {
    if (!live || (!city && !region) || !selectedMode) return;
    network = undefined; line = undefined; index = undefined; origin = undefined; arrival = undefined;
    await edit(region ? `${region.name} · ${text("Recherche des réseaux…", "Looking up networks…")}`
      : territory && isMobilityTerritory(territory)
        ? text(`Recherche des flux ouverts en ${territoryLabel(territory, "fr")}…`,
          `Looking up open feeds in ${territoryLabel(territory, "en")}…`)
      : territory === "en" ? text("Recherche des réseaux anglais…", "Looking up English networks…")
        : territory === "ie" || territory === "lu" || territory === "ch" || territory === "no" ||
          territory === "is" || territory === "sg" || territory === "lv" || territory === "cz" ||
          territory === "pt" || territory === "au" || territory === "ua"
        ? text(`Recherche des réseaux officiels en ${territoryLabel(territory, "fr")}…`,
          `Looking up official networks in ${territoryLabel(territory, "en")}…`)
        : text("Recherche des réseaux québécois…", "Looking up Québec networks…"));
    networks = region ? await service.regionNetworks(region, selectedMode) : await service.networks(city!, selectedMode);
    if (!live) return;
    if (!networks.length && region?.territory === "ie") {
      stage = "error";
      await edit(`**${region.name}**\n${text(
        `Aucune source irlandaise ne publie le mode ${modeName(selectedMode, territory)} pour cette zone.`,
        `No Irish source publishes ${modeName(selectedMode, territory)} for this area.`,
      )}`,
      [new ActionRowBuilder<ButtonBuilder>().addComponents(
        button("back", text("Changer de mode", "Change mode")),
        button("zones", text("Changer de zone", "Change area")),
        button("cancel", text("Annuler", "Cancel")),
      )]);
      return;
    }
    if (resumeFavorite?.networkId) {
      const favorite = resumeFavorite;
      const exactNetwork = networks.find(candidate => candidate.id === favorite.networkId);
      if (!exactNetwork) {
        stage = "error";
        await edit(text("Le réseau exact de ce favori n’est plus disponible. Relance une recherche pour choisir un autre réseau.",
          "The exact network for this favorite is no longer available. Start a new search to choose another network."));
        return;
      }
      await selectNetwork(exactNetwork);
      return;
    }
    if ((isMobilityTerritory(territory) ||
      ["en", "ie", "lu", "ch", "no", "is", "sg", "lv", "cz", "pt", "au", "ua"].includes(territory ?? "")) &&
      networks.length === 1) { await selectNetwork(networks[0]!); return; }
    filter = ""; page = 0; stage = "networks";
    await render();
  }

  async function selectNetwork(value: CatalogDataset) {
    network = value;
    if (value.resources.length) { await loadLines(); return; }
    stage = "error";
    await edit(`**${value.title}**\n${(value.limitations ?? []).join("\n")}`,
      [new ActionRowBuilder<ButtonBuilder>().addComponents(
        button("networks", text("Autre réseau", "Other network")),
        ...sourceButton({ name: value.title, url: value.page_url }, language).flatMap(row => row.components),
        button("cancel", text("Fermer", "Close")))]);
  }

  async function loadLines() {
    if (!live || (!city && !region) || !selectedMode) return;
    line = undefined; index = undefined; origin = undefined; arrival = undefined;
    serviceNote = "";
    const location = region?.name ?? city!.label;
    const loading = selectedMode === "metro"
      ? text("Recherche des stations de métro…", "Looking up metro stations…")
      : text("Chargement des lignes…", "Loading routes…");
    await edit(`**${location}**${selectedMode === "metro" && lineFilter ? ` · **${modeName(selectedMode, territory)} ${lineFilter}**` : ""}\n${loading}`);
    const result = region && network ? await service.regionLines(network, selectedMode, lineFilter, region)
      : await service.lines(city!, selectedMode, lineFilter, network?.id);
    if (!live) return;
    lines = [...result.lines].sort(compareRouteNumbers);
    logger.info({ cityId: city?.id, regionCode: region?.code, mode: selectedMode, routes: lines.length, unavailable: result.unavailable },
      "Transport routes loaded");
    const listingNotices = new Set<string>();
    if (result.refreshing) listingNotices.add(text("Lignes en cache; actualisation en cours.",
      "Cached lines; refresh in progress."));
    for (const issue of result.issues ?? []) listingNotices.add(issue);
    if (result.centerFallback) listingNotices.add(text("Repère du centre-ville indisponible : recherche autour du point géographique de la commune; liste potentiellement incomplète.",
      "Town-centre reference unavailable: searching around the municipality's geographic point; results may be incomplete."));
    if (result.targeted) listingNotices.add(text("Recherche ciblée sur la ligne demandée; les autres réseaux ne sont pas tous parcourus.",
      "Targeted search for the requested line; not all other networks were searched."));
    else if (result.networkScoped) listingNotices.add(territory === "qc"
      ? text("Seul le réseau sélectionné a été parcouru.", "Only the selected network was searched.")
      : text(`Source : ${lines[0]?.source.name ?? "réseau officiel"}. Liste limitée à ce réseau.`,
        `Source: ${lines[0]?.source.name ?? "official network"}. Results are limited to this network.`));
    listingNote = [...listingNotices].map(note => `\n${note}`).join("").slice(0, 700);
    if (!lines.length) {
      stage = "error";
      const irishSourceUnavailable = territory === "ie" && result.unavailable > 0;
      const unavailableMessage = text("Les sources de ce réseau n’ont pas pu être chargées. Cela ne signifie pas qu’aucune ligne n’existe.",
        "The network sources could not be loaded. This does not mean no routes exist.");
      const details = irishSourceUnavailable ? unavailableMessage
        : result.issues?.length ? result.issues.join("\n") : result.unavailable
          ? unavailableMessage
          : network?.id.startsWith("mobilitydatabase:") ? text(
            "Aucune ligne correspondante n’a été confirmée dans ce flux GTFS. Cela ne confirme pas l’absence de service.",
            "No matching route was confirmed in this GTFS feed. This does not confirm that no service exists.")
          : region ? text("Aucune ligne correspondante n’a été trouvée dans cette source. Essaie une autre source ou retire le filtre de ligne.",
            "No matching route was found in this source. Try another source or clear the route filter.")
            : text("Aucune ligne de ce mode n’a été repérée dans les données ouvertes près du centre de cette commune.",
              "No routes of this mode were found in open data near this city centre.");
      const networkTitle = irishSourceUnavailable ? "" : network ? `\n${network.title}` : "";
      await edit(`${region?.name ?? city!.label}${networkTitle}\n${details}`,
       [new ActionRowBuilder<ButtonBuilder>().addComponents(button("back", text("Changer de mode", "Change mode")),
           button(region?.territory === "ie" || territory === "fr" ? "zones" : "city",
             region?.territory === "ie" || territory === "fr"
               ? text("Changer de zone", "Change area") : text("Changer de commune", "Change city")),
          button("retry", text("Réessayer", "Retry")),
          button("cancel", text("Annuler", "Cancel")))]);
      return;
    }
    if (resumeFavorite) {
      const favorite = resumeFavorite;
      line = lines.find(candidate => candidate.routeId === favorite.routeId &&
        candidate.resource.id === favorite.resourceId);
      if (!line) {
        stage = "error";
        await edit(text("La ligne exacte de ce favori n’est plus publiée dans cette source. Relance une recherche pour choisir une ligne.",
          "The exact route for this favorite is no longer published in this source. Start a new search to choose a route."));
        return;
      }
      await loadOrigins();
      return;
    }
    const matching = lineFilter ? lines.filter((option) => lineMatches(lineFilter, [option.label, option.description, option.routeId])) : [];
    if (matching.length === 1) { line = matching[0]; await loadOrigins(); return; }
    stage = "lines"; filter = lineFilter; page = 0;
    await render();
  }

  async function loadOrigins() {
    if (!live || !line) return;
    await edit(text(`${modeName(line.mode, line.territory)} ${line.label} · Chargement des arrêts…`,
      `${modeName(line.mode, line.territory)} ${line.label} · Loading stops…`));
    index = await service.index(line);
    if (!live) return;
    origins = originOptions(index, line);
    if (typeof service.availableStops === "function") {
      const available = await service.availableStops(line, index, origins, language);
      if (!live) return;
      origins = available.options; serviceNote = available.note;
    }
    if (resumeFavorite) {
      const favorite = resumeFavorite;
      origin = origins.find(group => favorite.originIds.some(id => group.ids.includes(id)));
      if (!origin) {
        stage = "error";
        await edit(text("L’arrêt de départ exact de ce favori n’est plus desservi ou disponible.",
          "The exact departure stop for this favorite is no longer served or available."));
        return;
      }
      await loadArrivals();
      return;
    }
    if (origins.length === 1) {
      origin = origins[0]!;
      await loadArrivals();
      return;
    }
    stage = "origins"; origin = undefined; arrival = undefined; filter = ""; page = 0;
    await render();
  }

  async function loadArrivals() {
    if (!live || !index || !origin) return;
    arrivals = arrivalOptions(index, origin);
    if (line && typeof service.availableStops === "function") {
      const available = await service.availableStops(line, index, arrivals, language);
      if (!live) return;
      arrivals = available.options; serviceNote = available.note;
    }
    if (direction) {
      const wanted = normalizeTransitText(direction);
      arrivals.sort((a, b) => Number(normalizeTransitText(b.label).includes(wanted)) -
        Number(normalizeTransitText(a.label).includes(wanted)));
    }
    if (resumeFavorite) {
      const favorite = resumeFavorite;
      arrival = arrivals.find(group => favorite.arrivalIds.some(id => group.ids.includes(id)) &&
        Boolean(group.viaTransfer) === Boolean(favorite.arrivalViaTransfer));
      if (!arrival) {
        stage = "error";
        await edit(text("L’arrêt d’arrivée exact de ce favori n’est plus desservi ou disponible.",
          "The exact arrival stop for this favorite is no longer served or available."));
        return;
      }
      await showDepartures();
      return;
    }
    stage = "arrivals"; arrival = undefined; filter = ""; page = 0;
    await render();
  }

  async function showDepartures(reload = true) {
    if (!live || !line || !index || !origin || !arrival) return;
    if (reload || !lastResult) {
      await edit(text("Recherche des prochains départs…", "Looking up upcoming departures…"));
      lastResult = await service.departures(line, index, origin, arrival, language, timeOptions);
      expanded = false;
    }
    const result = lastResult;
    if (!live) return;
    stage = "result";
    const favorite = favoriteForCurrentJourney();
    const saved = favorite ? (await bestEffortPreference(preferencesStore.get(message.author.id), null))
      ?.favorites.some(item => item.key === favorite.key) ?? false : false;
    const favoriteButton = favorite ? new ButtonBuilder().setCustomId(`${id}:favorite`).setEmoji("⭐")
      .setLabel(text("Favori", "Favorite")).setStyle(saved ? ButtonStyle.Success : ButtonStyle.Secondary) : undefined;
    const primary = new ActionRowBuilder<ButtonBuilder>().addComponents(
      button("return", text("Retour", "Return journey")),
      button("options", text("Options", "Options"), ButtonStyle.Primary),
      button("refresh", text("Actualiser", "Refresh")),
      ...(favoriteButton ? [favoriteButton] : []));
    const secondary = new ActionRowBuilder<ButtonBuilder>().addComponents(
      ...(result.hasMore ? [button("more", expanded ? text("Réduire les départs", "Show fewer departures")
        : text("Plus de départs", "More departures"))] : []),
      button("cancel", text("Fermer", "Close")));
    const components: Array<ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<StringSelectMenuBuilder>> = [primary, secondary];
    const embed = expanded ? result.expandedEmbed ?? result.embed : result.embed;
    const content = expanded ? result.expandedContent ?? result.content : result.content;
    let cardEmbed = embed && arrival?.viaTransfer && city?.label
      ? { ...embed, description: `${city.label}\n\n${embed.description ?? ""}`.slice(0, 4096) }
      : embed;
    let cardContent = city?.label ? `${city.label}\n${content}` : content;
    if (showPreviousStops) {
      const names = selectedIntermediateStops();
      const title = text("Arrêts intermédiaires", "Intermediate stops");
      const stopText = names === undefined ? text("Le détail des arrêts n’est pas disponible pour ce trajet.",
        "Stop details are unavailable for this journey.")
        : names.length ? names.slice(0, 12).map((name, i) => `${i + 1}. ${name.slice(0, 72)}`).join("\n") +
          (names.length > 12 ? `\n… ${names.length - 12} ${text("autres arrêts", "more stops")}` : "")
        : text("Aucun arrêt intermédiaire publié sur ce trajet.", "No intermediate stops are published for this journey.");
      if (cardEmbed) {
        cardEmbed = { ...cardEmbed, fields: [...(cardEmbed.fields ?? []).slice(0, 24), { name: title, value: stopText.slice(0, 1024), inline: false }] };
      } else cardContent += `\n\n**${title}**\n${stopText}`;
    }
    if (timeOptions.serviceDate || timeOptions.departureAfter || timeOptions.arrivalBefore ||
      timeOptions.maxDurationSeconds !== undefined || timeOptions.connectionAfter ||
      timeOptions.minimumWaitSeconds !== undefined) {
      const timezone = index?.metadata?.timezone || "Europe/Paris";
      const summary = [
        ...(timeOptions.serviceDate ? [text(`Jour : ${displayLocalDate(timeOptions.serviceDate, timezone, language)}`,
          `Day: ${displayLocalDate(timeOptions.serviceDate, timezone, language)}`)] : []),
        ...(timeOptions.departureAfter ? [text(`Départ après ${displayLocalTime(timeOptions.departureAfter, timezone)}`,
          `Depart after ${displayLocalTime(timeOptions.departureAfter, timezone)}`)] : []),
        ...(timeOptions.arrivalBefore ? [text(`Arrivée avant ${displayLocalTime(timeOptions.arrivalBefore, timezone)}`,
          `Arrive before ${displayLocalTime(timeOptions.arrivalBefore, timezone)}`)] : []),
        ...(timeOptions.maxDurationSeconds !== undefined ? [text(`Durée max : ${Math.round(timeOptions.maxDurationSeconds / 60)} min`,
          `Max duration: ${Math.round(timeOptions.maxDurationSeconds / 60)} min`)] : []),
        ...(arrival?.viaTransfer ? [
          timeOptions.connectionAfter
            ? text(`Correspondance après ${displayLocalTime(timeOptions.connectionAfter, timezone)}`,
              `Connection after ${displayLocalTime(timeOptions.connectionAfter, timezone)}`)
            : "",
          timeOptions.minimumWaitSeconds !== undefined
            ? text(`Attente minimale : ${Math.round(timeOptions.minimumWaitSeconds / 60)} min`,
              `Minimum wait: ${Math.round(timeOptions.minimumWaitSeconds / 60)} min`)
            : "",
        ] : []),
      ].filter(Boolean).join(" · ");
      if (cardEmbed) cardEmbed = { ...cardEmbed, fields: [
        ...(cardEmbed.fields ?? []).slice(0, 23),
        { name: text("Options du trajet", "Journey options"), value: summary, inline: false },
      ] };
      else cardContent += `\n\n**${text("Options du trajet", "Journey options")}**\n${summary}`;
    }
    if (favoriteNotice) cardContent = `${favoriteNotice}\n${cardContent}`;
    const voiceInstruction = arrival?.viaTransfer
      ? text("Tu peux dire l’heure de départ souhaitée. Pour la correspondance, dis aussi l’heure du second train ou l’attente minimale.",
        "Say the desired departure time. For a transfer, you can also say the second-train time or minimum wait.")
      : text("Tu peux dire l’heure de départ souhaitée, par exemple : partir à 8 h 30.",
        "Say the desired departure time, for example: leave at 8:30.");
    await edit(cardContent, components, cardEmbed, voiceOptions ? voiceInstruction : undefined);
  }

  function favoriteForCurrentJourney(): TransportFavorite | null {
    if (!territory || !selectedMode || !line || !origin || !arrival || (!city && !region)) return null;
    const identity = [territory, selectedMode, city?.id ?? "", region?.code ?? "", network?.id ?? "",
      line.resource.id, line.routeId, [...origin.ids].sort(), [...arrival.ids].sort(), Boolean(arrival.viaTransfer)];
    const key = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
    return {
      key, territory, mode: selectedMode, place: region?.name ?? city?.name ?? place,
      ...(city ? { cityId: city.id } : {}), ...(region ? { region: region.name } : {}),
      ...(network ? { networkId: network.id } : {}), routeId: line.routeId, resourceId: line.resource.id,
      lineLabel: line.label, originIds: [...origin.ids], originLabel: origin.label,
      arrivalIds: [...arrival.ids], arrivalLabel: arrival.label,
      ...(arrival.viaTransfer ? { arrivalViaTransfer: true } : {}),
    };
  }

  function selectedIntermediateStops(): string[] | undefined {
    if (!index || !line || !origin || !arrival) return undefined;
    const names = (feed: JourneyIndex, visits: Array<{ stopId: string }>) => visits.map(({ stopId }) => {
      const stop = feed.stops.get(stopId);
      return stop?.stationName || stop?.name || stopId;
    }).filter((name, i, all) => i === 0 || name !== all[i - 1]);
    const direct = journeyPairs(index, new Set(origin.ids), new Set(arrival.ids))
      .filter(pair => index!.metadata.trips.get(pair.tripId)?.routeId === line!.routeId);
    const pair = direct[0];
    if (pair) {
      const visits = index.visits.get(pair.tripId) ?? [];
      const from = visits.findIndex(visit => visit.sequence === pair.origin.sequence && origin!.ids.includes(visit.stopId));
      const to = visits.findIndex(visit => visit.sequence === pair.destination.sequence && arrival!.ids.includes(visit.stopId));
      if (from >= 0 && to > from) return names(index, visits.slice(from + 1, to));
    }
    if (!arrival.viaTransfer || !index.connections) return undefined;
    try {
      const path = connectionPaths(index, new Set(origin.ids))
        .find(candidate => arrival!.ids.includes(candidate.second.destination.stopId));
      if (!path) return undefined;
      const firstVisits = index.visits.get(path.first.tripId) ?? [];
      const firstFrom = firstVisits.findIndex(visit => visit.sequence === path.first.origin.sequence &&
        origin!.ids.includes(visit.stopId));
      if (firstFrom < 0) return undefined;
      const firstTo = firstVisits.findIndex(visit => visit.sequence === path.first.destination.sequence);
      const secondVisits = index.connections.network.visits.get(path.second.tripId) ?? [];
      const secondFrom = secondVisits.findIndex(visit => visit.sequence === path.second.origin.sequence);
      const secondTo = secondVisits.findIndex(visit => visit.sequence === path.second.destination.sequence);
      if (firstTo <= firstFrom || secondFrom < 0 || secondTo <= secondFrom) return undefined;
      return [
        ...names(index, firstVisits.slice(firstFrom + 1, firstTo)),
        ...names(index.connections.network, [path.first.destination, path.second.origin]),
        ...names(index.connections.network, secondVisits.slice(secondFrom + 1, secondTo)),
      ].filter((name, i, all) => i === 0 || name !== all[i - 1]);
    } catch { return undefined; }
  }

  async function showReturn() {
    if (!live || !line || !index || !origin || !arrival) return;
    await edit(text("Vérification du trajet retour et de ses quais…", "Checking the return journey and its platforms…"));
    const reverse = await service.reverse(line, index, origin, arrival, language);
    if (!live) return;
    if (!reverse) {
      stage = "error"; lastResult = undefined;
      await edit(`**${arrival.label} → ${origin.label}**\n` +
        text("Aucun trajet retour n’a pu être confirmé entre ces arrêts dans les sources disponibles. Le trajet aller n’est pas réutilisé.",
          "No return journey could be confirmed between these stops in the available sources. Outbound departures are not reused."),
      [new ActionRowBuilder<ButtonBuilder>().addComponents(
        button("refreshReturn", text("Réessayer le retour", "Retry return")),
        button("modify", text("Arrêts", "Stops")),
        button("refresh", text("Voir l’aller", "Show outbound")),
        button("cancel", text("Fermer", "Close")))]);
      return;
    }
    line = reverse.line; index = reverse.index; origin = reverse.origin; arrival = reverse.arrival;
    selectedMode = line.mode;
    if (!lines.some(option => option.routeId === line!.routeId && option.resource.id === line!.resource.id))
      lines = [line, ...lines.filter(option => option.mode === line!.mode)];
    direction = ""; serviceNote = ""; lastResult = undefined;
    await showDepartures();
  }

  async function timeOptionsModal(interaction: MessageComponentInteraction) {
    if (!index || stage !== "result") return;
    const generation = ++modalGeneration, openedAtRevision = revision;
    const modalId = `${id}:modal:${randomUUID()}`;
    const timezone = index.metadata.timezone || "Europe/Paris";
    const input = (customId: string, placeholder: string, maxLength: number, current?: string) => {
      const field = new TextInputBuilder().setCustomId(customId)
        .setStyle(TextInputStyle.Short).setMaxLength(maxLength).setRequired(false).setPlaceholder(placeholder);
      if (current) field.setValue(current);
      return field;
    };
    const openedAtTime = service.currentTimeSeconds();
    const serviceDate = timeOptions.serviceDate ?? localDate(openedAtTime, timezone);
    const fields: LabelBuilder[] = [
      new LabelBuilder().setLabel(text("Jour du trajet (JJ/MM/AAAA)", "Journey date (YYYY-MM-DD)"))
        .setTextInputComponent(input("date", text("JJ/MM/AAAA", "YYYY-MM-DD"), 10, formatDateInput(serviceDate, language))),
      new LabelBuilder().setLabel(text("Départ à partir de (HH:MM)", "Departure after (HH:MM)"))
        .setTextInputComponent(input("departure", "HH:MM", 5,
          timeOptions.departureAfter ? displayLocalTime(timeOptions.departureAfter, timezone) : undefined)),
      new LabelBuilder().setLabel(text("Arriver avant (HH:MM)", "Arrive before (HH:MM)"))
        .setTextInputComponent(input("arrival", "HH:MM", 5,
          timeOptions.arrivalBefore ? displayLocalTime(timeOptions.arrivalBefore, timezone) : undefined)),
    ];
    if (arrival?.viaTransfer) {
      const transferValue = [
        timeOptions.connectionAfter ? displayLocalTime(timeOptions.connectionAfter, timezone) : "",
        timeOptions.minimumWaitSeconds !== undefined ? String(Math.round(timeOptions.minimumWaitSeconds / 60)) : "",
      ].filter(Boolean).join(" / ");
      fields.push(new LabelBuilder().setLabel(text("Correspondance : heure / attente min", "Transfer: time / wait min"))
        .setTextInputComponent(input("transfer", "08:30 / 10", 32, transferValue)));
    } else {
      fields.push(new LabelBuilder().setLabel(text("Durée maximale (min)", "Maximum duration (min)"))
        .setTextInputComponent(input("maxDuration", "45", 4,
          timeOptions.maxDurationSeconds !== undefined ? String(Math.round(timeOptions.maxDurationSeconds / 60)) : undefined)));
    }
    const stopAction = new StringSelectMenuBuilder().setCustomId("stopAction")
      .setPlaceholder(text("Choisir une action", "Choose an action"))
      .addOptions(
        { label: text("Ne rien changer", "No change"), value: "none", default: true },
        { label: text("Afficher les arrêts", "Show stops"), value: "show" },
        { label: text("Masquer les arrêts", "Hide stops"), value: "hide" },
        { label: text("Modifier les arrêts", "Change stops"), value: "modify" },
        { label: text("Changer de ligne", "Change line"), value: "lines" },
        { label: text("Réinitialiser les horaires", "Reset times"), value: "reset" },
      );
    fields.push(new LabelBuilder().setLabel(text("Actions du trajet", "Journey actions"))
      .setStringSelectMenuComponent(stopAction));
    let submitted;
    await interaction.showModal(new ModalBuilder().setCustomId(modalId).setTitle(text("Options du trajet", "Journey options"))
      .addLabelComponents(...fields));
    submitted = await interaction.awaitModalSubmit({ time: 5 * 60_000,
      filter: (event) => event.customId === modalId && event.user.id === message.author.id }).catch(() => null);
    if (!submitted) return;
    if (!live || busy || generation !== modalGeneration || openedAtRevision !== revision) {
      await submitted.reply({ content: text("Ces options ne correspondent plus au menu actuel.", "These options no longer match the current menu."), ephemeral: true });
      return;
    }
    const selectedStopAction = submitted.fields.getStringSelectValues("stopAction")[0] ?? "none";
    if (!["none", "show", "hide", "modify", "lines", "reset"].includes(selectedStopAction)) {
      await submitted.reply({ content: text("Action sur le trajet invalide.", "Invalid journey action."), ephemeral: true });
      return;
    }
    if (selectedStopAction === "reset" || selectedStopAction === "lines") {
      busy = true;
      try { await submitted.deferUpdate(); } catch (error) { busy = false; throw error; }
      timeOptions = {};
      if (selectedStopAction === "lines") {
        resumeFavorite = undefined;
        showPreviousStops = false;
        lineFilter = "";
        await run(() => loadLines());
        return;
      }
      await run(() => showDepartures(true));
      return;
    }
    const submittedAtTime = service.currentTimeSeconds();
    const selectedDate = journeyDateOption(submitted.fields.getTextInputValue("date"), submittedAtTime, timezone);
    if (!selectedDate) {
      await submitted.reply({ content: text("Choisis une date entre aujourd’hui et les 7 prochains jours, au format JJ/MM/AAAA.",
        "Choose a date from today through the next 7 days in YYYY-MM-DD or DD/MM/YYYY format."), ephemeral: true });
      return;
    }
    const departureText = submitted.fields.getTextInputValue("departure").trim();
    const departureAfter = localTimeOption(departureText, selectedDate, timezone);
    if (departureAfter === null) {
      await submitted.reply({ content: text("Heure de départ invalide. Utilise le format HH:MM.", "Invalid departure time. Use HH:MM."), ephemeral: true });
      return;
    }
    const arrivalText = submitted.fields.getTextInputValue("arrival").trim();
    const departureClock = departureText || (selectedDate === localDate(submittedAtTime, timezone)
      ? displayLocalTime(submittedAtTime, timezone) : "00:00");
    const arrivalDate = arrivalText && arrivalText < departureClock ? addDays(selectedDate, 1) : selectedDate;
    const arrivalBefore = localTimeOption(arrivalText, arrivalDate, timezone);
    if (arrivalBefore === null) {
      await submitted.reply({ content: text("Heure limite d’arrivée invalide. Utilise le format HH:MM.",
        "Invalid arrival deadline. Use HH:MM."), ephemeral: true });
      return;
    }
    const maxDurationText = !arrival?.viaTransfer ? submitted.fields.getTextInputValue("maxDuration").trim() : "";
    let maxDurationMinutes: number | undefined;
    if (maxDurationText) {
      const parsedDuration = Number(maxDurationText);
      if (!/^\d{1,3}$/.test(maxDurationText) || !Number.isInteger(parsedDuration) || parsedDuration < 1 || parsedDuration > 720) {
        await submitted.reply({ content: text("La durée maximale doit être un nombre entier entre 1 et 720 minutes.",
          "Maximum duration must be a whole number from 1 to 720 minutes."), ephemeral: true });
        return;
      }
      maxDurationMinutes = parsedDuration;
    }
    const transferText = arrival?.viaTransfer ? submitted.fields.getTextInputValue("transfer") : "";
    const transferOptions = arrival?.viaTransfer ? parseTransferOptions(transferText) : {};
    if (transferOptions === null) {
      await submitted.reply({ content: text("Pour une correspondance, indique l’heure et l’attente sous la forme 08:30 / 10.",
        "For a transfer, enter time and wait as 08:30 / 10."), ephemeral: true });
      return;
    }
    const connectionDate = transferOptions?.connectionTime && transferOptions.connectionTime < departureClock
      ? addDays(selectedDate, 1)
      : selectedDate;
    const connectionAfter = transferOptions?.connectionTime
      ? localTimeOption(transferOptions.connectionTime, connectionDate, timezone)
      : undefined;
    if (connectionAfter === null) {
      await submitted.reply({ content: text("Heure de correspondance invalide. Utilise le format HH:MM.",
        "Invalid connection time. Use HH:MM."), ephemeral: true });
      return;
    }
    const waitMinutes = transferOptions?.waitMinutes;
    if (waitMinutes !== undefined && (!Number.isInteger(waitMinutes) || waitMinutes < 0 || waitMinutes > 360)) {
      await submitted.reply({ content: text("L’attente doit être un nombre entier entre 0 et 360 minutes.",
        "Wait must be a whole number from 0 to 360 minutes."), ephemeral: true });
      return;
    }
    busy = true;
    try { await submitted.deferUpdate(); } catch (error) { busy = false; throw error; }
    const today = localDate(submittedAtTime, timezone);
    const nextTimeOptions: TransportTimeOptions = {
      ...(selectedDate !== today ? { serviceDate: selectedDate } : {}),
      ...(departureAfter !== undefined ? { departureAfter } : {}),
      ...(arrivalBefore !== undefined ? { arrivalBefore } : {}),
      ...(maxDurationMinutes !== undefined ? { maxDurationSeconds: maxDurationMinutes * 60 } : {}),
      ...(connectionAfter !== undefined ? { connectionAfter } : {}),
      ...(waitMinutes !== undefined ? { minimumWaitSeconds: waitMinutes * 60 } : {}),
    };
    const timeOptionsChanged = JSON.stringify(timeOptions) !== JSON.stringify(nextTimeOptions);
    timeOptions = nextTimeOptions;
    if (selectedStopAction === "modify") {
      resumeFavorite = undefined;
      showPreviousStops = false;
      await run(() => loadOrigins());
      return;
    }
    if (selectedStopAction === "show" || selectedStopAction === "hide") {
      showPreviousStops = selectedStopAction === "show";
      await run(() => showDepartures(timeOptionsChanged));
      return;
    }
    await run(() => showDepartures());
  }

  async function modal(interaction: MessageComponentInteraction, action: string) {
    const generation = ++modalGeneration, openedAtRevision = revision;
    const cityEntry = action === "city";
    const zoneEntry = action === "zones" && territory !== "ie";
    const modalId = `${id}:modal:${randomUUID()}`;
    const input = new TextInputBuilder().setCustomId("value").setLabel(zoneEntry
      ? text("Région, province ou zone", "Region, province or area")
      : cityEntry ? (territory === "en"
      ? text("Ville ou localité anglaise", "English town or locality") : territory === "qc"
      ? text("Localité du Québec", "Québec locality") : selectedMode === "rail"
        ? text("Ville, gare, département ou code postal", "City, station, department or postal code")
        : territory && isMobilityTerritory(territory)
          ? text("Ville, adresse ou arrêt", "Town, address or stop")
          : text("Région, commune, département ou code postal", "Region, city, department or postal code"))
      : stage === "cities" ? text("Commune, gare ou code postal", "City, station or postal code")
      : stage === "territory" ? text("Pays ou territoire recherché", "Country or territory to find")
        : text("Numéro ou nom recherché", "Number or name to find"))
      .setStyle(TextInputStyle.Short).setMaxLength(100).setRequired(true);
    if (!cityEntry && filter) input.setValue(filter);
    let submitted;
    try {
      await interaction.showModal(new ModalBuilder().setCustomId(modalId)
        .setTitle(zoneEntry ? text("Rechercher une zone", "Search for an area")
          : cityEntry ? selectedMode === "rail" && territory === "fr" ? text("Départ du train", "Train departure")
           : territory && isMobilityTerritory(territory)
             ? text("Ville, adresse ou arrêt", "Town, address or stop")
             : text("Commune de départ", "Departure city") : text("Rechercher dans la liste", "Search the list"))
        .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input)));
    } catch (error) {
      logger.warn({ err: error, stage, action }, "Transport search modal failed to open");
      if (!interaction.deferred && !interaction.replied) {
        await interaction.reply({ content: text("La recherche ne s’est pas ouverte. Réessaie, ou parcours les choix avec les flèches.",
          "Search did not open. Try again, or browse the choices with the arrows."), ephemeral: true }).catch(() => undefined);
      }
      return;
    }
    submitted = await interaction.awaitModalSubmit({ time: 5 * 60_000,
      filter: (event) => event.customId === modalId && event.user.id === message.author.id }).catch(() => null);
    if (!submitted) return;
    if (!live || busy || generation !== modalGeneration || openedAtRevision !== revision) {
      await submitted.reply({ content: text("Cette recherche ne correspond plus au menu actuel.", "This search no longer matches the current menu."), ephemeral: true });
      return;
    }
    busy = true;
    try { await submitted.deferUpdate(); } catch (error) { busy = false; throw error; }
    if (cityEntry || zoneEntry) {
      place = submitted.fields.getTextInputValue("value").trim(); lineFilter = ""; direction = "";
      province = "";
      await run(loadCities);
    } else {
      filter = submitted.fields.getTextInputValue("value").trim(); page = 0;
      const matches = stage === "lines" && filter
        ? choices().filter(choice => normalizeTransitText(`${choice.label} ${choice.description ?? ""}`)
          .includes(normalizeTransitText(filter))) : [];
      const selectedLine = matches.length === 1 ? lines[Number(matches[0]!.value)] : undefined;
      if (selectedLine) { line = selectedLine; await run(loadOrigins); }
      else await run(render);
    }
  }

  async function goBack() {
    filter = ""; page = 0;
    if (stage === "result") { await loadArrivals(); return; }
    if (stage === "arrivals") { stage = "origins"; origin = undefined; await render(); return; }
    if (stage === "regions") { regions = []; await cityInput(); return; }
    if (stage === "origins") { stage = "lines"; line = undefined; await render(); return; }
    if (stage === "counties") { stage = "provinces"; province = ""; await render(); return; }
    if (stage === "provinces") { await cityInput(); return; }
    if (stage === "lines" && (isMobilityTerritory(territory) || territory === "qc" || territory === "en" || territory === "ie" ||
      territory === "lu" || territory === "ch" || territory === "no" || territory === "is" || territory === "sg" ||
      territory === "lv" || territory === "cz" || territory === "pt" || territory === "au" || territory === "ua" || region)) {
      stage = "networks"; network = undefined; await render(); return;
    }
    if (stage === "networks" && region) {
      region = undefined;
      if (territory === "ie" && province) { stage = "counties"; await render(); }
      else await cityInput();
      return;
    }
    if (stage === "networks" && cities.length === 1) { await cityInput(); return; }
    if (stage === "networks") { stage = "cities"; city = undefined; await render(); return; }
    if (stage === "lines" && cities.length > 1) { stage = "cities"; city = undefined; line = undefined; await render(); return; }
    stage = "mode"; city = undefined; line = undefined; origin = undefined; await render();
  }

  async function interact(interaction: MessageComponentInteraction) {
    if (!interaction.customId.startsWith(`${id}:`)) return;
    if (interaction.user.id !== message.author.id) {
      await interaction.reply({ content: text("Ce menu appartient à la personne qui a lancé la recherche.", "This menu belongs to the person who started the search."), ephemeral: true });
      return;
    }
    if (!live || !validControls.has(interaction.customId)) {
      await interaction.reply({ content: text("Ce choix n’est plus à jour. Utilise le menu actuel.", "This choice is outdated. Use the current menu."), ephemeral: true });
      return;
    }
    const action = interaction.customId.split(":").at(-1)!;
    if (action === "cancel") {
      await interaction.deferUpdate();
      collector.stop("cancelled");
      return;
    }
    if (action === "favorites") {
      await interaction.deferUpdate();
      collector.stop("favorites");
      await handleTransportFavoritesCommand(message, language, prefix, service, preferencesStore, selectedMode);
      return;
    }
    if (busy) {
      await interaction.reply({ content: text("La recherche est en cours. Patiente un instant.", "The lookup is running. Please wait a moment."), ephemeral: true });
      return;
    }
    if (interaction.isButton() && action === "options") { await timeOptionsModal(interaction); return; }
    if (interaction.isButton() && (action === "city" || action === "filter")) { await modal(interaction, action); return; }
    busy = true; // Lock before Discord's asynchronous acknowledgement (double-click race).
    try { await interaction.deferUpdate(); } catch (error) { busy = false; throw error; }
    const selectedAction = action;
    await run(async () => {
      if (action === "prev" || action === "next") { page += action === "next" ? 1 : -1; await render(); return; }
      if (action === "otherTerritories") {
        showingOtherTerritories = !showingOtherTerritories;
        filter = ""; page = 0; await render(); return;
      }
      if (action === "clear") { filter = ""; page = 0; await render(); return; }
      if (action === "restart") {
        resumeFavorite = undefined;
        territory = undefined; network = undefined; city = undefined; region = undefined; line = undefined; index = undefined;
        origin = undefined; arrival = undefined; lastResult = undefined; filter = ""; page = 0;
        showingOtherTerritories = false;
        timeOptions = {};
        showPreviousStops = false;
        place = ""; lineFilter = ""; direction = ""; cities = []; lines = []; networks = []; origins = []; arrivals = [];
        stage = "territory"; await render(); return;
      }
      if (action === "networks" && (isMobilityTerritory(territory) || territory === "qc" || territory === "en" || territory === "ie" ||
        territory === "lu" || territory === "ch" || territory === "no" || territory === "is" || territory === "sg" ||
        territory === "lv" || territory === "cz" || territory === "pt" || territory === "au" || territory === "ua" || region)) { await loadNetworks(); return; }
      if (selectedAction === "more" && stage === "result") {
        expanded = !expanded; await showDepartures(false); return;
      }
      if (selectedAction === "retry") { await loadCities(); return; }
      if (action === "zones" && territory === "ie") {
        province = ""; filter = ""; page = 0; stage = "provinces"; await render(); return;
      }
      if (action === "zones" && territory && (territory === "fr" || supportsAdministrativeRegionBrowsing(territory))) {
        await edit(text("Vérification des zones desservies…", "Checking areas with service…"));
        regions = typeof service.coveredRegions === "function"
          ? await service.coveredRegions(territory, selectedMode ?? "bus")
          : [];
        filter = ""; page = 0;
        if (regions.length) { stage = "regions"; await render(); }
        else await showZonesUnavailable();
        return;
      }
      if (action === "zones") { await showZonesUnavailable(); return; }
      if (selectedAction === "refresh") {
        showPreviousStops = false; await showDepartures(); return;
      }
      if (selectedAction === "return" || selectedAction === "refreshReturn") {
        showPreviousStops = false; await showReturn(); return;
      }
      if (selectedAction === "modify") {
        resumeFavorite = undefined; showPreviousStops = false; await loadOrigins(); return;
      }
      if (selectedAction === "stops") {
        showPreviousStops = !showPreviousStops; await showDepartures(false); return;
      }
      if (selectedAction === "favorite") {
        const favorite = favoriteForCurrentJourney();
        if (!favorite) return;
        const result = await bestEffortPreference(preferencesStore.toggleFavorite(message.author.id, favorite),
          { ok: false, saved: false });
        favoriteNotice = result.ok
          ? text(result.saved ? "Trajet ajouté aux favoris." : "Trajet retiré des favoris.",
            result.saved ? "Journey saved to favorites." : "Journey removed from favorites.")
          : text("Les favoris ne peuvent pas être enregistrés pour le moment.",
            "Favorites cannot be saved right now.");
        await showDepartures(false);
        return;
      }
      if (selectedAction === "back") {
        await goBack();
        return;
      }
      if (!interaction.isStringSelectMenu() || action !== "choose") return;
      await applyChoice(interaction.values[0] ?? "");
    });
  }

  async function applyChoice(value: string) {
    if (!choices().some(choice => choice.value === value)) return;
    if (stage === "territory") {
      territory = value as TransportTerritory;
      province = "";
      preferredTerritory = territory;
      await bestEffortPreference(preferencesStore.setPreferredTerritory(message.author.id, territory), false);
      if (selectedMode) await loadCities(); else { stage = "mode"; if (await loadModeChoices()) await render(); }
    } else if (stage === "mode") {
      if (selectedMode && selectedMode !== value) { lineFilter = ""; direction = ""; }
      selectedMode = value as TransitMode;
      await loadCities();
    } else if (stage === "regions") {
      place = value;
      lineFilter = ""; direction = ""; filter = ""; page = 0;
      region = await service.region?.(place, territory ?? "fr") ?? undefined;
      if (!region) throw new TransportDataError("La limite de cette région n’a pas pu être vérifiée.");
      await loadNetworks();
    } else if (stage === "provinces") {
      province = value;
      filter = ""; page = 0; stage = "counties"; await render();
    } else if (stage === "counties") {
      const county = irelandCountyByCode(value);
      if (!county) throw new TransportDataError("Le comté sélectionné n’est plus disponible.");
      place = county.osmName;
      lineFilter = ""; direction = "";
      region = await service.region?.(county.osmName, "ie") ?? undefined;
      if (!region) throw new TransportDataError("La limite de ce comté n’a pas pu être vérifiée.");
      await loadNetworks();
    } else if (stage === "cities") {
      city = cities[Number(value)]; await afterCity();
    } else if (stage === "networks") {
      await selectNetwork(networks[Number(value)]!);
    } else if (stage === "lines") {
      line = lines[Number(value)]; await loadOrigins();
    } else if (stage === "origins") {
      origin = origins[Number(value)]; await loadArrivals();
    } else if (stage === "arrivals") {
      arrival = arrivals[Number(value)]; await showDepartures();
    }
  }
  collector.on("collect", (interaction) => { void interact(interaction).catch(async (error) => {
    logger.warn({ err: error, action: interaction.customId.split(":").at(-1) }, "Transport menu interaction failed");
    if (!interaction.deferred && !interaction.replied) {
      await interaction.reply({ content: text("Cette action a échoué. Réessaie depuis le menu actuel.",
        "This action failed. Try again from the current menu."), ephemeral: true }).catch(() => undefined);
    }
  }); });
  collector.on("end", (_items, reason) => {
    live = false; sequence++;
    if (voiceHandler && voiceSessions.get(sessionKey) === voiceHandler) voiceSessions.delete(sessionKey);
    // A replacement must not remove the newer session's ownership entry.
    if (active.get(sessionKey) === stop) active.delete(sessionKey);
    if (reason === "favorites" || reason === "cancelled") {
      void prompt.delete?.().catch(() => undefined);
      return;
    }
    const notice = reason === "denied" ? text("Cette recherche n’est plus autorisée.", "This lookup is no longer authorized.")
      : reason === "cancelled" ? text("Recherche terminée.", "Search finished.")
      : reason === "replaced" ? text("Recherche remplacée par une nouvelle demande.", "Search replaced by a new request.")
      : reason === "timeout" ? text(`La recherche a dépassé le délai. Relance \`${prefix}transport\` pour réessayer.`, `The lookup timed out. Run \`${prefix}transport\` to retry.`)
      : text(`Menu expiré. Relance \`${prefix}transport\`.`, `Menu expired. Run \`${prefix}transport\` again.`);
    void prompt.edit({ content: stage === "result" && !lastEmbed ? `${lastContent.slice(0, 1750)}\n${notice}` : notice,
      embeds: stage === "result" && lastEmbed ? [lastEmbed] : [],
      components: [], allowedMentions: { parse: [] } }).catch(() => undefined);
  });
  const stop = () => collector.stop("replaced");
  active.set(sessionKey, stop);
  await run(async () => {
    if (!territory && place && selectedMode && typeof service.inferTerritory === "function")
      territory = await service.inferTerritory(place);
    // Municipality-based shorthand resolution happens once in loadCities.
    if (!territory || !selectedMode) {
      if (territory && !selectedMode) await loadModeChoices();
      if (stage !== "error") await render();
    }
    else await loadCities();
  });
}
