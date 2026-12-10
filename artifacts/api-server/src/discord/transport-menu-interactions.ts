import type { MessageComponentInteraction } from "discord.js";
import { isMobilityTerritory, supportsAdministrativeRegionBrowsing, type TransportTerritory } from "./transport-provider.js";
import type { TransitMode } from "./transport-query.js";
import { TransportDataError } from "./transport-data-error.js";
import { irelandCountyByCode } from "./ireland-regions.js";
import { bestEffortPreference, type TransportMenuSession } from "./transport-menu-context.js";
import { choices, cityInput, render, showZonesUnavailable } from "./transport-menu-render.js";
import { afterCity, loadArrivals, loadCities, loadModeChoices, loadNetworks, loadOrigins, run,
  selectNetwork } from "./transport-menu-loaders.js";
import { favoriteForCurrentJourney, showDepartures, showReturn } from "./transport-menu-result.js";
import { modal, timeOptionsModal } from "./transport-menu-modals.js";

export async function goBack(s: TransportMenuSession) {
  s.filter = ""; s.page = 0;
  if (s.stage === "result") { await loadArrivals(s); return; }
  if (s.stage === "arrivals") { s.stage = "origins"; s.origin = undefined; await render(s); return; }
  if (s.stage === "regions") { s.regions = []; await cityInput(s); return; }
  if (s.stage === "origins") { s.stage = "lines"; s.line = undefined; await render(s); return; }
  if (s.stage === "counties") { s.stage = "provinces"; s.province = ""; await render(s); return; }
  if (s.stage === "provinces") { await cityInput(s); return; }
  if (s.stage === "lines" && (isMobilityTerritory(s.territory) || s.territory === "qc" || s.territory === "en" || s.territory === "ie" ||
    s.territory === "lu" || s.territory === "ch" || s.territory === "no" || s.territory === "is" || s.territory === "sg" ||
    s.territory === "lv" || s.territory === "cz" || s.territory === "pt" || s.territory === "au" || s.territory === "ua" || s.region)) {
    s.stage = "networks"; s.network = undefined; await render(s); return;
  }
  if (s.stage === "networks" && s.region) {
    s.region = undefined;
    if (s.territory === "ie" && s.province) { s.stage = "counties"; await render(s); }
    else await cityInput(s);
    return;
  }
  if (s.stage === "networks" && s.cities.length === 1) { await cityInput(s); return; }
  if (s.stage === "networks") { s.stage = "cities"; s.city = undefined; await render(s); return; }
  if (s.stage === "lines" && s.cities.length > 1) { s.stage = "cities"; s.city = undefined; s.line = undefined; await render(s); return; }
  s.stage = "mode"; s.city = undefined; s.line = undefined; s.origin = undefined; await render(s);
}

export async function interact(s: TransportMenuSession, interaction: MessageComponentInteraction) {
  if (!interaction.customId.startsWith(`${s.id}:`)) return;
  if (interaction.user.id !== s.message.author.id) {
    await interaction.reply({ content: s.text("Ce menu appartient à la personne qui a lancé la recherche.", "This menu belongs to the person who started the search."), ephemeral: true });
    return;
  }
  if (!s.live || !s.validControls.has(interaction.customId)) {
    await interaction.reply({ content: s.text("Ce choix n’est plus à jour. Utilise le menu actuel.", "This choice is outdated. Use the current menu."), ephemeral: true });
    return;
  }
  const action = interaction.customId.split(":").at(-1)!;
  if (action === "cancel") {
    await interaction.deferUpdate();
    s.collector.stop("cancelled");
    return;
  }
  if (action === "favorites") {
    await interaction.deferUpdate();
    s.collector.stop("favorites");
    await s.openFavorites();
    return;
  }
  if (s.busy) {
    await interaction.reply({ content: s.text("La recherche est en cours. Patiente un instant.", "The lookup is running. Please wait a moment."), ephemeral: true });
    return;
  }
  if (interaction.isButton() && action === "options") { await timeOptionsModal(s, interaction); return; }
  if (interaction.isButton() && (action === "city" || action === "filter")) { await modal(s, interaction, action); return; }
  s.busy = true; // Lock before Discord's asynchronous acknowledgement (double-click race).
  try { await interaction.deferUpdate(); } catch (error) { s.busy = false; throw error; }
  const selectedAction = action;
  await run(s, async () => {
    if (action === "prev" || action === "next") { s.page += action === "next" ? 1 : -1; await render(s); return; }
    if (action === "otherTerritories") {
      s.showingOtherTerritories = !s.showingOtherTerritories;
      s.filter = ""; s.page = 0; await render(s); return;
    }
    if (action === "clear") { s.filter = ""; s.page = 0; await render(s); return; }
    if (action === "restart") {
      s.resumeFavorite = undefined;
      s.territory = undefined; s.network = undefined; s.city = undefined; s.region = undefined; s.line = undefined; s.index = undefined;
      s.origin = undefined; s.arrival = undefined; s.lastResult = undefined; s.filter = ""; s.page = 0;
      s.showingOtherTerritories = false;
      s.timeOptions = {};
      s.showPreviousStops = false;
      s.place = ""; s.lineFilter = ""; s.direction = ""; s.cities = []; s.lines = []; s.networks = []; s.origins = []; s.arrivals = [];
      s.stage = "territory"; await render(s); return;
    }
    if (action === "networks" && (isMobilityTerritory(s.territory) || s.territory === "qc" || s.territory === "en" || s.territory === "ie" ||
      s.territory === "lu" || s.territory === "ch" || s.territory === "no" || s.territory === "is" || s.territory === "sg" ||
      s.territory === "lv" || s.territory === "cz" || s.territory === "pt" || s.territory === "au" || s.territory === "ua" || s.region)) { await loadNetworks(s); return; }
    if (selectedAction === "more" && s.stage === "result") {
      s.expanded = !s.expanded; await showDepartures(s, false); return;
    }
    if (selectedAction === "retry") { await loadCities(s); return; }
    if (action === "zones" && s.territory === "ie") {
      s.province = ""; s.filter = ""; s.page = 0; s.stage = "provinces"; await render(s); return;
    }
    if (action === "zones" && s.territory && (s.territory === "fr" || supportsAdministrativeRegionBrowsing(s.territory))) {
      await s.edit(s.text("Vérification des zones desservies…", "Checking areas with service…"));
      s.regions = typeof s.service.coveredRegions === "function"
        ? await s.service.coveredRegions(s.territory, s.selectedMode ?? "bus")
        : [];
      s.filter = ""; s.page = 0;
      if (s.regions.length) { s.stage = "regions"; await render(s); }
      else await showZonesUnavailable(s);
      return;
    }
    if (action === "zones") { await showZonesUnavailable(s); return; }
    if (selectedAction === "refresh") {
      s.showPreviousStops = false; await showDepartures(s); return;
    }
    if (selectedAction === "return" || selectedAction === "refreshReturn") {
      s.showPreviousStops = false; await showReturn(s); return;
    }
    if (selectedAction === "modify") {
      s.resumeFavorite = undefined; s.showPreviousStops = false; await loadOrigins(s); return;
    }
    if (selectedAction === "stops") {
      s.showPreviousStops = !s.showPreviousStops; await showDepartures(s, false); return;
    }
    if (selectedAction === "favorite") {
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
      return;
    }
    if (selectedAction === "back") {
      await goBack(s);
      return;
    }
    if (!interaction.isStringSelectMenu() || action !== "choose") return;
    await applyChoice(s, interaction.values[0] ?? "");
  });
}

export async function applyChoice(s: TransportMenuSession, value: string) {
  if (!choices(s).some(choice => choice.value === value)) return;
  if (s.stage === "territory") {
    s.territory = value as TransportTerritory;
    s.province = "";
    s.preferredTerritory = s.territory;
    await bestEffortPreference(s.preferencesStore.setPreferredTerritory(s.message.author.id, s.territory), false);
    if (s.selectedMode) await loadCities(s); else { s.stage = "mode"; if (await loadModeChoices(s)) await render(s); }
  } else if (s.stage === "mode") {
    if (s.selectedMode && s.selectedMode !== value) { s.lineFilter = ""; s.direction = ""; }
    s.selectedMode = value as TransitMode;
    await loadCities(s);
  } else if (s.stage === "regions") {
    s.place = value;
    s.lineFilter = ""; s.direction = ""; s.filter = ""; s.page = 0;
    s.region = await s.service.region?.(s.place, s.territory ?? "fr") ?? undefined;
    if (!s.region) throw new TransportDataError("La limite de cette région n’a pas pu être vérifiée.");
    await loadNetworks(s);
  } else if (s.stage === "provinces") {
    s.province = value;
    s.filter = ""; s.page = 0; s.stage = "counties"; await render(s);
  } else if (s.stage === "counties") {
    const county = irelandCountyByCode(value);
    if (!county) throw new TransportDataError("Le comté sélectionné n’est plus disponible.");
    s.place = county.osmName;
    s.lineFilter = ""; s.direction = "";
    s.region = await s.service.region?.(county.osmName, "ie") ?? undefined;
    if (!s.region) throw new TransportDataError("La limite de ce comté n’a pas pu être vérifiée.");
    await loadNetworks(s);
  } else if (s.stage === "cities") {
    s.city = s.cities[Number(value)]; await afterCity(s);
  } else if (s.stage === "networks") {
    await selectNetwork(s, s.networks[Number(value)]!);
  } else if (s.stage === "lines") {
    s.line = s.lines[Number(value)]; await loadOrigins(s);
  } else if (s.stage === "origins") {
    s.origin = s.origins[Number(value)]; await loadArrivals(s);
  } else if (s.stage === "arrivals") {
    s.arrival = s.arrivals[Number(value)]; await showDepartures(s);
  }
}
