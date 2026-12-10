import { joinVoice, leaveVoice } from "./voice";
import { playRadio, buildRadioListEmbed, playYoutube, nowPlaying, searchAndQueue, getQueueEmbed, skipCurrentTrack, stopForGuild } from "./radio";
import { startKaraoke } from "./karaoke";
import { generateMusicTrack } from "./music-generation-commands.js";
import { shazam } from "./shazam";
import { moduleFallbackMessage, runModuleWithFallback } from "./module-fallback.js";
import type { SlashCommandContext } from "./interaction-context.js";

// Music and voice slash commands: radio, karaoke, Suno generation,
// Shazam, YouTube playback and queue controls.
// Extracted from the slash command switch without behaviour changes;

export async function handleSlashMusicCommand(ctx: SlashCommandContext): Promise<boolean> {
  const { interaction, fakeMsg, responseLang } = ctx;
  switch (interaction.commandName) {
    case "radio": {
      const station = interaction.options.getString("station")?.toLowerCase();
      if (!station) {
        await interaction.editReply({ embeds: [buildRadioListEmbed(1)] });
      } else {
        await playRadio(fakeMsg, station);
      }
      break;
    }

    case "karaoke": {
      if (!interaction.guildId) { await interaction.editReply("❌ This command only works in a server."); break; }
      const query = interaction.options.getString("song", true);
      await startKaraoke(fakeMsg, query);
      break;
    }

    case "music": {
      const prompt = interaction.options.getString("prompt", true);
      await runModuleWithFallback(
        fakeMsg,
        "music",
        () => generateMusicTrack(fakeMsg, prompt, "slash music"),
        async () => {
          await fakeMsg.reply(moduleFallbackMessage("music", responseLang));
          return false;
        },
        "suno",
      );
      break;
    }

    case "shazam": {
      await shazam(fakeMsg);
      break;
    }

    case "youtube": {
      if (!interaction.guildId) { await interaction.editReply("❌ This command only works in a server."); break; }
      const artist  = interaction.options.getString("artist", true);
      const songVal = interaction.options.getString("song", true);
      // songVal is a YouTube URL when the user picked from autocomplete, or free text otherwise
      if (songVal.startsWith("http://") || songVal.startsWith("https://")) {
        await playYoutube(fakeMsg, songVal);
      } else {
        await searchAndQueue(fakeMsg, `${artist} ${songVal}`.trim());
      }
      break;
    }

    case "play": {
      if (!interaction.guildId) { await interaction.editReply("❌ This command only works in a server."); break; }
      const q = interaction.options.getString("query", true);
      if (q.startsWith("http://") || q.startsWith("https://")) {
        await playYoutube(fakeMsg, q);
      } else {
        await searchAndQueue(fakeMsg, q);
      }
      break;
    }

    case "np": {
      if (!interaction.guildId) { await interaction.editReply("❌ This command only works in a server."); break; }
      const npEmbed = nowPlaying(interaction.guildId);
      if (!npEmbed) { await interaction.editReply("❌ Nothing is playing right now."); break; }
      await interaction.editReply({ embeds: [npEmbed] });
      break;
    }

    case "skip": {
      if (!interaction.guildId) { await interaction.editReply("❌ This command only works in a server."); break; }
      const skipped = skipCurrentTrack(interaction.guildId);
      if (!skipped) { await interaction.editReply("❌ Nothing is playing right now."); break; }
      await interaction.editReply(`⏭️ Skipped **${skipped}**.`);
      break;
    }

    case "stop": {
      if (!interaction.guildId) { await interaction.editReply("❌ This command only works in a server."); break; }
      const stopped = stopForGuild(interaction.guildId);
      if (!stopped) { await interaction.editReply("❌ Nothing is playing right now."); break; }
      await interaction.editReply("⏹️ Stopped and disconnected.");
      break;
    }

    case "join": {
      await joinVoice(fakeMsg);
      break;
    }

    case "leave": {
      if (!interaction.guildId) { await interaction.editReply("❌ This command only works in a server."); break; }
      await leaveVoice(fakeMsg);
      break;
    }

    case "queue": {
      if (!interaction.guildId) { await interaction.editReply("❌ This command only works in a server."); break; }
      const qEmbed = getQueueEmbed(interaction.guildId);
      if (!qEmbed) { await interaction.editReply("📭 The queue is empty."); break; }
      await interaction.editReply({ embeds: [qEmbed] });
      break;
    }
    default:
      return false;
  }
  return true;
}
