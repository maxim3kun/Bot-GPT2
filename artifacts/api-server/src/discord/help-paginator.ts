import type { Message, ChatInputCommandInteraction } from "discord.js";
import { getPrefix } from "./prefix-store.js";
import { replyToSlash } from "./slash-message-adapter.js";
import { recordDiagnosticMetadata } from "./ai-observability-store.js";
import { buildPersonaHelp, PERSONA_HELP_PAGES } from "./persona-help.js";
import { commandFavorites, type CommandFavoritesStore } from "./command-favorites-store.js";
import {
  HELP_TOTAL_PAGES,
  t,
  type HelpLanguage,
  type HelpPage,
} from "./help-context.js";
import {
  HELP_FAVORITE_MANAGER,
  HELP_PERSONA_BACK,
  HELP_PERSONA_BUTTON,
  HELP_PERSONA_TAB_PREFIX,
  buildHelpRows,
  buildPersonaHelpRows,
  favoriteCommandRunner,
  favoriteCommandsForPage,
  favoriteCommandsForTopic,
  replyWithFavoriteManager,
  type FavoriteCommandRunner,
} from "./help-favorites.js";
import { buildHelpEmbed } from "./help-pages.js";

// ── Interactive paginator ─────────────────────────────────────────────────────

export async function sendHelpPaginator(
  source: Message | ChatInputCommandInteraction,
  lang: HelpLanguage,
  startPage: HelpPage = 1,
  favoritesStore: CommandFavoritesStore = commandFavorites,
  runner: FavoriteCommandRunner | undefined = favoriteCommandRunner,
): Promise<void> {
  const isInteraction = !("author" in source);
  const prefix = await getPrefix(source.guildId ?? "");

  let page: HelpPage = startPage;
  let view: "help" | "persona" = "help";
  let personaPage = 0;
  const currentEmbed = () => view === "help"
    ? buildHelpEmbed(lang, page, prefix)
    : buildPersonaHelp(lang, personaPage, prefix);
  const currentComponents = (disabled = false) => view === "help"
    ? buildHelpRows(page, lang, disabled)
    : buildPersonaHelpRows(lang, personaPage, prefix, disabled);

  const reply = isInteraction
    ? await replyToSlash(source as ChatInputCommandInteraction, { embeds: [currentEmbed()], components: currentComponents() })
    : await (source as Message).reply({ embeds: [currentEmbed()], components: currentComponents() });

  const collector = reply.createMessageComponentCollector({
    time: 120_000,
    filter: (interaction) => [HELP_FAVORITE_MANAGER,
      "help_prev", "help_next", HELP_PERSONA_BUTTON, HELP_PERSONA_BACK].includes(interaction.customId) ||
      interaction.customId.startsWith(HELP_PERSONA_TAB_PREFIX),
  });

  collector.on("collect", async (i) => {
    try {
      if (i.user.id !== (isInteraction ? (source as ChatInputCommandInteraction).user.id : (source as Message).author.id)) {
        await i.reply({ content: t("unauthorized", lang), ephemeral: true });
        return;
      }
      if (i.customId === HELP_FAVORITE_MANAGER) {
        const commands = view === "help" ? favoriteCommandsForPage(page) : favoriteCommandsForTopic("persona");
        await replyWithFavoriteManager(i, source, i.user.id, commands, prefix, lang, favoritesStore, runner);
        return;
      }
      if (view === "help") {
        if (i.customId === HELP_PERSONA_BUTTON) {
          view = "persona";
          personaPage = 0;
        } else if (i.customId === "help_prev") {
          page = (page === 1 ? HELP_TOTAL_PAGES : page - 1) as HelpPage;
        } else if (i.customId === "help_next") {
          page = (page === HELP_TOTAL_PAGES ? 1 : page + 1) as HelpPage;
        }
      } else if (i.customId === HELP_PERSONA_BACK) {
        view = "help";
      } else if (i.customId.startsWith(HELP_PERSONA_TAB_PREFIX)) {
        const next = Number(i.customId.slice(HELP_PERSONA_TAB_PREFIX.length));
        if (Number.isInteger(next) && next >= 0 && next < PERSONA_HELP_PAGES) personaPage = next;
      }
      await i.update({ embeds: [currentEmbed()], components: currentComponents() });
    } catch (error) {
      recordDiagnosticMetadata("help", error);
      if (!i.replied && !i.deferred) {
        await i.reply({ content: t("expired", lang).replaceAll("!help", `${prefix}help`), ephemeral: true }).catch(() => null);
      }
    }
  });

  collector.on("end", async () => {
    try {
      await reply.edit({ components: currentComponents(true) });
    } catch { /* message may have been deleted */ }
  });
}
