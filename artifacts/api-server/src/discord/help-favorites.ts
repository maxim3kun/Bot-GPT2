import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  type Message,
  type ChatInputCommandInteraction,
} from "discord.js";
import { recordDiagnosticMetadata } from "./ai-observability-store.js";
import { personaHelpTabLabels } from "./persona-help.js";
import type { CommandFavoritesStore } from "./command-favorites-store.js";
import {
  FAVORITE_COMMANDS,
  MAX_FAVORITE_CHOICES,
  t,
  textLang,
  type FavoriteCommand,
  type HelpLanguage,
  type HelpPage,
  type HelpTopic,
} from "./help-context.js";

// ── Nav row ───────────────────────────────────────────────────────────────────

function buildNavRow(page: HelpPage, lang: HelpLanguage, disabled = false): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId("help_prev").setLabel(t("prev", lang)).setStyle(ButtonStyle.Secondary).setDisabled(disabled),
    new ButtonBuilder().setCustomId("help_next").setLabel(t("next", lang)).setStyle(ButtonStyle.Primary).setDisabled(disabled),
  );
}

export const HELP_FAVORITE_MANAGER = "help_favorite_manage";
const HELP_FAVORITE_MANAGE_SELECT = "help_favorite_manage_select";
const HELP_FAVORITES_LIST = "help_favorites_list";
const HELP_FAVORITE_RUN = "help_favorite_run";
export const HELP_PERSONA_BUTTON = "help_personas";
export const HELP_PERSONA_TAB_PREFIX = "help_persona_tab_";
export const HELP_PERSONA_BACK = "help_persona_back";

export type FavoriteCommandRunner = (
  source: Message | ChatInputCommandInteraction,
  command: string,
) => Promise<void>;

export let favoriteCommandRunner: FavoriteCommandRunner | undefined;

export function setFavoriteCommandRunner(runner: FavoriteCommandRunner | undefined): void {
  favoriteCommandRunner = runner;
}

function favoriteCommandLabel(command: FavoriteCommand, prefix: string, lang: HelpLanguage): string {
  const raw = lang === "fr" && command.frenchCommand ? command.frenchCommand : command.command;
  return raw.startsWith("!") ? `${prefix}${raw.slice(1)}` : raw;
}

function favoriteCommandForId(commandId: string, prefix: string, lang: HelpLanguage): string | undefined {
  const command = FAVORITE_COMMANDS.find(item => item.id === commandId);
  if (command) return favoriteCommandLabel(command, prefix, lang);
  if (commandId.startsWith("help:")) return `${prefix}help ${commandId.slice("help:".length)}`;
  return undefined;
}

export function favoriteCommandsForPage(page: HelpPage): FavoriteCommand[] {
  return FAVORITE_COMMANDS.filter(command => command.page === page).slice(0, MAX_FAVORITE_CHOICES);
}

export function favoriteCommandsForTopic(topic: HelpTopic): FavoriteCommand[] {
  return FAVORITE_COMMANDS.filter(command => command.topics.includes(topic)).slice(0, MAX_FAVORITE_CHOICES);
}

function buildFavoriteSelectRow(
  commands: FavoriteCommand[], prefix: string, lang: HelpLanguage, savedIds: string[] = [], disabled = false,
): ActionRowBuilder<StringSelectMenuBuilder> | undefined {
  if (!commands.length) return undefined;
  const fr = textLang(lang) === "fr";
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(HELP_FAVORITE_MANAGE_SELECT)
      .setPlaceholder(fr ? "Ajouter ou retirer une commande" : "Add or remove a command")
      .setDisabled(disabled)
      .addOptions(commands.map(command => ({
        label: favoriteCommandLabel(command, prefix, lang).slice(0, 100),
        value: command.id,
        description: savedIds.includes(command.id)
          ? (fr ? "⭐ Enregistrée · appuie pour retirer" : "⭐ Saved · select to remove")
          : (fr ? "Appuie pour ajouter aux favoris" : "Select to add to favorites"),
      }))),
  );
}

function buildFavoriteButton(disabled = false): ButtonBuilder {
  return new ButtonBuilder().setCustomId(HELP_FAVORITE_MANAGER)
    .setEmoji("⭐").setStyle(ButtonStyle.Secondary).setDisabled(disabled);
}

function buildPersonaHelpButton(disabled = false): ButtonBuilder {
  return new ButtonBuilder().setCustomId(HELP_PERSONA_BUTTON)
    .setEmoji("🤹‍♂️").setStyle(ButtonStyle.Secondary).setDisabled(disabled);
}

function buildFavoriteActionsRow(disabled = false): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(buildFavoriteButton(disabled));
}

export function buildHelpRows(page: HelpPage, lang: HelpLanguage, disabled = false): ActionRowBuilder<ButtonBuilder>[] {
  const row = buildNavRow(page, lang, disabled);
  row.addComponents(buildFavoriteButton(disabled), buildPersonaHelpButton(disabled));
  return [row];
}

export function buildTopicHelpRows(disabled = false): ActionRowBuilder<ButtonBuilder>[] {
  return [buildFavoriteActionsRow(disabled)];
}

function favoriteListMessage(commandIds: string[], prefix: string, lang: HelpLanguage): string {
  const fr = textLang(lang) === "fr";
  if (!commandIds.length) {
    return fr
      ? "Tu n’as pas encore de commande favorite. Appuie sur ⭐ dans l’aide pour en choisir une."
      : "You have no favorite commands yet. Press ⭐ in Help to choose one.";
  }
  const commands = commandIds.map(id => favoriteCommandForId(id, prefix, lang))
    .filter((value): value is string => Boolean(value));
  const heading = fr ? `⭐ Tes commandes favorites (${commands.length})` : `⭐ Your favorite commands (${commands.length})`;
  const hint = fr ? "Appuie sur ⭐ dans l’aide pour les modifier."
    : "Press ⭐ in Help to manage them.";
  return `${heading}\n${commands.map(command => `• \`${command}\``).join("\n")}\n\n${hint}`;
}

async function replyWithFavoriteList(
  interaction: {
    reply: (payload: { content: string; components?: ActionRowBuilder<any>[]; ephemeral: true }) => Promise<unknown>;
    fetchReply?: () => Promise<Message>;
  },
  source: Message | ChatInputCommandInteraction,
  userId: string, prefix: string, lang: HelpLanguage, store: CommandFavoritesStore,
  runner?: FavoriteCommandRunner,
): Promise<void> {
  const commandIds = await store.get(userId);
  const content = commandIds === null
    ? (textLang(lang) === "fr" ? "Tes favoris sont indisponibles pour le moment." : "Your favorites are unavailable right now.")
    : favoriteListMessage(commandIds, prefix, lang);
  const available = (commandIds ?? []).flatMap(id => {
    const command = favoriteCommandForId(id, prefix, lang);
    return command ? [{ label: command.slice(0, 100), value: id }] : [];
  }).slice(0, MAX_FAVORITE_CHOICES);
  const components = runner && available.length
    ? [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(HELP_FAVORITE_RUN)
        .setPlaceholder(textLang(lang) === "fr" ? "Choisis un favori à lancer" : "Choose a favorite to run")
        .addOptions(available),
    )]
    : undefined;
  await interaction.reply({ content, ...(components ? { components } : {}), ephemeral: true });

  if (!runner || !components || !interaction.fetchReply) return;
  const reply = await interaction.fetchReply();
  const collector = reply.createMessageComponentCollector({
    time: 120_000,
    max: 1,
    filter: component => component.customId === HELP_FAVORITE_RUN && component.user.id === userId,
  });
  collector.on("collect", async component => {
    try {
      if (component.user.id !== userId) {
        await component.reply({
          content: t("unauthorized", lang),
          ephemeral: true,
        });
        return;
      }
      if (typeof component.isStringSelectMenu !== "function" || !component.isStringSelectMenu()) return;
      const selectedId = component.values[0] ?? "";
      const latestFavorites = await store.get(userId);
      const command = favoriteCommandForId(selectedId, prefix, lang);
      if (!command || !latestFavorites?.includes(selectedId)) {
        await component.update({
          content: textLang(lang) === "fr" ? "Ce favori n’est plus disponible." : "That favorite is no longer available.",
          components: [],
        });
        return;
      }
      await component.update({
        content: textLang(lang) === "fr" ? `Lancement de \`${command}\`…` : `Running \`${command}\`…`,
        components: [],
      });
      await runner(source, command);
    } catch (error) {
      recordDiagnosticMetadata("help", error);
      if (component.replied || component.deferred) {
        await component.editReply({
          content: textLang(lang) === "fr" ? "Impossible de lancer ce favori pour le moment." : "That favorite could not be run right now.",
          components: [],
        }).catch(() => null);
      } else {
        await component.reply({
          content: textLang(lang) === "fr" ? "Impossible de lancer ce favori pour le moment." : "That favorite could not be run right now.",
          ephemeral: true,
        }).catch(() => null);
      }
    }
  });
}

export async function replyWithFavoriteManager(
  interaction: {
    reply: (payload: { content: string; components?: ActionRowBuilder<any>[]; ephemeral: true }) => Promise<unknown>;
    fetchReply?: () => Promise<Message>;
  },
  source: Message | ChatInputCommandInteraction,
  userId: string, commands: FavoriteCommand[], prefix: string, lang: HelpLanguage,
  store: CommandFavoritesStore, runner?: FavoriteCommandRunner,
): Promise<void> {
  const fr = textLang(lang) === "fr";
  const allowed = new Set(commands.map(command => command.id));
  const buildPanel = async () => {
    const saved = await store.get(userId);
    const components: ActionRowBuilder<any>[] = [];
    const select = buildFavoriteSelectRow(commands, prefix, lang, saved ?? []);
    if (select) components.push(select);
    const hasRunnableFavorite = runner && (saved ?? []).some(id => Boolean(favoriteCommandForId(id, prefix, lang)));
    if (hasRunnableFavorite) {
      components.push(new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(HELP_FAVORITES_LIST)
          .setLabel(fr ? "Lancer un favori" : "Run a favorite")
          .setEmoji("▶️").setStyle(ButtonStyle.Secondary),
      ));
    }
    const content = saved === null
      ? (fr ? "Tes favoris sont indisponibles. Tu peux quand même en ajouter ou en retirer."
        : "Your favorites are unavailable. You can still add or remove one.")
      : fr ? "Sélectionne une commande pour l’ajouter ou la retirer de tes favoris."
        : "Select a command to add or remove it from your favorites.";
    return { content, components };
  };

  await interaction.reply({ ...(await buildPanel()), ephemeral: true });
  if (!interaction.fetchReply) return;
  const reply = await interaction.fetchReply();
  const collector = reply.createMessageComponentCollector({
    time: 120_000,
    filter: component => [HELP_FAVORITE_MANAGE_SELECT, HELP_FAVORITES_LIST].includes(component.customId) &&
      component.user.id === userId,
  });
  collector.on("collect", async component => {
    try {
      if (component.customId === HELP_FAVORITES_LIST) {
        await replyWithFavoriteList(component, source, userId, prefix, lang, store, runner);
        return;
      }
      if (typeof component.isStringSelectMenu !== "function" || !component.isStringSelectMenu()) return;
      const commandId = component.values[0] ?? "";
      const command = allowed.has(commandId) ? favoriteCommandForId(commandId, prefix, lang) : undefined;
      if (!command) {
        await component.update({
          content: fr ? "Cette commande n’est plus disponible dans ce guide." : "That command is no longer available in this guide.",
          components: [],
        });
        return;
      }
      const result = await store.toggle(userId, commandId);
      const content = !result.ok
        ? (fr ? "Impossible d’enregistrer tes favoris pour le moment." : "Your favorites could not be saved right now.")
        : result.limitReached
          ? (fr ? "Tu as atteint la limite de 25 favoris." : "You have reached the 25-favorite limit.")
          : result.saved
            ? (fr ? `\`${command}\` ajouté aux favoris.` : `\`${command}\` added to favorites.`)
            : (fr ? `\`${command}\` retiré des favoris.` : `\`${command}\` removed from favorites.`);
      await component.update({ ...(await buildPanel()), content });
    } catch (error) {
      recordDiagnosticMetadata("help", error);
      if (!component.replied && !component.deferred) {
        await component.reply({
          content: fr ? "Impossible de modifier tes favoris pour le moment." : "Favorites could not be updated right now.",
          ephemeral: true,
        }).catch(() => null);
      }
    }
  });
}

export function buildPersonaHelpRows(
  lang: HelpLanguage, personaPage: number, prefix: string, disabled = false,
): ActionRowBuilder<ButtonBuilder>[] {
  const labels = personaHelpTabLabels(lang);
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      ...labels.map((label, index) => new ButtonBuilder()
        .setCustomId(`${HELP_PERSONA_TAB_PREFIX}${index}`)
        .setLabel(label)
        .setStyle(index === personaPage ? ButtonStyle.Primary : ButtonStyle.Secondary)
        .setDisabled(disabled)),
    ),
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(HELP_PERSONA_BACK)
        .setLabel(textLang(lang) === "fr" ? "Retour à l’aide" : "Back to help")
        .setEmoji("📖")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disabled),
      new ButtonBuilder()
        .setCustomId(HELP_FAVORITE_MANAGER)
        .setEmoji("⭐")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disabled),
    ),
  ];
}
