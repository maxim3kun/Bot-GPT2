import { EmbedBuilder, GuildMember, PermissionFlagsBits } from "discord.js";
import { playRadio, stopRadio, buildRadioListEmbed, langToPage, playYoutube, nowPlaying, RADIO_STATIONS, searchAndQueue, skipYoutube, getQueueEmbed, startVoteSkip, playLive, addCustomRadio, removeCustomRadio, customStations } from "./radio";
import { getLikes } from "./likes-store";
import { startKaraoke, stopKaraoke, setGuildKaraokeSource, getGuildKaraokeSource, setKaraokeOffset } from "./karaoke";
import { addToPlaylist, removePlaylist, listPlaylists, showPlaylist, playPlaylist } from "./playlist";
import { shazam } from "./shazam";
import { type PrefixCommandContext } from "./message-handler-context.js";

// Radio, YouTube, live streams, queue, likes, karaoke, Shazam and playlist
// prefixed commands. Extracted from the messageCreate command switch without
// behaviour changes.

export async function handleRadioYoutubePrefixCommand(ctx: PrefixCommandContext): Promise<boolean> {
  const { message, command, args } = ctx;
  switch (command) {
    // ── Radio ────────────────────────────────────────────────────────────────
    case "radio": {
      const sub = args[0]?.toLowerCase();

      if (!sub || sub === "list" || sub === "liste" || sub === "search" || sub === "recherche" || sub === "fr" || sub === "es" || sub === "en") {
        let page = langToPage((sub === "fr" || sub === "es" || sub === "en") ? sub : args[1]?.toLowerCase()) as 1 | 2 | 3;
        const radioMsg = await message.reply({ embeds: [buildRadioListEmbed(page)] });
        await radioMsg.react("⬅️").catch(() => null);
        await radioMsg.react("➡️").catch(() => null);
        const collector = radioMsg.createReactionCollector({
          filter: (r, u) => ["⬅️", "➡️"].includes(r.emoji.name ?? "") && !u.bot && u.id === message.author.id,
          idle: 30 * 60 * 1000,
        });
        collector.on("collect", async (reaction, user) => {
          if (reaction.emoji.name === "➡️") page = (page === 3 ? 1 : page + 1) as 1 | 2 | 3;
          if (reaction.emoji.name === "⬅️") page = (page === 1 ? 3 : page - 1) as 1 | 2 | 3;
          await radioMsg.edit({ embeds: [buildRadioListEmbed(page)] });
          await reaction.users.remove(user.id).catch(() => null);
        });
        return true;
      }

      if (sub === "leave" || sub === "stop") {
        await stopRadio(message);
        return true;
      }

      // ── !radio custom ──────────────────────────────────────────────────
      if (sub === "custom") {
        if (customStations.size === 0) {
          await message.reply(
            "📭 Aucune station personnalisée pour le moment.\n" +
            "Les admins peuvent en ajouter avec `!radio addurl <Nom> | <URL>`."
          );
          return true;
        }
        const lines = Array.from(customStations.entries())
          .map(([k, s]) => `${s.emoji} \`${k}\` — **${s.name}** · *${s.genre}*`)
          .join("\n");
        const customEmbed = new EmbedBuilder()
          .setTitle("📻 Stations personnalisées")
          .setColor(0xf39c12)
          .setDescription(lines)
          .setFooter({ text: "!radio <clé> pour jouer · !radio remove <clé> pour supprimer (admin)" });
        await message.reply({ embeds: [customEmbed] });
        return true;
      }

      // ── !radio remove <clé> ───────────────────────────────────────────
      if (sub === "remove") {
        const isAdminRemove = message.member?.permissions.has(PermissionFlagsBits.ManageGuild)
          || message.member?.permissions.has(PermissionFlagsBits.Administrator);
        if (!isAdminRemove) {
          await message.reply("❌ This command requires the **Manage Server** permission.");
          return true;
        }
        const removeKey = args[1]?.toLowerCase();
        if (!removeKey) {
          await message.reply("❌ Format: `!radio remove <key>`\nExample: `!radio remove kbs2fm`");
          return true;
        }
        if (removeKey in RADIO_STATIONS) {
          await message.reply("❌ Cannot remove a built-in station — only stations added via `!radio addurl` can be removed.");
          return true;
        }
        const wasRemoved = await removeCustomRadio(removeKey);
        if (wasRemoved) {
          await message.reply(`✅ Station \`${removeKey}\` removed from custom stations.`);
        } else {
          await message.reply(`❌ Station \`${removeKey}\` not found in custom stations. Check with \`!radio custom\`.`);
        }
        return true;
      }

      // ── !radio addurl <Nom> | <URL> ───────────────────────────────────
      if (sub === "addurl") {
        const isAdminAdd = message.member?.permissions.has(PermissionFlagsBits.ManageGuild)
          || message.member?.permissions.has(PermissionFlagsBits.Administrator);
        if (!isAdminAdd) {
          await message.reply(
            "❌ This command requires the **Manage Server** permission.\n" +
            "It allows you to add a custom radio station to `!radio`."
          );
          return true;
        }

        // Parse: !radio addurl Nom Station | https://url
        const fullArg = args.slice(1).join(" ");
        const pipeIdx = fullArg.indexOf("|");
        let customName: string;
        let customUrl: string;

        if (pipeIdx > 0) {
          customName = fullArg.slice(0, pipeIdx).trim();
          customUrl  = fullArg.slice(pipeIdx + 1).trim();
        } else {
          // Try to find the URL in the args (starts with http)
          const urlArg = args.slice(1).find(a => a.startsWith("http"));
          if (urlArg) {
            customUrl  = urlArg;
            customName = args.slice(1).filter(a => a !== urlArg).join(" ").trim() || "Custom Radio";
          } else {
            await message.reply(
              "❌ Format: `!radio addurl <Name> | <URL>`\n" +
              "Example: `!radio addurl KBS World | https://stream.url.com/kbs`\n\n" +
              "💡 For Korean radios: find the stream URL in your browser developer tools (Network tab → filter by `audio` or `media`) and paste it here."
            );
            return true;
          }
        }

        if (!customUrl.startsWith("http")) {
          await message.reply("❌ L'URL doit commencer par `http://` ou `https://`.");
          return true;
        }
        if (!customName) {
          await message.reply("❌ Le nom de la station ne peut pas être vide.");
          return true;
        }

        // Generate a slug key from the name
        const customKey = customName.toLowerCase()
          .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
          .replace(/[^a-z0-9]/g, "")
          .slice(0, 20);
        if (!customKey) {
          await message.reply("❌ Le nom ne contient aucun caractère valide. Utilise des lettres ou chiffres.");
          return true;
        }

        // Check for key conflict
        if (customKey in RADIO_STATIONS || customStations.has(customKey)) {
          await message.reply(
            `❌ La clé \`${customKey}\` (générée depuis le nom) est déjà utilisée.\n` +
            `Choisis un nom différent.`
          );
          return true;
        }

        const testMsg = await message.reply(`⏳ Test de l'URL…`);

        try {
          // Quick connectivity test
          const testRes = await fetch(customUrl, {
            method: "HEAD",
            signal: AbortSignal.timeout(8000),
          }).catch(() =>
            fetch(customUrl, { signal: AbortSignal.timeout(10000) })
          );

          if (!testRes.ok && testRes.status !== 0) {
            await testMsg.edit(
              `❌ The URL responded with \`HTTP ${testRes.status}\`. Make sure it is correct and accessible.`
            );
            return true;
          }

          // Add to in-memory only first (so playRadio can find it)
          customStations.set(customKey, { name: customName, url: customUrl, emoji: "📻", genre: "Custom", lang: "fr" });

          await testMsg.edit(`✅ URL reachable! Connecting…`);

          // Play immediately
          await playRadio(message, customKey);

          // Ask admin whether to save permanently
          if (!message.channel.isSendable()) {
            await message.reply("❌ This channel does not support messages.");
            customStations.delete(customKey);
            return true;
          }
          const saveMsg = await message.channel.send(
            `💾 Veux-tu ajouter **${customName}** (\`!radio ${customKey}\`) **en permanence** à la liste radio ?\n` +
            `✅ = Oui, sauvegarder pour tout le monde  ·  ❌ = Non, juste cette session`
          );
          await saveMsg.react("✅").catch(() => null);
          await saveMsg.react("❌").catch(() => null);

          const saveCollector = saveMsg.createReactionCollector({
            filter: (r, u) => ["✅", "❌"].includes(r.emoji.name ?? "") && !u.bot && u.id === message.author.id,
            time: 120_000,
            max: 1,
          });

          saveCollector.on("collect", async (reaction) => {
            if (reaction.emoji.name === "✅") {
              await addCustomRadio(customKey, customName, customUrl, "📻", "Custom", "fr", message.author.id);
              await saveMsg.edit(
                `✅ **${customName}** sauvegardée ! Disponible pour tous avec \`!radio ${customKey}\`.\n` +
                `Voir toutes les stations custom : \`!radio custom\` · Supprimer : \`!radio remove ${customKey}\``
              );
            } else {
              // Remove from in-memory (not saved to DB)
              customStations.delete(customKey);
              await saveMsg.edit(`👍 Station non sauvegardée. Elle était jouée pour cette session uniquement.`);
            }
          });

          saveCollector.on("end", (collected, reason) => {
            if (reason === "time" && collected.size === 0) {
              // Auto-save after timeout? No, remove from memory silently.
              customStations.delete(customKey);
              saveMsg.edit(`⏰ Pas de réponse — station non sauvegardée.`).catch(() => null);
            }
          });

        } catch {
          customStations.delete(customKey);
          await testMsg.edit(
            `❌ Could not connect to the URL. Make sure it is accessible from the Internet.\n\n` +
            `💡 **Tip for Korean radios**: open the radio site in your browser, open developer tools (F12) → **Network** tab → filter by **Media** → start playback → copy the audio stream URL.`
          );
        }
        return true;
      }

      // !radio <stationKey or multi-word name>
      await playRadio(message, args.join(" "));
      return true;
    }

    // ── Radio shortcut !r ────────────────────────────────────────────────────
    case "r": {
      const sub = args[0]?.toLowerCase();
      if (!sub || sub === "list" || sub === "liste" || sub === "search" || sub === "recherche" || sub === "fr" || sub === "es" || sub === "en") {
        let page = langToPage((sub === "fr" || sub === "es" || sub === "en") ? sub : args[1]?.toLowerCase()) as 1 | 2 | 3;
        const radioMsg = await message.reply({ embeds: [buildRadioListEmbed(page)] });
        await radioMsg.react("⬅️").catch(() => null);
        await radioMsg.react("➡️").catch(() => null);
        const collector = radioMsg.createReactionCollector({
          filter: (rx, u) => ["⬅️", "➡️"].includes(rx.emoji.name ?? "") && !u.bot && u.id === message.author.id,
          idle: 30 * 60 * 1000,
        });
        collector.on("collect", async (reaction, user) => {
          if (reaction.emoji.name === "➡️") page = (page === 3 ? 1 : page + 1) as 1 | 2 | 3;
          if (reaction.emoji.name === "⬅️") page = (page === 1 ? 3 : page - 1) as 1 | 2 | 3;
          await radioMsg.edit({ embeds: [buildRadioListEmbed(page)] });
          await reaction.users.remove(user.id).catch(() => null);
        });
      } else if (sub === "leave" || sub === "stop") {
        await stopRadio(message);
      } else {
        await playRadio(message, args.join(" "));
      }
      return true;
    }

    case "classic": {
      await playRadio(message, "classicfm");
      return true;
    }

    // ── YouTube ──────────────────────────────────────────────────────────────
    case "youtube":
    case "yt":
    case "y":
    case "yb": {
      const sub = args[0]?.toLowerCase();
      if (sub === "search" || sub === "s") {
        // explicit search: !y search <keywords>
        const query = args.slice(1).join(" ");
        await searchAndQueue(message, query);
      } else if (!args[0]) {
        const ytEmbed = new EmbedBuilder()
          .setColor(0xed4245)
          .setTitle("▶️ YouTube — How to use")
          .addFields(
            { name: "`!y <song title>`",   value: "Search YouTube and pick from results *(no URL needed!)*", inline: false },
            { name: "`!y <url>`",          value: "Play a YouTube link directly",                           inline: false },
            { name: "`!skip`",             value: "Skip the current track",                                 inline: false },
            { name: "`!queue`",            value: "See what's coming up in the queue",                      inline: false },
            { name: "`!np`",               value: "Show the currently playing track",                       inline: false },
          )
          .setFooter({ text: "Tip: !y stromae papaoutai • !y https://youtu.be/… • !radio list" });
        await message.reply({ embeds: [ytEmbed] });
      } else {
        // URL → play directly; anything else (multi-word) → search
        const query = args.join(" ");
        await playYoutube(message, query);
      }
      return true;
    }

    // ── Live Streams ──────────────────────────────────────────────────────────
    case "live": {
      const liveQuery = args.join(" ");
      if (!liveQuery) {
        await message.reply("❓ Provide a URL or search query.\nExamples: `!live https://www.twitch.tv/channel`  •  `!live lofi girl`");
        return true;
      }
      await playLive(message, liveQuery);
      return true;
    }

    // ── Skip ─────────────────────────────────────────────────────────────────
    case "skip": {
      await skipYoutube(message);
      return true;
    }

    // ── Vote skip ─────────────────────────────────────────────────────────────
    case "voteskip":
    case "vs": {
      await startVoteSkip(message);
      return true;
    }

    // ── Queue ─────────────────────────────────────────────────────────────────
    case "queue":
    case "q": {
      if (!message.guildId) return true;
      const qEmbed = getQueueEmbed(message.guildId);
      if (!qEmbed) {
        await message.reply("🔇 The queue is empty. Use `!youtube <url>` or `!youtube search <keywords>` to add tracks.");
      } else {
        await message.reply({ embeds: [qEmbed] });
      }
      return true;
    }

    // ── Now Playing ──────────────────────────────────────────────────────────
    case "np": {
      if (!message.guildId) return true;
      const npEmbed = nowPlaying(message.guildId);
      if (!npEmbed) {
        await message.reply("🔇 Nothing is currently playing. Start with `!radio <station>` or `!youtube <url>`.");
      } else {
        await message.reply({ embeds: [npEmbed] });
      }
      return true;
    }

    // ── Likes ────────────────────────────────────────────────────────────────
    case "likes":
    case "liked": {
      const userId = message.author.id;
      const sub = args[0]?.toLowerCase();

      if (sub === "play") {
        const liked = getLikes(userId);
        if (liked.length === 0) {
          await message.reply("💔 You have no liked tracks yet. Use the **💚 Like** button on a Now Playing embed to save a song.");
          return true;
        }
        await message.reply(`🎵 Queuing **${liked.length} liked track${liked.length !== 1 ? "s" : ""}**…`);
        for (const track of liked) {
          await playYoutube(message, track.url);
        }
        return true;
      }

      const liked = getLikes(userId);
      if (liked.length === 0) {
        const emptyEmbed = new EmbedBuilder()
          .setColor(0x57f287)
          .setTitle("💚 Your Liked Tracks")
          .setDescription("You haven't liked any tracks yet!\n\nWhen a YouTube video is playing, click the **💚 Like** button on the **🎵 Now Playing** embed to save it here.")
          .setFooter({ text: "!likes play — play your entire likes list" });
        await message.reply({ embeds: [emptyEmbed] });
        return true;
      }

      const PAGE_SIZE = 10;
      const recentFirst = [...liked].reverse();
      const page = recentFirst.slice(0, PAGE_SIZE);
      const totalPages = Math.ceil(liked.length / PAGE_SIZE);

      const lines = page.map((t, i) => {
        const daysAgo = Math.floor((Date.now() - new Date(t.likedAt).getTime()) / 86_400_000);
        const when = daysAgo === 0 ? "today" : daysAgo === 1 ? "yesterday" : `${daysAgo}d ago`;
        return `**${i + 1}.** [${t.title}](${t.url}) — *${when}*`;
      });

      const likesEmbed = new EmbedBuilder()
        .setColor(0x57f287)
        .setTitle(`💚 Your Liked Tracks (${liked.length})`)
        .setDescription(lines.join("\n"))
        .setFooter({ text: `!likes play — queue all  •  Page 1/${totalPages}` });
      await message.reply({ embeds: [likesEmbed] });
      return true;
    }

    // ── Karaoke ──────────────────────────────────────────────────────────────
    case "k":
    case "karaoke": {
      if (!message.guildId) return true;
      const sub = args[0]?.toLowerCase();

      if (sub === "stop") {
        await stopKaraoke(message);
        return true;
      }

      // Admin: !karaoke source youtube|soundcloud
      if (sub === "source") {
        const srcArg = args[1]?.toLowerCase();
        if (srcArg === "youtube" || srcArg === "soundcloud") {
          const member = message.member as GuildMember | null;
          if (!member?.permissions.has(PermissionFlagsBits.ManageGuild)) {
            await message.reply("❌ You need **Manage Server** permission to change karaoke settings.");
            return true;
          }
          setGuildKaraokeSource(message.guildId, srcArg);
          await message.reply(`✅ Karaoke audio source set to **${srcArg === "youtube" ? "YouTube" : "SoundCloud"}** for this server.`);
        } else {
          const current = getGuildKaraokeSource(message.guildId);
          await message.reply(`❓ Usage: \`!karaoke source youtube\` or \`!karaoke source soundcloud\`\nCurrent source: **${current === "youtube" ? "YouTube" : "SoundCloud"}**`);
        }
        return true;
      }

      // !karaoke offset <seconds> — adjust lyrics sync (e.g. 2 = lyrics 2 s behind audio)
      if (sub === "offset") {
        const secArg = parseFloat(args[1] ?? "");
        if (isNaN(secArg) || secArg < 0 || secArg > 10) {
          await message.reply("❓ Usage: `!karaoke offset <seconds>`\nExample: `!karaoke offset 2` (lyrics start 2 s after audio)\nRange: 0–10 s · Default: 2 s");
          return true;
        }
        setKaraokeOffset(message.guildId, Math.round(secArg * 1000));
        await message.reply(`✅ Karaoke sync offset set to **${secArg} s** — takes effect on the next song.`);
        return true;
      }

      const karaokeQuery = args.join(" ").trim();
      await startKaraoke(message, karaokeQuery);
      return true;
    }

    // ── Shazam ───────────────────────────────────────────────────────────────
    case "shazam": {
      await shazam(message);
      return true;
    }

    // ── Playlist ─────────────────────────────────────────────────────────────
    case "playlist": {
      if (!message.guildId) return true;
      const guildId = message.guildId;
      const sub = args[0]?.toLowerCase();

      if (!sub || sub === "list") {
        await message.reply({ embeds: [await listPlaylists(guildId)] });
        return true;
      }

      if (sub === "add") {
        const name = args[1];
        const url = args[2];
        if (!name || !url) {
          await message.reply("❓ Usage: `!playlist add <name> <youtube-url>`\nExample: `!playlist add chill https://www.youtube.com/watch?v=...`");
          return true;
        }
        if (!url.includes("youtube.com/") && !url.includes("youtu.be/")) {
          await message.reply("❌ Please provide a valid YouTube URL.");
          return true;
        }
        const { index } = await addToPlaylist(guildId, name, url);
        await message.reply(`✅ Added to playlist **${name}** (${index} video${index !== 1 ? "s" : ""} total).`);
        return true;
      }

      if (sub === "show") {
        const name = args[1];
        if (!name) { await message.reply("❓ Usage: `!playlist show <name>`"); return true; }
        const embed = await showPlaylist(guildId, name);
        if (!embed) { await message.reply(`❌ Playlist **${name}** not found. Use \`!playlist list\` to see all playlists.`); return true; }
        await message.reply({ embeds: [embed] });
        return true;
      }

      if (sub === "play") {
        const name = args[1];
        if (!name) { await message.reply("❓ Usage: `!playlist play <name>`"); return true; }
        await playPlaylist(message, name);
        return true;
      }

      if (sub === "delete" || sub === "remove") {
        const name = args[1];
        if (!name) { await message.reply(`❓ Usage: \`!playlist ${sub} <name>\``); return true; }
        const deleted = await removePlaylist(guildId, name);
        if (!deleted) { await message.reply(`❌ Playlist **${name}** not found.`); return true; }
        await message.reply(`🗑️ Playlist **${name}** deleted.`);
        return true;
      }

      await message.reply(
        "❓ Unknown subcommand.\n" +
        "`!playlist list` — see all playlists\n" +
        "`!playlist add <name> <url>` — add a video\n" +
        "`!playlist show <name>` — list videos in a playlist\n" +
        "`!playlist play <name>` — play a playlist in voice\n" +
        "`!playlist delete <name>` — remove a playlist"
      );
      return true;
    }

    default:
      return false;
  }
  return false;
}
