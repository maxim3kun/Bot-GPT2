import { Message, EmbedBuilder } from "discord.js";
import { radioStates } from "./radio";
import {
  tryAutoPick,
  parseLrc,
  deduplicateCandidates,
  sortCandidatesByOriginality,
  filterRemixCandidates,
  sortByPrimaryArtistRelevance,
  searchCandidates,
  searchLrcLib,
  type LrclibResult,
} from "./karaoke-lyrics-search.js";
import { fetchPlainLyrics, runStaticLyricsMode } from "./karaoke-plain-lyrics.js";
import {
  karaokeSessions,
  karaokeQueues,
  cleanupKaraokeAudio,
  stopKaraokeSession,
} from "./karaoke-state.js";
import { buildWaitEmbed } from "./karaoke-embeds.js";
import { runKaraokePicker, runGeniusPicker } from "./karaoke-picker.js";
import { launchKaraoke, attachLyricsToCurrentAudio } from "./karaoke-playback.js";

export async function stopKaraoke(message: Message): Promise<void> {
  if (!message.guildId) return;
  const guildId = message.guildId;
  const stopped = stopKaraokeSession(guildId);
  const hadQueue = (karaokeQueues.get(guildId)?.length ?? 0) > 0;
  karaokeQueues.delete(guildId);
  cleanupKaraokeAudio(guildId);

  await message.reply({
    embeds: [new EmbedBuilder()
      .setColor(stopped ? 0x9b59b6 : 0xed4245)
      .setTitle(stopped ? "🎤 Karaoke stopped" : "🤷 Nothing running")
      .setDescription(
        stopped
          ? `Thanks for singing! 🎶${hadQueue ? "\nQueue cleared." : ""}`
          : "No karaoke session is currently active.",
      )
      .setFooter({ text: "Use !karaoke <song> to start a new session" })],
  });
}

export async function startKaraoke(message: Message, query: string): Promise<void> {
  if (!message.guildId) return;
  const guildId = message.guildId;

  // Detect if a YouTube track is currently playing (not itself a karaoke session)
  const radioState = radioStates.get(guildId);
  const ytStartTime = radioState?.youtubeStartTime ?? null;
  const ytTitle = radioState?.youtubeTitle;
  const isYtPlaying = Boolean(ytTitle && ytStartTime && ytTitle !== "Loading…" && !ytTitle.startsWith("🎤"));

  let effectiveQuery = query.trim();
  let attachToCurrentAudio = false;

  if (!effectiveQuery && isYtPlaying) {
    // No query given but YouTube is playing — attach lyrics to current track
    effectiveQuery = ytTitle!;
    attachToCurrentAudio = true;
  }

  if (!effectiveQuery) {
    await message.reply(
      "❓ Usage: `!karaoke <artist song name>`\nExamples: `!karaoke Indila SOS` · `!karaoke Kendji Girac Andalouse`\n" +
      "💡 **Tip:** Type `!karaoke` with no argument while a song is playing to attach live synced lyrics!",
    );
    return;
  }

  // Early voice check — fail fast before any network searches
  // Refresh the member voice state if the cache shows no channel (bot may have restarted while user was already in voice)
  if (!attachToCurrentAudio) {
    if (message.member && !message.member.voice.channel && message.guild) {
      try { await message.guild.members.fetch(message.author.id); } catch { /* ignore */ }
    }
    if (!message.member?.voice.channel) {
      await message.reply("❌ You need to be in a voice channel first!\nJoin one and try `!karaoke <song name>` again.");
      return;
    }
  }

  // If a session is already active and we're not attaching to current audio, queue it
  if (karaokeSessions.has(guildId) && !attachToCurrentAudio) {
    const existing = karaokeQueues.get(guildId) ?? [];
    existing.push({ query: effectiveQuery, message });
    karaokeQueues.set(guildId, existing);
    const pos = existing.length;
    await message.reply({ embeds: [new EmbedBuilder()
      .setColor(0x9b59b6).setTitle("🎵 Added to queue")
      .setDescription(`**${effectiveQuery}** added at position **#${pos}** in the queue.`)
      .setFooter({ text: "Use !karaoke stop to clear the queue and stop" })] });
    return;
  }

  const waitMsg = await message.reply({ embeds: [buildWaitEmbed(`🔍 Searching **${effectiveQuery}**…`)] });

  // 1 — Fetch candidates from lrclib + Genius, deduplicate and let user pick
  const { synced: rawSynced, geniusHits } = await searchCandidates(effectiveQuery);
  const candidates = sortByPrimaryArtistRelevance(sortCandidatesByOriginality(filterRemixCandidates(deduplicateCandidates(rawSynced))), effectiveQuery);

  if (candidates.length === 0) {
    // No synced lyrics — if Genius found songs, show them as a picker first
    if (geniusHits.length > 0) {
      await waitMsg.edit({ embeds: [buildWaitEmbed(
        `⚠️ No synced lyrics found for **${query}**\n\n🎵 Found ${geniusHits.length} song(s) on Genius — pick one to continue:`,
        "React to choose a song",
      )] });

      const picked = await runGeniusPicker(message, waitMsg, geniusHits);
      if (!picked) {
        await waitMsg.edit({ embeds: [new EmbedBuilder().setColor(0x99aab5).setTitle("🎤 Cancelled").setDescription("Karaoke cancelled. Use `!karaoke <song>` to try again.")] });
        return;
      }

      const targetQuery = `${picked.artistName} ${picked.trackName}`;
      await waitMsg.edit({ embeds: [buildWaitEmbed(`🔍 Searching synced lyrics for **${picked.trackName}** — *${picked.artistName}*…`)] });

      // Try to find synced lyrics for the chosen song
      const syncedForPick = await searchLrcLib(targetQuery);
      if (syncedForPick) {
        // Run full karaoke with synced lyrics
        await launchKaraoke(message, waitMsg, syncedForPick, guildId, query);
        return;
      }

      // Synced not found — try plain lyrics for the specific picked song
      await waitMsg.edit({ embeds: [buildWaitEmbed(`⚠️ No synced lyrics — searching plain lyrics for **${picked.trackName}**…`)] });
      const plain = await fetchPlainLyrics(targetQuery, picked.artistName, picked.trackName);
      if (plain) {
        await waitMsg.edit({
          embeds: [new EmbedBuilder()
            .setColor(0xf0a030).setTitle("🎤 Plain lyrics only")
            .setDescription(
              `⚠️ No synced lyrics — showing plain lyrics for **${plain.title}** by *${plain.artist}*.\n` +
              `Source: **${plain.source}**\n\nReact ▶️/◀️ to scroll · ⏹ to stop`,
            )],
        });
        await new Promise(r => setTimeout(r, 1200));
        await runStaticLyricsMode(message, waitMsg, plain);
        return;
      }

      await waitMsg.edit({
        embeds: [new EmbedBuilder()
          .setColor(0xed4245).setTitle("🎤 No lyrics found")
          .setDescription(`❌ No lyrics found for **${picked.trackName}** by *${picked.artistName}* on any source.\nTry another song with \`!karaoke <Artist> <Song title>\`.`)],
      });
      return;
    }

    // No synced lyrics and no Genius results — try plain lyrics fallback
    await waitMsg.edit({ embeds: [buildWaitEmbed(`⚠️ No synced lyrics found for **${query}**\n🔍 Searching for plain lyrics on other sources…`)] });

    const words = query.trim().split(/\s+/);
    const guessArtist = words.length > 1 ? words[0] : undefined;
    const guessTitle  = words.length > 1 ? words.slice(1).join(" ") : undefined;
    const plain = await fetchPlainLyrics(query, guessArtist, guessTitle);

    if (!plain) {
      await waitMsg.edit({
        embeds: [new EmbedBuilder()
          .setColor(0xed4245).setTitle("🎤 No lyrics found")
          .setDescription(
            `❌ No lyrics found for **${query}** on any source.\n\n` +
            "**Tips:**\n• Use `!karaoke <Artist> <Song title>` — e.g. `!karaoke Kendji Girac Andalouse`\n" +
            "• Try the original title\n• Popular songs work best",
          )],
      });
      return;
    }

    // Found plain lyrics — show in scrollable mode (no timing)
    await waitMsg.edit({
      embeds: [new EmbedBuilder()
        .setColor(0xf0a030)
        .setTitle("🎤 Plain lyrics only")
        .setDescription(
          `⚠️ No synced lyrics found — showing plain lyrics for **${plain.title}** by *${plain.artist}*.\n` +
          `Source: **${plain.source}**\n\nReact ▶️/◀️ to scroll · ⏹ to stop`,
        )],
    });
    await new Promise(r => setTimeout(r, 1500));
    await runStaticLyricsMode(message, waitMsg, plain);
    return;
  }

  // Single result, or confident auto-match → skip picker
  let chosenCandidate: LrclibResult;

  if (candidates.length === 1) {
    chosenCandidate = candidates[0]!;
  } else {
    const autoPicked = tryAutoPick(query, candidates);
    if (autoPicked) {
      chosenCandidate = autoPicked;
    } else {
      const picked = await runKaraokePicker(message, waitMsg, candidates);
      if (!picked) {
        await waitMsg.edit({ embeds: [new EmbedBuilder().setColor(0x99aab5).setTitle("🎤 Cancelled").setDescription("Karaoke cancelled. Use `!karaoke <song>` to try again.")] });
        return;
      }
      chosenCandidate = picked;
    }
  }

  const lrcData = {
    lines: parseLrc(chosenCandidate.syncedLyrics!),
    title: chosenCandidate.trackName,
    artist: chosenCandidate.artistName,
    duration: chosenCandidate.duration ?? 0,
  };

  await (attachToCurrentAudio && ytStartTime
    ? attachLyricsToCurrentAudio(message, waitMsg, lrcData, guildId, ytStartTime)
    : launchKaraoke(message, waitMsg, lrcData, guildId, effectiveQuery));
}
