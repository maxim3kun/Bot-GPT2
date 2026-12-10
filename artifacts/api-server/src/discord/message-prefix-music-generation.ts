import { EmbedBuilder } from "discord.js";
import { generateMusicTrack, handleSunoBalanceCommand } from "./music-generation-commands.js";
import { commandSuggestText } from "./command-suggest-i18n.js";
import { MUSIC_PROMPT_EXAMPLES } from "./responses.js";
import { moduleFallbackMessage, runModuleWithFallback } from "./module-fallback.js";
import { type PrefixCommandContext } from "./message-handler-context.js";

// Suno AI music generation prefixed commands: !music, !generator and
// !balance. Extracted from the messageCreate command switch without
// behaviour changes.

export async function handleMusicGenerationPrefixCommand(ctx: PrefixCommandContext): Promise<boolean> {
  const { message, guildPrefix, responseLang, command, args } = ctx;
  switch (command) {
    // ── Music — Suno AI ───────────────────────────────────────────────────────
    case "music": {
      const sub = args.shift()?.toLowerCase();

      if (sub === "generator") {
        const prompt = args.join(" ").trim();
        if (!prompt) { await message.reply("❌ Give me a prompt! e.g. `!music generator lo-fi hip hop beats chill`"); return true; }
        if (!process.env["SUNO_API_KEY"]) { await message.reply("❌ Music generation is not configured. Ask a moderator to set it up — use `!mode d'emploi` for instructions."); return true; }
        await runModuleWithFallback(
          message,
          "music",
          () => generateMusicTrack(message, prompt),
          async () => {
            await message.reply(moduleFallbackMessage("music", responseLang));
            return false;
          },
          process.env["SUNO_API_KEY"] ? "suno" : undefined,
        );

      } else if (sub === "prompt") {
        const embed = new EmbedBuilder()
          .setColor(0x5865f2)
          .setTitle("💡 Music Prompt Examples")
          .setDescription("Copy a prompt and use it with `!music generator <prompt>`\n\u200b");
        for (const { category, prompt } of MUSIC_PROMPT_EXAMPLES) embed.addFields({ name: category, value: `\`${prompt}\`` });
        embed.setFooter({ text: "💡 Tip: combine multiple styles for unique results!" });
        await message.reply({ embeds: [embed] });

      } else {
        await message.reply(commandSuggestText(
          responseLang,
          "unknownSubcommand",
          `${guildPrefix}music generator <prompt>`,
          `${guildPrefix}music prompt`,
        ));
      }
      return true;
    }

    // ── !generator music <prompt> — alias for !music generator ───────────────
    case "generator": {
      const genSub = args.shift()?.toLowerCase();
      if (genSub !== "music") {
        await message.reply(commandSuggestText(responseLang, "generatorHint", `${guildPrefix}generator music <prompt>`));
        return true;
      }
      const genPrompt = args.join(" ").trim();
      if (!genPrompt) {
        await message.reply(commandSuggestText(responseLang, "promptRequired", `${guildPrefix}generator music lo-fi hip hop beats chill`));
        return true;
      }
      if (!process.env["SUNO_API_KEY"]) {
        await message.reply(commandSuggestText(responseLang, "musicNotConfigured", `${guildPrefix}guide`));
        return true;
      }

      await runModuleWithFallback(
        message,
        "music",
        () => generateMusicTrack(message, genPrompt, "generator music"),
        async () => {
          await message.reply(moduleFallbackMessage("music", responseLang));
          return false;
        },
        process.env["SUNO_API_KEY"] ? "suno" : undefined,
      );
      return true;
    }

    case "balance": {
      await runModuleWithFallback(
        message,
        "music",
        () => handleSunoBalanceCommand(message),
        async () => {
          await message.reply(moduleFallbackMessage("music", responseLang));
          return false;
        },
        process.env["SUNO_API_KEY"] ? "suno" : undefined,
      );
      return true;
    }

    default:
      return false;
  }
  return false;
}
