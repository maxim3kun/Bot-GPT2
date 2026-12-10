import { randomUUID } from "node:crypto";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder,
  type Message } from "discord.js";
import { logger } from "../lib/logger.js";
import { transportPreferences, type TransportFavorite,
  type TransportPreferencesStore } from "./transport-preferences.js";
import { active, bestEffortPreference, browser, voiceSessions,
  type TransportMenuSession, type TransportSearch,
  type TransportVoiceOptions } from "./transport-menu-context.js";
import { handleTransportFavorites } from "./transport-menu-favorites.js";
import { render } from "./transport-menu-render.js";
import { loadCities, loadModeChoices, run } from "./transport-menu-loaders.js";
import { interact } from "./transport-menu-interactions.js";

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
  const savedPreferences = await bestEffortPreference(preferencesStore.get(message.author.id), null);
  const territory = parsed.territory ?? (service.territories ? undefined : "fr");
  const id = `transport:${randomUUID()}`;
  const prompt = await message.reply({
    content: text("Recherche de transport en cours…", "Starting transport lookup…"),
    allowedMentions: { parse: [] },
  });
  const collector = prompt.createMessageComponentCollector({ time: 5 * 60_000 });
  const s: TransportMenuSession = {
    message, language, prefix, service, lookupTimeoutMs, authorize, preferencesStore, voiceOptions,
    french, text, sessionKey, id, prompt, collector,
    button: (action, label, style = ButtonStyle.Secondary) =>
      new ButtonBuilder().setCustomId(`${id}:${action}`).setLabel(label).setStyle(style),
    iconButton: (action, emoji) =>
      new ButtonBuilder().setCustomId(`${id}:${action}`).setEmoji(emoji).setStyle(ButtonStyle.Secondary),
    edit: async (content, components, embed, spokenText) => {
      if (!s.live) return;
      s.revision++;
      // A delayed click from the previous list cannot select item 0 in a new list.
      const serialized = JSON.parse(JSON.stringify(components ??
        [new ActionRowBuilder<ButtonBuilder>().addComponents(s.button("cancel", text("Annuler", "Cancel")))])) as
        Array<ReturnType<ActionRowBuilder<ButtonBuilder>["toJSON"]> | ReturnType<ActionRowBuilder<StringSelectMenuBuilder>["toJSON"]>>;
      s.validControls = new Set();
      for (const row of serialized) for (const component of row.components) if ("custom_id" in component && component.custom_id) {
        component.custom_id = `${id}:${s.revision}:${component.custom_id.split(":").at(-1)}`;
        s.validControls.add(component.custom_id);
      }
      s.lastContent = content.slice(0, 1950);
      s.lastEmbed = embed;
      const options = { content: embed ? "" : s.lastContent, embeds: embed ? [embed] : [],
        components: serialized,
        allowedMentions: { parse: [] as const } };
      try { await prompt.edit(options); }
      catch (error) {
        if (!embed || !error || typeof error !== "object" || !("code" in error) || error.code !== 50013) throw error;
        logger.warn("Transport card embedding not permitted; using compact text");
        s.lastEmbed = undefined;
        await prompt.edit({ ...options, content: s.lastContent, embeds: [] });
      }
      const speech = spokenText ?? (s.stage === "error" ? content : undefined);
      if (speech && voiceOptions) await voiceOptions.speak(speech).catch(() => undefined);
    },
    openFavorites: () => handleTransportFavorites(message, language, prefix, service, preferencesStore,
      s.selectedMode, handleTransportSearch),
    place: /^(list|liste|aide|help)$/i.test(parsed.place) ? "" : parsed.place,
    direction: parsed.direction ?? "",
    lineFilter: parsed.line ?? "",
    selectedMode: mode,
    preferredTerritory: savedPreferences?.preferredTerritory,
    resumeFavorite: favoriteToResume,
    territory,
    stage: !territory ? "territory" : mode ? "city" : "mode",
    availableModes: undefined,
    networks: [],
    network: undefined,
    region: undefined,
    regions: [],
    province: "",
    city: undefined,
    cities: [],
    lines: [],
    line: undefined,
    index: undefined,
    origins: [],
    arrivals: [],
    origin: undefined,
    arrival: undefined,
    filter: "",
    page: 0,
    busy: false,
    modalGeneration: 0,
    listingNote: "",
    serviceNote: "",
    live: true,
    sequence: 0,
    lastEmbed: undefined,
    lastResult: undefined,
    timeOptions: {},
    showPreviousStops: false,
    favoriteNotice: "",
    expanded: false,
    showingOtherTerritories: false,
    revision: 0,
    mobilityCoverage: undefined,
    mobilityCoverageLoaded: false,
    validControls: new Set<string>(),
    voiceHandler: undefined,
    lastContent: prompt.content,
  };
  collector.on("collect", (interaction) => { void interact(s, interaction).catch(async (error) => {
    logger.warn({ err: error, action: interaction.customId.split(":").at(-1) }, "Transport menu interaction failed");
    if (!interaction.deferred && !interaction.replied) {
      await interaction.reply({ content: text("Cette action a échoué. Réessaie depuis le menu actuel.",
        "This action failed. Try again from the current menu."), ephemeral: true }).catch(() => undefined);
    }
  }); });
  collector.on("end", (_items, reason) => {
    s.live = false; s.sequence++;
    if (s.voiceHandler && voiceSessions.get(sessionKey) === s.voiceHandler) voiceSessions.delete(sessionKey);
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
    void prompt.edit({ content: s.stage === "result" && !s.lastEmbed ? `${s.lastContent.slice(0, 1750)}\n${notice}` : notice,
      embeds: s.stage === "result" && s.lastEmbed ? [s.lastEmbed] : [],
      components: [], allowedMentions: { parse: [] } }).catch(() => undefined);
  });
  const stop = () => collector.stop("replaced");
  active.set(sessionKey, stop);
  await run(s, async () => {
    if (!s.territory && s.place && s.selectedMode && typeof service.inferTerritory === "function")
      s.territory = await service.inferTerritory(s.place);
    // Municipality-based shorthand resolution happens once in loadCities.
    if (!s.territory || !s.selectedMode) {
      if (s.territory && !s.selectedMode) await loadModeChoices(s);
      if (s.stage !== "error") await render(s);
    }
    else await loadCities(s);
  });
}
