import type { Message } from "discord.js";
import { isBotOwner } from "./owner.js";
import { COMMANDS } from "./command-suggest.js";
import { customCommandStore } from "./custom-command-store.js";
import {
  normalizeCustomCommandName,
  parseAiCustomCommandArgs,
  parseCustomCommandDefinition,
  parseNaturalCustomCommandRequest,
  type BotCustomCommand,
} from "./custom-command-policy.js";

function getBotId(message: Message): string {
  return message.client.user?.id ?? "";
}

export async function handleCustomCommandManagement(message: Message, args: string[]): Promise<void> {
  if (!message.channel.isDMBased() || !isBotOwner(message.author.id)) {
    await message.reply("🔒 La gestion des commandes personnalisées est réservée au propriétaire, en message privé.");
    return;
  }

  const action = args[0]?.toLowerCase();
  const botId = getBotId(message);
  if (!botId) {
    await message.reply("⚠️ Je ne peux pas identifier ce bot pour le moment.");
    return;
  }

  if (!action || action === "help" || action === "aide") {
    await message.reply(
      "🛠️ **Commandes personnalisées**\n" +
      "`!custom create nom | réponse` — créer ou modifier une réponse texte\n" +
      "`!ai command create nom | réponse` — même création via la commande IA\n" +
      "`!custom list` — voir tes commandes\n" +
      "`!custom delete nom` — en supprimer une\n" +
      "Une commande se lance ensuite avec `!nom` dans un serveur ou en MP. Les commandes personnalisées envoient seulement du texte fixe; elles n’exécutent pas de code ni d’actions.",
    );
    return;
  }

  try {
    if (action === "create" || action === "add" || action === "ajouter") {
      const command = parseCustomCommandDefinition(args.slice(1).join(" "));
      if (!command) {
        await message.reply("❓ Format : `!custom create nom | réponse` — nom simple, réponse de 1 à 1 500 caractères.");
        return;
      }
      const builtInNames = new Set(COMMANDS.flatMap((entry) => [entry.cmd, ...(entry.aliases ?? [])]));
      const additionalBuiltIns = new Set([
        "custom", "new", "admin", "panel", "server", "serveur", "meteo", "weather", "transport", "transports", "bus", "metro", "tram", "train",
        "trajet", "itineraire", "favoris", "favorites", "persona", "crypto", "status", "artist", "yttest",
        "welcome", "schedule", "sched", "define", "dict", "qr", "echo", "pokemon", "pokedex", "dex",
      ]);
      if (builtInNames.has(command.name) || additionalBuiltIns.has(command.name)) {
        await message.reply("❌ Ce nom est déjà réservé par une commande intégrée du bot.");
        return;
      }
      const result = await customCommandStore.save(botId, command);
      await message.reply(result === "saved"
        ? `✅ La commande \`!${command.name}\` est enregistrée pour ce bot.`
        : result === "limit"
          ? "⚠️ La limite de 50 commandes est atteinte. Supprime une commande avant d’en créer une autre."
          : "⚠️ Je n’ai rien enregistré : vérifie MongoDB, le chiffrement et la longueur de la réponse.");
      return;
    }

    if (action === "list" || action === "liste") {
      const commands = await customCommandStore.list(botId);
      await message.reply(commands.length
        ? `📋 **Tes commandes personnalisées (${commands.length}/50)**\n${commands.map((command) => `• \`!${command.name}\``).join("\n")}`
        : "📋 Aucune commande personnalisée pour ce bot.");
      return;
    }

    if (action === "delete" || action === "remove" || action === "supprimer") {
      const name = normalizeCustomCommandName(args[1] ?? "");
      if (!name) {
        await message.reply("❓ Utilise `!custom delete nom`.");
        return;
      }
      const removed = await customCommandStore.remove(botId, name);
      await message.reply(removed ? `🗑️ La commande \`!${name}\` a été supprimée.` : `Je n’ai pas trouvé \`!${name}\`.`);
      return;
    }

    await message.reply("❓ Utilise `!custom help` pour voir les commandes disponibles.");
  } catch {
    await message.reply("⚠️ Le stockage est indisponible. Je n’ai pas pu confirmer la modification.");
  }
}

export async function handleAiCustomCommand(message: Message, args: string[]): Promise<boolean> {
  const managementArgs = parseAiCustomCommandArgs(args);
  if (!managementArgs) return false;
  await handleCustomCommandManagement(message, managementArgs);
  return true;
}

export async function handleNaturalCustomCommandRequest(message: Message, text: string): Promise<boolean> {
  const command = parseNaturalCustomCommandRequest(text);
  if (!command) return false;
  await handleCustomCommandManagement(message, ["create", `${command.name} | ${command.response}`]);
  return true;
}

export async function runCustomCommand(message: Message, name: string, botId: string): Promise<boolean> {
  if (!botId) return false;
  try {
    const command: BotCustomCommand | null = await customCommandStore.get(botId, name);
    if (!command) return false;
    await message.reply({ content: command.response, allowedMentions: { parse: [] } });
    return true;
  } catch {
    await message.reply("⚠️ Le stockage des commandes est indisponible. Réessaie plus tard.");
    return true;
  }
}
