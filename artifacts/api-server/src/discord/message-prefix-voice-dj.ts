import { joinVoice, leaveVoice, toggleSubtitles } from "./voice";
import { handleVoiceCommand } from "./voice-commands.js";
import { openDjConsole } from "./dj.js";
import { openSoundboard, addCustomSound, removeCustomSound, getCustomSounds, buildSoundboardEmbed, buildSoundboardRows, type SoundPad } from "./soundboard.js";
import { type PrefixCommandContext } from "./message-handler-context.js";

// Voice, DJ console and soundboard prefixed commands. Extracted from the
// messageCreate command switch without behaviour changes.

export async function handleVoiceDjPrefixCommand(ctx: PrefixCommandContext): Promise<boolean> {
  const { message, command, args } = ctx;
  switch (command) {
    // ── Voice ────────────────────────────────────────────────────────────────
    case "join": {
      await joinVoice(message);
      return true;
    }

    case "leave": {
      await leaveVoice(message);
      return true;
    }

    case "voice": {
      await handleVoiceCommand(message, args);
      return true;
    }

    case "subtitles": {
      await toggleSubtitles(message);
      return true;
    }

    // ── DJ Console ──────────────────────────────────────────────────────────
    case "dj": {
      await openDjConsole(message);
      return true;
    }

    // ── Soundboard ──────────────────────────────────────────────────────────
    case "soundboard":
    case "sb": {
      const guildId = message.guildId;
      const sbSub = args[0]?.toLowerCase();

      // !sb add <emoji> <name> <search query...>
      if (sbSub === "add") {
        if (!guildId) { await message.reply("❌ Server only."); return true; }
        const emoji = args[1];
        const name  = args[2];
        const query = args.slice(3).join(" ");
        if (!emoji || !name || !query) {
          await message.reply(
            "❌ Usage: `!sb add <emoji> <name> <YouTube search>`\n" +
            "Example: `!sb add 🐱 Meow cat meow sound effect`"
          );
          return true;
        }
        const padId = name.toLowerCase().replace(/[^a-z0-9]/g, "_");
        const pad: SoundPad = { id: padId, emoji, label: name, query, style: 1 /* Primary/blue */ };
        const added = await addCustomSound(guildId, pad);
        if (!added) {
          const existing = getCustomSounds(guildId);
          await message.reply(
            existing.length >= 5
              ? `❌ Max 5 custom sounds per server. Remove one with \`!sb remove <name>\` first.`
              : `❌ A sound with that name already exists.`
          );
          return true;
        }
        await message.reply({
          embeds: [buildSoundboardEmbed(guildId, `✅ **${name}** ${emoji} added to your soundboard!`)],
          components: buildSoundboardRows(guildId),
        });
        return true;
      }

      // !sb remove <name>
      if (sbSub === "remove" || sbSub === "delete") {
        if (!guildId) { await message.reply("❌ Server only."); return true; }
        const name = args.slice(1).join(" ");
        if (!name) { await message.reply("❌ Usage: `!sb remove <name>`"); return true; }
        const padId = name.toLowerCase().replace(/[^a-z0-9]/g, "_");
        const removed = await removeCustomSound(guildId, padId);
        if (!removed) {
          await message.reply(`❌ No custom sound named **${name}** found. Use \`!sb list\` to see your sounds.`);
          return true;
        }
        await message.reply(`✅ **${name}** removed from your soundboard.`);
        return true;
      }

      // !sb list
      if (sbSub === "list") {
        if (!guildId) { await message.reply("❌ Server only."); return true; }
        const custom = getCustomSounds(guildId);
        if (custom.length === 0) {
          await message.reply("📭 No custom sounds yet. Add one with `!sb add <emoji> <name> <YouTube search>`.");
        } else {
          const list = custom.map((p, i) => `${i + 1}. ${p.emoji} **${p.label}** — \`${p.query}\``).join("\n");
          await message.reply(`🎵 **Custom sounds (${custom.length}/5):**\n${list}\n\nRemove with \`!sb remove <name>\`.`);
        }
        return true;
      }

      // !sb (no sub-command → open soundboard)
      await openSoundboard(message);
      return true;
    }

    default:
      return false;
  }
  return false;
}
