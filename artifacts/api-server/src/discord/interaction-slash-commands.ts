import { Client, GuildMember, MessageFlags } from "discord.js";
import { logger } from "../lib/logger";
import { getEffectiveLanguage } from "./effective-language.js";
import { createSlashMessageAdapter, replyToSlash } from "./slash-message-adapter.js";
import { moduleForMessageCommand, moduleDependencyForCommand, recordModuleSuccess, getModuleLastFailureAt, reportModuleFailure } from "./module-technician.js";
import { moduleFallbackMessage } from "./module-fallback.js";
import { handleSlashGeneralCommand } from "./interaction-slash-general.js";
import { handleSlashMusicCommand } from "./interaction-slash-music.js";
import { handleSlashCommunityCommand } from "./interaction-slash-community.js";
import { handleSlashCryptoCommand } from "./interaction-slash-crypto.js";
import { handleSlashFunCommand } from "./interaction-slash-fun.js";
import type { InteractionHandlerDeps } from "./interaction-context.js";

// Slash command pipeline: ephemeral-defer rules, member fetch, message
// adapter, then the domain handlers in interaction-slash-*.ts, with module
// success/failure reporting around them. Extracted without behaviour changes.

export function registerSlashCommandHandler(client: Client, deps: InteractionHandlerDeps): void {
  const { openai } = deps;

client.on("interactionCreate", async (interaction) => {
  if (!interaction.isChatInputCommand()) return;
  const commandModule = moduleForMessageCommand(interaction.commandName);
  const failureBefore = getModuleLastFailureAt(commandModule);

  try {
    const casinoSubcommand = interaction.commandName === "casino"
      ? interaction.options.getSubcommand()
      : "";
    const questAction = interaction.commandName === "quest"
      ? interaction.options.getString("action")
      : "";
    const casinoGroup = interaction.commandName === "casino"
      ? interaction.options.getSubcommandGroup(false)
      : null;
    if (interaction.commandName === "crypto"
      || interaction.commandName === "profile"
      || (interaction.commandName === "quest" && ["add", "edit", "improve", "negotiate"].includes(questAction ?? ""))
      || (interaction.commandName === "casino" && (
        ["solde", "quotidien", "defis", "reclamer", "tip"].includes(casinoSubcommand)
        || casinoGroup === "boutique"
        || casinoGroup === "surnom"
      ))) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    } else {
      await interaction.deferReply();
    }
    const responseLang = getEffectiveLanguage(interaction.guildId, interaction.user.id);

    // Fetch full GuildMember for voice-state access
    const member = interaction.member instanceof GuildMember
      ? interaction.member
      : interaction.guild
        ? await interaction.guild.members.fetch(interaction.user.id).catch(() => null)
        : null;

    const fakeMsg = createSlashMessageAdapter(interaction, member);
    const slashCtx = { interaction, fakeMsg, responseLang, openai };
    await handleSlashGeneralCommand(slashCtx)
      || await handleSlashMusicCommand(slashCtx)
      || await handleSlashCommunityCommand(slashCtx)
      || await handleSlashCryptoCommand(slashCtx)
      || await handleSlashFunCommand(slashCtx);
    if (getModuleLastFailureAt(commandModule) === failureBefore) {
      recordModuleSuccess(commandModule, moduleDependencyForCommand(interaction.commandName, []));
    }
  } catch (err) {
    const failedModule = moduleForMessageCommand(interaction.commandName);
    await reportModuleFailure(
      interaction,
      failedModule,
      err,
      moduleDependencyForCommand(interaction.commandName, []),
    );
    logger.error({ err, command: interaction.commandName }, "Slash command error");
    await replyToSlash(interaction, moduleFallbackMessage(
      failedModule, getEffectiveLanguage(interaction.guildId, interaction.user.id), `/${interaction.commandName}`,
    )).catch(() => null);
  }
});
}
