import type { Message } from "discord.js";
import type OpenAI from "openai";
import { customStationsCol } from "../lib/db.js";
import { isBotOwner } from "./owner.js";
import { COMMANDS } from "./command-suggest.js";
import { customCommandStore } from "./custom-command-store.js";
import { requestCustomCommandConfirmation, runCustomCommandAction } from "./custom-command-actions.js";
import {
  isReservedCustomCommandName,
  normalizeCustomCommandName,
  parseCustomCommandActionDefinition,
  parseAiCustomCommandArgs,
  parseCustomCommandDefinition,
  parseNaturalCustomCommandRequest,
  type BotCustomCommand,
  type BotCustomCommandInput,
} from "./custom-command-policy.js";
import type { Language } from "./responses.js";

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
      "`!custom create nom | réponse` — créer une commande texte\n" +
      "`!custom create-action nom | action | paramètres` — proposer une action limitée, puis confirmer\n" +
      "`!custom edit nom | réponse` ou `!custom edit-action nom | action | paramètres`\n" +
      "`!custom list`, `!custom enable nom`, `!custom disable nom`, `!custom delete nom`\n\n" +
      "Actions permises : `!custom create-action jeu | minesweeper | easy`, `!custom create-action jeu | connect4`, " +
      "`!custom create-action devine | guessnumber` ou `!custom create-action annonce | announce | texte fixe`. " +
      "Les jeux réutilisent leurs permissions habituelles. Une annonce exige « Gérer le serveur » et une confirmation à chaque exécution. Aucun code libre n’est exécuté.",
    );
    return;
  }

  try {
    if (action === "create" || action === "add" || action === "ajouter" || action === "edit") {
      const command = parseCustomCommandDefinition(args.slice(1).join(" "));
      if (!command) {
        await message.reply(`❓ Format : \`!custom ${action === "edit" ? "edit" : "create"} nom | réponse\` — nom simple, réponse de 1 à 1 500 caractères.`);
        return;
      }
      const existing = await customCommandStore.get(botId, command.name);
      if (action === "edit" && !existing) {
        await message.reply(`Je n’ai pas trouvé la commande \`!${command.name}\` à modifier.`);
        return;
      }
      if (action !== "edit" && existing) {
        await message.reply(`La commande \`!${command.name}\` existe déjà. Utilise \`!custom edit ${command.name} | réponse\`.`);
        return;
      }
      if (await isReservedCommandName(command.name)) {
        await message.reply("❌ Ce nom est déjà réservé par une commande intégrée du bot.");
        return;
      }
      const result = await customCommandStore.save(botId, existing ? { ...command, enabled: existing.enabled } : command);
      await message.reply(result === "saved"
        ? `✅ La commande texte \`!${command.name}\` est enregistrée pour ce bot.`
        : result === "limit"
          ? "⚠️ La limite de 50 commandes est atteinte. Supprime une commande avant d’en créer une autre."
          : "⚠️ Je n’ai rien enregistré : vérifie MongoDB, le chiffrement et la longueur de la réponse.");
      return;
    }

    if (action === "create-action" || action === "edit-action" || action === "action") {
      const parsedCommand = parseCustomCommandActionDefinition(args.slice(1).join(" "));
      if (!parsedCommand || parsedCommand.type !== "action") {
        await message.reply(
          "❓ Format : `!custom create-action nom | action | paramètres`. " +
          "Exemples : `demineur | easy`, `connect4`, `guessnumber`, `announce | texte fixe`.",
        );
        return;
      }
      const existing = await customCommandStore.get(botId, parsedCommand.name);
      if (action === "edit-action" && !existing) {
        await message.reply(`Je n’ai pas trouvé la commande \`!${parsedCommand.name}\` à modifier.`);
        return;
      }
      if (await isReservedCommandName(parsedCommand.name)) {
        await message.reply("❌ Ce nom est déjà réservé par une commande intégrée du bot.");
        return;
      }
      const command = existing ? { ...parsedCommand, enabled: existing.enabled } : parsedCommand;
      const definition = describeCustomCommandAction(command.action);
      await requestCustomCommandConfirmation(
        message,
        `⚠️ **Aperçu de la commande action**\n\nNom : \`!${command.name}\`\nAction : ${definition}` +
          `${existing ? "\n\nCette commande existante sera remplacée." : ""}\n\nConfirme pour l’enregistrer. Aucun code libre ne sera exécuté.`,
        async () => {
          if (!message.channel.isDMBased() || !isBotOwner(message.author.id)) {
            return { ok: false, message: "🔒 La confirmation est réservée au propriétaire dans ce MP. Rien n’a été enregistré." };
          }
          const current = await customCommandStore.get(botId, command.name);
          if (JSON.stringify(current) !== JSON.stringify(existing)) {
            return { ok: false, message: "La commande a changé depuis l’aperçu. Rien n’a été enregistré; recommence pour vérifier la nouvelle définition." };
          }
          const result = await customCommandStore.save(botId, command);
          if (result !== "saved") {
            return {
              ok: false,
              message: result === "limit"
                ? "⚠️ La limite de 50 commandes est atteinte. Rien n’a été enregistré."
                : "⚠️ Le stockage est indisponible. Rien n’a été enregistré.",
            };
          }
          return { ok: true, message: `✅ La commande action \`!${command.name}\` est enregistrée.` };
        },
      );
      return;
    }

    if (action === "list" || action === "liste") {
      const commands = await customCommandStore.list(botId);
      await message.reply(commands.length
        ? `📋 **Tes commandes personnalisées (${commands.length}/50)**\n${commands.map((command) =>
          `${command.enabled ? "✅" : "⏸️"} \`!${command.name}\` — ${command.type === "text" ? "texte" : describeCustomCommandAction(command.action)}`,
        ).join("\n")}`
        : "📋 Aucune commande personnalisée pour ce bot.");
      return;
    }

    if (action === "enable" || action === "disable" || action === "activer" || action === "desactiver") {
      const name = normalizeCustomCommandName(args[1] ?? "");
      if (!name) {
        await message.reply(`❓ Utilise \`!custom ${action} nom\`.`);
        return;
      }
      const enabled = action === "enable" || action === "activer";
      const result = await customCommandStore.setEnabled(botId, name, enabled);
      await message.reply(result === "updated"
        ? `✅ La commande \`!${name}\` est ${enabled ? "activée" : "désactivée"}.`
        : result === "missing" ? `Je n’ai pas trouvé \`!${name}\`.` : "⚠️ Le stockage est indisponible; aucun changement n’est confirmé.");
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
  if (command.type === "action") {
    const action = formatCustomCommandAction(command.action);
    await handleCustomCommandManagement(message, ["create-action", `${command.name} | ${action}`]);
  } else {
    await handleCustomCommandManagement(message, ["create", `${command.name} | ${command.response}`]);
  }
  return true;
}

export async function runCustomCommand(
  message: Message,
  name: string,
  botId: string,
  openai: OpenAI | null = null,
  language: Language = "fr",
): Promise<boolean> {
  if (!botId) return false;
  try {
    const command: BotCustomCommand | null = await customCommandStore.get(botId, name);
    if (!command) return false;
    if (!command.enabled) {
      await message.reply("⏸️ Cette commande personnalisée est désactivée.");
      return true;
    }
    if (command.type === "text") {
      await message.reply({ content: command.response, allowedMentions: { parse: [] } });
      return true;
    }
    await runCustomCommandAction(message, command.action, openai, language, async () => {
      const current = await customCommandStore.get(botId, name);
      return Boolean(current?.enabled && current.type === "action" &&
        JSON.stringify(current.action) === JSON.stringify(command.action));
    });
    return true;
  } catch {
    await message.reply("⚠️ La commande n’a pas pu être exécutée. Le stockage ou l’action est indisponible.");
    return true;
  }
}

async function isReservedCommandName(name: string): Promise<boolean> {
  if (isReservedCustomCommandName(name, COMMANDS.flatMap((entry) => [entry.cmd, ...(entry.aliases ?? [])]))) return true;
  if (!customStationsCol) return false;
  return Boolean(await customStationsCol.findOne({ _id: name }));
}

function describeCustomCommandAction(action: Extract<BotCustomCommandInput, { type: "action" }>["action"]): string {
  if (action.kind === "announcement") return `publier « ${action.content} » après confirmation admin`;
  if (action.game === "minesweeper") return `lancer le démineur (${action.difficulty})`;
  if (action.game === "connect4") return "lancer Puissance 4";
  return "lancer Devine le nombre";
}

function formatCustomCommandAction(action: Extract<BotCustomCommandInput, { type: "action" }>["action"]): string {
  if (action.kind === "announcement") return `announce | ${action.content}`;
  if (action.game === "minesweeper") return `minesweeper | ${action.difficulty}`;
  if (action.game === "connect4") return "connect4";
  return "guessnumber";
}
