import {
  type Message,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
} from "discord.js";
import type { getEffectiveLanguage } from "./effective-language.js";
import { commandDescription, commandSuggestText } from "./command-suggest-i18n.js";
import { COMMANDS, type CommandEntry } from "./command-suggest-catalog.js";

// ── Direct suggestion (for opted-in users) ───────────────────────────────────

export async function showSuggestion(
  message: Message,
  wrongCmd: string,
  prefix: string,
  match: CommandEntry,
  onConfirm: (match: CommandEntry) => Promise<void>,
  language: ReturnType<typeof getEffectiveLanguage>,
): Promise<void> {
  const userId       = message.author.id;
  const correctedCmd = `${prefix}${match.cmd}`;
  const yesId        = `sug_yes_${message.id}`;
  const noId         = `sug_no_${message.id}`;

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(yesId).setLabel(commandSuggestText(language, "yesRun", correctedCmd)).setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(noId).setLabel(commandSuggestText(language, "no")).setStyle(ButtonStyle.Secondary),
  );

  const reply = await message.reply({
    content: commandSuggestText(language, "suggestion", prefix, wrongCmd, match.emoji, correctedCmd, commandDescription(language, match.cmd, match.desc)),
    components: [row],
  });

  const collector = reply.createMessageComponentCollector({
    componentType: ComponentType.Button,
    filter: (i) => i.user.id === userId,
    time: 30_000,
    max: 1,
  });

  collector.on("collect", async (interaction) => {
    await interaction.deferUpdate();
    if (interaction.customId === yesId) {
      await reply.edit({ content: commandSuggestText(language, "running", correctedCmd), components: [] });
      try { await onConfirm(match); } catch {
        await reply.edit({ content: commandSuggestText(language, "runError", correctedCmd), components: [] }).catch(() => null);
      }
    } else {
      await reply.edit({ content: commandSuggestText(language, "thanks"), components: [] });
    }
  });

  collector.on("end", async (col) => {
    if (col.size === 0) await reply.edit({ components: [] }).catch(() => null);
  });
}

// ── No-match fallback: propose !help ─────────────────────────────────────────

export async function showHelpFallback(
  message: Message,
  wrongCmd: string,
  prefix: string,
  onConfirm: (match: CommandEntry) => Promise<void>,
  language: ReturnType<typeof getEffectiveLanguage>,
): Promise<void> {
  const userId  = message.author.id;
  const helpCmd = `${prefix}help`;
  const yesId   = `sughelp_yes_${message.id}`;
  const noId    = `sughelp_no_${message.id}`;

  const helpEntry = COMMANDS.find(c => c.cmd === "help")!;

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(yesId).setLabel(commandSuggestText(language, "yesShowHelp", helpCmd)).setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(noId).setLabel(commandSuggestText(language, "no")).setStyle(ButtonStyle.Secondary),
  );

  const reply = await message.reply({
    content: commandSuggestText(language, "helpFallback", prefix, wrongCmd, helpCmd),
    components: [row],
  });

  const collector = reply.createMessageComponentCollector({
    componentType: ComponentType.Button,
    filter: (i) => i.user.id === userId,
    time: 30_000,
    max: 1,
  });

  collector.on("collect", async (interaction) => {
    await interaction.deferUpdate();
    if (interaction.customId === yesId) {
      await reply.edit({ content: commandSuggestText(language, "runningHelp", helpCmd), components: [] });
      try { await onConfirm(helpEntry); } catch {
        await reply.edit({ content: commandSuggestText(language, "helpError"), components: [] }).catch(() => null);
      }
    } else {
      await reply.edit({ content: commandSuggestText(language, "thanks"), components: [] });
    }
  });

  collector.on("end", async (col) => {
    if (col.size === 0) await reply.edit({ components: [] }).catch(() => null);
  });
}
