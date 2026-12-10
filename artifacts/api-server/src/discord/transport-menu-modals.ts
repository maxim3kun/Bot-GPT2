import { randomUUID } from "node:crypto";
import { ActionRowBuilder, LabelBuilder, ModalBuilder, StringSelectMenuBuilder, TextInputBuilder,
  TextInputStyle, type MessageComponentInteraction } from "discord.js";
import type { TransportTimeOptions } from "./transport-browser.js";
import { isMobilityTerritory } from "./transport-provider.js";
import { normalizeTransitText } from "./transport-query.js";
import { logger } from "../lib/logger.js";
import { addDays, localDate } from "./gtfs-realtime.js";
import { displayLocalTime, formatDateInput, journeyDateOption, localTimeOption, parseTransferOptions,
  type TransportMenuSession } from "./transport-menu-context.js";
import { choices, render } from "./transport-menu-render.js";
import { loadCities, loadLines, loadOrigins, run } from "./transport-menu-loaders.js";
import { showDepartures } from "./transport-menu-result.js";

export async function timeOptionsModal(s: TransportMenuSession, interaction: MessageComponentInteraction) {
  if (!s.index || s.stage !== "result") return;
  const generation = ++s.modalGeneration, openedAtRevision = s.revision;
  const modalId = `${s.id}:modal:${randomUUID()}`;
  const timezone = s.index.metadata.timezone || "Europe/Paris";
  const input = (customId: string, placeholder: string, maxLength: number, current?: string) => {
    const field = new TextInputBuilder().setCustomId(customId)
      .setStyle(TextInputStyle.Short).setMaxLength(maxLength).setRequired(false).setPlaceholder(placeholder);
    if (current) field.setValue(current);
    return field;
  };
  const openedAtTime = s.service.currentTimeSeconds();
  const serviceDate = s.timeOptions.serviceDate ?? localDate(openedAtTime, timezone);
  const fields: LabelBuilder[] = [
    new LabelBuilder().setLabel(s.text("Jour du trajet (JJ/MM/AAAA)", "Journey date (YYYY-MM-DD)"))
      .setTextInputComponent(input("date", s.text("JJ/MM/AAAA", "YYYY-MM-DD"), 10, formatDateInput(serviceDate, s.language))),
    new LabelBuilder().setLabel(s.text("Départ à partir de (HH:MM)", "Departure after (HH:MM)"))
      .setTextInputComponent(input("departure", "HH:MM", 5,
        s.timeOptions.departureAfter ? displayLocalTime(s.timeOptions.departureAfter, timezone) : undefined)),
    new LabelBuilder().setLabel(s.text("Arriver avant (HH:MM)", "Arrive before (HH:MM)"))
      .setTextInputComponent(input("arrival", "HH:MM", 5,
        s.timeOptions.arrivalBefore ? displayLocalTime(s.timeOptions.arrivalBefore, timezone) : undefined)),
  ];
  if (s.arrival?.viaTransfer) {
    const transferValue = [
      s.timeOptions.connectionAfter ? displayLocalTime(s.timeOptions.connectionAfter, timezone) : "",
      s.timeOptions.minimumWaitSeconds !== undefined ? String(Math.round(s.timeOptions.minimumWaitSeconds / 60)) : "",
    ].filter(Boolean).join(" / ");
    fields.push(new LabelBuilder().setLabel(s.text("Correspondance : heure / attente min", "Transfer: time / wait min"))
      .setTextInputComponent(input("transfer", "08:30 / 10", 32, transferValue)));
  } else {
    fields.push(new LabelBuilder().setLabel(s.text("Durée maximale (min)", "Maximum duration (min)"))
      .setTextInputComponent(input("maxDuration", "45", 4,
        s.timeOptions.maxDurationSeconds !== undefined ? String(Math.round(s.timeOptions.maxDurationSeconds / 60)) : undefined)));
  }
  const stopAction = new StringSelectMenuBuilder().setCustomId("stopAction")
    .setPlaceholder(s.text("Choisir une action", "Choose an action"))
    .addOptions(
      { label: s.text("Ne rien changer", "No change"), value: "none", default: true },
      { label: s.text("Afficher les arrêts", "Show stops"), value: "show" },
      { label: s.text("Masquer les arrêts", "Hide stops"), value: "hide" },
      { label: s.text("Modifier les arrêts", "Change stops"), value: "modify" },
      { label: s.text("Changer de ligne", "Change line"), value: "lines" },
      { label: s.text("Réinitialiser les horaires", "Reset times"), value: "reset" },
    );
  fields.push(new LabelBuilder().setLabel(s.text("Actions du trajet", "Journey actions"))
    .setStringSelectMenuComponent(stopAction));
  let submitted;
  await interaction.showModal(new ModalBuilder().setCustomId(modalId).setTitle(s.text("Options du trajet", "Journey options"))
    .addLabelComponents(...fields));
  submitted = await interaction.awaitModalSubmit({ time: 5 * 60_000,
    filter: (event) => event.customId === modalId && event.user.id === s.message.author.id }).catch(() => null);
  if (!submitted) return;
  if (!s.live || s.busy || generation !== s.modalGeneration || openedAtRevision !== s.revision) {
    await submitted.reply({ content: s.text("Ces options ne correspondent plus au menu actuel.", "These options no longer match the current menu."), ephemeral: true });
    return;
  }
  const selectedStopAction = submitted.fields.getStringSelectValues("stopAction")[0] ?? "none";
  if (!["none", "show", "hide", "modify", "lines", "reset"].includes(selectedStopAction)) {
    await submitted.reply({ content: s.text("Action sur le trajet invalide.", "Invalid journey action."), ephemeral: true });
    return;
  }
  if (selectedStopAction === "reset" || selectedStopAction === "lines") {
    s.busy = true;
    try { await submitted.deferUpdate(); } catch (error) { s.busy = false; throw error; }
    s.timeOptions = {};
    if (selectedStopAction === "lines") {
      s.resumeFavorite = undefined;
      s.showPreviousStops = false;
      s.lineFilter = "";
      await run(s, () => loadLines(s));
      return;
    }
    await run(s, () => showDepartures(s, true));
    return;
  }
  const submittedAtTime = s.service.currentTimeSeconds();
  const selectedDate = journeyDateOption(submitted.fields.getTextInputValue("date"), submittedAtTime, timezone);
  if (!selectedDate) {
    await submitted.reply({ content: s.text("Choisis une date entre aujourd’hui et les 7 prochains jours, au format JJ/MM/AAAA.",
      "Choose a date from today through the next 7 days in YYYY-MM-DD or DD/MM/YYYY format."), ephemeral: true });
    return;
  }
  const departureText = submitted.fields.getTextInputValue("departure").trim();
  const departureAfter = localTimeOption(departureText, selectedDate, timezone);
  if (departureAfter === null) {
    await submitted.reply({ content: s.text("Heure de départ invalide. Utilise le format HH:MM.", "Invalid departure time. Use HH:MM."), ephemeral: true });
    return;
  }
  const arrivalText = submitted.fields.getTextInputValue("arrival").trim();
  const departureClock = departureText || (selectedDate === localDate(submittedAtTime, timezone)
    ? displayLocalTime(submittedAtTime, timezone) : "00:00");
  const arrivalDate = arrivalText && arrivalText < departureClock ? addDays(selectedDate, 1) : selectedDate;
  const arrivalBefore = localTimeOption(arrivalText, arrivalDate, timezone);
  if (arrivalBefore === null) {
    await submitted.reply({ content: s.text("Heure limite d’arrivée invalide. Utilise le format HH:MM.",
      "Invalid arrival deadline. Use HH:MM."), ephemeral: true });
    return;
  }
  const maxDurationText = !s.arrival?.viaTransfer ? submitted.fields.getTextInputValue("maxDuration").trim() : "";
  let maxDurationMinutes: number | undefined;
  if (maxDurationText) {
    const parsedDuration = Number(maxDurationText);
    if (!/^\d{1,3}$/.test(maxDurationText) || !Number.isInteger(parsedDuration) || parsedDuration < 1 || parsedDuration > 720) {
      await submitted.reply({ content: s.text("La durée maximale doit être un nombre entier entre 1 et 720 minutes.",
        "Maximum duration must be a whole number from 1 to 720 minutes."), ephemeral: true });
      return;
    }
    maxDurationMinutes = parsedDuration;
  }
  const transferText = s.arrival?.viaTransfer ? submitted.fields.getTextInputValue("transfer") : "";
  const transferOptions = s.arrival?.viaTransfer ? parseTransferOptions(transferText) : {};
  if (transferOptions === null) {
    await submitted.reply({ content: s.text("Pour une correspondance, indique l’heure et l’attente sous la forme 08:30 / 10.",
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
    await submitted.reply({ content: s.text("Heure de correspondance invalide. Utilise le format HH:MM.",
      "Invalid connection time. Use HH:MM."), ephemeral: true });
    return;
  }
  const waitMinutes = transferOptions?.waitMinutes;
  if (waitMinutes !== undefined && (!Number.isInteger(waitMinutes) || waitMinutes < 0 || waitMinutes > 360)) {
    await submitted.reply({ content: s.text("L’attente doit être un nombre entier entre 0 et 360 minutes.",
      "Wait must be a whole number from 0 to 360 minutes."), ephemeral: true });
    return;
  }
  s.busy = true;
  try { await submitted.deferUpdate(); } catch (error) { s.busy = false; throw error; }
  const today = localDate(submittedAtTime, timezone);
  const nextTimeOptions: TransportTimeOptions = {
    ...(selectedDate !== today ? { serviceDate: selectedDate } : {}),
    ...(departureAfter !== undefined ? { departureAfter } : {}),
    ...(arrivalBefore !== undefined ? { arrivalBefore } : {}),
    ...(maxDurationMinutes !== undefined ? { maxDurationSeconds: maxDurationMinutes * 60 } : {}),
    ...(connectionAfter !== undefined ? { connectionAfter } : {}),
    ...(waitMinutes !== undefined ? { minimumWaitSeconds: waitMinutes * 60 } : {}),
  };
  const timeOptionsChanged = JSON.stringify(s.timeOptions) !== JSON.stringify(nextTimeOptions);
  s.timeOptions = nextTimeOptions;
  if (selectedStopAction === "modify") {
    s.resumeFavorite = undefined;
    s.showPreviousStops = false;
    await run(s, () => loadOrigins(s));
    return;
  }
  if (selectedStopAction === "show" || selectedStopAction === "hide") {
    s.showPreviousStops = selectedStopAction === "show";
    await run(s, () => showDepartures(s, timeOptionsChanged));
    return;
  }
  await run(s, () => showDepartures(s));
}

export async function modal(s: TransportMenuSession, interaction: MessageComponentInteraction, action: string) {
  const generation = ++s.modalGeneration, openedAtRevision = s.revision;
  const cityEntry = action === "city";
  const zoneEntry = action === "zones" && s.territory !== "ie";
  const modalId = `${s.id}:modal:${randomUUID()}`;
  const input = new TextInputBuilder().setCustomId("value").setLabel(zoneEntry
    ? s.text("Région, province ou zone", "Region, province or area")
    : cityEntry ? (s.territory === "en"
    ? s.text("Ville ou localité anglaise", "English town or locality") : s.territory === "qc"
    ? s.text("Localité du Québec", "Québec locality") : s.selectedMode === "rail"
      ? s.text("Ville, gare, département ou code postal", "City, station, department or postal code")
      : s.territory && isMobilityTerritory(s.territory)
        ? s.text("Ville, adresse ou arrêt", "Town, address or stop")
        : s.text("Région, commune, département ou code postal", "Region, city, department or postal code"))
    : s.stage === "cities" ? s.text("Commune, gare ou code postal", "City, station or postal code")
    : s.stage === "territory" ? s.text("Pays ou territoire recherché", "Country or territory to find")
      : s.text("Numéro ou nom recherché", "Number or name to find"))
    .setStyle(TextInputStyle.Short).setMaxLength(100).setRequired(true);
  if (!cityEntry && s.filter) input.setValue(s.filter);
  let submitted;
  try {
    await interaction.showModal(new ModalBuilder().setCustomId(modalId)
      .setTitle(zoneEntry ? s.text("Rechercher une zone", "Search for an area")
        : cityEntry ? s.selectedMode === "rail" && s.territory === "fr" ? s.text("Départ du train", "Train departure")
         : s.territory && isMobilityTerritory(s.territory)
           ? s.text("Ville, adresse ou arrêt", "Town, address or stop")
           : s.text("Commune de départ", "Departure city") : s.text("Rechercher dans la liste", "Search the list"))
      .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input)));
  } catch (error) {
    logger.warn({ err: error, stage: s.stage, action }, "Transport search modal failed to open");
    if (!interaction.deferred && !interaction.replied) {
      await interaction.reply({ content: s.text("La recherche ne s’est pas ouverte. Réessaie, ou parcours les choix avec les flèches.",
        "Search did not open. Try again, or browse the choices with the arrows."), ephemeral: true }).catch(() => undefined);
    }
    return;
  }
  submitted = await interaction.awaitModalSubmit({ time: 5 * 60_000,
    filter: (event) => event.customId === modalId && event.user.id === s.message.author.id }).catch(() => null);
  if (!submitted) return;
  if (!s.live || s.busy || generation !== s.modalGeneration || openedAtRevision !== s.revision) {
    await submitted.reply({ content: s.text("Cette recherche ne correspond plus au menu actuel.", "This search no longer matches the current menu."), ephemeral: true });
    return;
  }
  s.busy = true;
  try { await submitted.deferUpdate(); } catch (error) { s.busy = false; throw error; }
  if (cityEntry || zoneEntry) {
    s.place = submitted.fields.getTextInputValue("value").trim(); s.lineFilter = ""; s.direction = "";
    s.province = "";
    await run(s, () => loadCities(s));
  } else {
    s.filter = submitted.fields.getTextInputValue("value").trim(); s.page = 0;
    const matches = s.stage === "lines" && s.filter
      ? choices(s).filter(choice => normalizeTransitText(`${choice.label} ${choice.description ?? ""}`)
        .includes(normalizeTransitText(s.filter))) : [];
    const selectedLine = matches.length === 1 ? s.lines[Number(matches[0]!.value)] : undefined;
    if (selectedLine) { s.line = selectedLine; await run(s, () => loadOrigins(s)); }
    else await run(s, () => render(s));
  }
}
