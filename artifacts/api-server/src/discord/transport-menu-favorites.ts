import { randomUUID } from "node:crypto";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, type Message } from "discord.js";
import { modeName, type TransportBrowserClient } from "./transport-browser.js";
import { territoryLabel } from "./transport-provider.js";
import type { TransitMode } from "./transport-query.js";
import { logger } from "../lib/logger.js";
import type { TransportFavorite, TransportPreferencesStore } from "./transport-preferences.js";
import { bestEffortPreference, type TransportSearch, type TransportVoiceOptions } from "./transport-menu-context.js";
import { guardComponentInteraction } from "./interaction-error-reply.js";

export type TransportSearchFn = (
  message: Message, parsed: TransportSearch, language: string, prefix?: string,
  service?: TransportBrowserClient, lookupTimeoutMs?: number,
  authorize?: () => Promise<boolean>, preferencesStore?: TransportPreferencesStore,
  favoriteToResume?: TransportFavorite, voiceOptions?: TransportVoiceOptions,
) => Promise<void>;

export async function handleTransportFavorites(
  message: Message, language: string, prefix: string, service: TransportBrowserClient,
  preferencesStore: TransportPreferencesStore, modeFilter: TransitMode | null | undefined,
  search: TransportSearchFn,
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
    await search(message, { place: favorite.place, territory: favorite.territory, mode: favorite.mode },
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
  collector.on("collect", async interaction => guardComponentInteraction(interaction, async () => {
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
      await search(message, { place: favorite.place, territory: favorite.territory, mode: favorite.mode },
        language, prefix, service, 45_000, undefined, preferencesStore, favorite);
    } catch (error) {
      logger.warn({ err: error }, "Could not launch selected transport favorite");
      await prompt.edit({ content: french ? "Ce favori n’a pas pu être ouvert. Relance la commande pour réessayer."
        : "This favorite could not be opened. Run the command again to retry.",
        components: [], allowedMentions: { parse: [] } }).catch(() => undefined);
    }
  }));
  collector.on("end", (_collected, reason) => {
    if (reason === "time") void prompt.edit({
      content: french ? "La sélection des favoris a expiré." : "Favorite selection expired.",
      components: [], allowedMentions: { parse: [] },
    }).catch(() => undefined);
  });
}
