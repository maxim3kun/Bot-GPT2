import { getPrefix } from "./prefix-store";
import { handleJourneyCommand } from "./transport-dialogue.js";
import { handleWeatherCommand } from "./weather-dialogue.js";
import { handleTransportCommand, handleTransportFavoritesCommand } from "./transport-menu.js";
import { handleCivicCommand, isCivicCommand } from "./civic-command.js";
import { handleGameMessageCommand, isGameMessageCommand } from "./message-game-commands.js";
import { handleDataExportCommand, isDataExportCommand } from "./data-export.js";
import { handleMessageAiCommand } from "./message-ai-commands.js";
import { isMessageAiCommand } from "./message-ai-command-routing.js";
import { handleAdminMessageCommand, isAdminMessageCommand } from "./admin-message-commands.js";
import { handleTranslationCommand, isTranslationCommand } from "./translation-command.js";
import { handleMemeCommand, isMemeCommand } from "./meme-command.js";
import { moduleDependencyForCommand } from "./module-technician.js";
import { moduleFallbackMessage, runModuleWithFallback } from "./module-fallback.js";
import { handleCustomCommandManagement } from "./custom-commands.js";
import { handleServerAdminDmCommand } from "./server-admin-dm.js";
import { openOwnerPanel } from "./owner-panel.js";
import { type PrefixCommandContext } from "./message-handler-context.js";

// Prefixed commands dispatched before the main command switch, in the
// original order: custom commands, owner panel, server admin DM, civic,
// journey, transport favourites, weather, transport, translation, meme, data
// export, technician, and the AI / games / admin message-command modules
// behind their fallbacks. Extracted without behaviour changes.

export async function handlePrefixCommandDispatch(ctx: PrefixCommandContext): Promise<boolean> {
  const { client, client2, openai, answerAiQuestion, message, guildPrefix, responseLang, command, args } = ctx;
  if (command === "custom") {
    await handleCustomCommandManagement(message, args);
    return true;
  }
  if (command === "admin" || command === "panel") {
    await openOwnerPanel(message, client);
    return true;
  }
  if (command === "server" || command === "serveur") {
    await handleServerAdminDmCommand(message, client, args);
    return true;
  }
  if (command && isCivicCommand(command)) {
    await handleCivicCommand(message, command, args, responseLang);
    return true;
  }
  if (command === "trajet" || command === "itineraire") {
    await handleJourneyCommand(message, args, responseLang);
    return true;
  }
  if (command === "favoris" || command === "favorites") {
    await handleTransportFavoritesCommand(message, responseLang, guildPrefix);
    return true;
  }
  if (command === "meteo" || command === "weather") {
    await handleWeatherCommand(message, args, responseLang);
    return true;
  }
  if (command === "bus" || command === "metro" || command === "transport" || command === "transports" || command === "tram" || command === "train") {
    const mode = command === "metro" ? "metro" : command === "tram" ? "tram" : command === "train" ? "rail" : command === "bus" ? "bus" : null;
    await handleTransportCommand(message, args, responseLang, guildPrefix, mode);
    return true;
  }

  if (isTranslationCommand(command)) {
    await handleTranslationCommand(message, command, args, responseLang);
    return true;
  }
  if (isMemeCommand(command)) {
    await handleMemeCommand(message, args, responseLang);
    return true;
  }

  if (isDataExportCommand(command)) {
    await handleDataExportCommand(message, command, args, responseLang, guildPrefix);
    return true;
  }

  if (command === "tech" || command === "technician") {
    await handleAdminMessageCommand(message, command, args, guildPrefix, responseLang);
    return true;
  }

  if (isMessageAiCommand(command)) {
    const handled = await runModuleWithFallback(
      message,
      "ai",
      () => handleMessageAiCommand({
        message,
        command,
        args,
        responseLang,
        guildPrefix,
        openai,
        client,
        client2,
        answerAiQuestion,
      }),
      async () => {
        await message.reply(moduleFallbackMessage("ai", responseLang));
        return true;
      },
      moduleDependencyForCommand(command, args),
    );
    if (handled) return true;
  }

  if (isGameMessageCommand(command)) {
    const handled = await runModuleWithFallback(
      message,
      "games",
      () => handleGameMessageCommand(message, command, args, openai, responseLang, getPrefix(message.guildId)),
      async () => {
        await message.reply(moduleFallbackMessage("games", responseLang));
        return true;
      },
      moduleDependencyForCommand(command, args),
    );
    if (handled) return true;
  }

  if (isAdminMessageCommand(command)) {
    const handled = await runModuleWithFallback(
      message,
      "admin",
      () => handleAdminMessageCommand(message, command, args, guildPrefix, responseLang),
      async () => {
        await message.reply(moduleFallbackMessage("admin", responseLang));
        return true;
      },
    );
    if (handled) return true;
  }
  return false;
}
