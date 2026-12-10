import {
  ActionRowBuilder,
  ComponentType,
  StringSelectMenuBuilder,
  type Message,
} from "discord.js";
import { logger } from "../lib/logger.js";
import { parsePublicTransportQuery, type PublicTransportQuery } from "./transport-query.js";
import { FranceTransportClient } from "./public-transport-client.js";
import { sourceButton } from "./public-transport-replies.js";
import type { TransportSearchResult } from "./public-transport-types.js";

const franceTransport = new FranceTransportClient();

async function replyWithTransportResult(
  message: Message,
  query: PublicTransportQuery,
  result: TransportSearchResult,
  language: string,
  menuId: string,
): Promise<void> {
  if (result.kind === "answer") {
    await message.reply({
      content: result.content,
      components: sourceButton(result.source, language),
      allowedMentions: { parse: [] },
    });
    return;
  }

  const menu = new StringSelectMenuBuilder()
    .setCustomId(menuId)
    .setPlaceholder(language === "fr" ? "Choisir un arrêt" : "Choose a stop")
    .setMinValues(1)
    .setMaxValues(1)
    .addOptions(result.choices.map((choice) => ({
      label: choice.label,
      value: choice.value,
      description: choice.description,
    })));
  const row = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
  const prompt = await message.reply({
    content: result.content,
    components: [row],
    allowedMentions: { parse: [] },
  });
  const collector = prompt.createMessageComponentCollector({
    componentType: ComponentType.StringSelect,
    time: 60_000,
  });
  collector.on("collect", async (interaction) => {
    if (interaction.user.id !== message.author.id) {
      await interaction.reply({
        content: language === "fr" ? "Seule la personne qui a demandé les horaires peut choisir l’arrêt." : "Only the person who requested the departures can choose the stop.",
        ephemeral: true,
      }).catch(() => undefined);
      return;
    }
    collector.stop("selected");
    await interaction.deferUpdate().catch(() => undefined);
    try {
      const selected = await franceTransport.search(query, language, interaction.values[0]);
      await prompt.edit({
        content: selected.kind === "answer" ? selected.content : result.content,
        components: selected.kind === "answer" ? sourceButton(selected.source, language) : [],
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      logger.warn({ err: error }, "Selected public transport lookup failed");
      await prompt.edit({
        content: language === "fr"
          ? "Je n’arrive pas à récupérer les données de transport pour le moment. Réessaie dans quelques instants."
          : "I can't retrieve transport data right now. Please try again shortly.",
        components: [],
      }).catch(() => undefined);
    }
  });
  collector.on("end", (_collected, reason) => {
    if (reason !== "selected") void prompt.edit({ components: [] }).catch(() => undefined);
  });
}

export async function handlePublicTransportRequest(message: Message, text: string, language: string): Promise<boolean> {
  const query = parsePublicTransportQuery(text);
  if (!query) return false;

  try {
    if (message.channel.isSendable()) await message.channel.sendTyping().catch(() => undefined);
    const result = await franceTransport.search(query, language);
    await replyWithTransportResult(message, query, result, language, "public_transport_stop_choice");
  } catch (error) {
    logger.warn({ err: error }, "Public transport lookup failed");
    await message.reply(language === "fr"
      ? "Je n’arrive pas à récupérer les données de transport pour le moment. Réessaie dans quelques instants."
      : "I can't retrieve transport data right now. Please try again shortly.");
  }
  return true;
}

export async function handleBusCommand(
  message: Message,
  args: string[],
  language: string,
  prefix = "!",
): Promise<void> {
  const { handleTransportCommand } = await import("./transport-menu.js");
  await handleTransportCommand(message, args, language, prefix, "bus");
}
