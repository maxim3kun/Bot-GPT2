import { Message, EmbedBuilder, type MessageReaction, type User } from "discord.js";
import {
  AudioPlayerStatus,
  getVoiceConnection,
  createAudioResource,
} from "@discordjs/voice";
import { ensureVoiceConnection, radioStates } from "./radio";
import { isInVoice } from "./voice";
import { logger } from "../lib/logger";
import {
  tryAutoPick,
  parseLrc,
  deduplicateCandidates,
  sortCandidatesByOriginality,
  filterRemixCandidates,
  sortByPrimaryArtistRelevance,
  searchCandidates,
  type LrcLine,
} from "./karaoke-lyrics-search.js";
import { searchYouTube, streamYouTube, type YtTrack } from "./karaoke-youtube.js";
import {
  nextFinishMessage,
  getKaraokeOffset,
  karaokeSessions,
  karaokeQueues,
  getGuildKaraokeSource,
  cleanupKaraokeAudio,
  stopKaraokeSession,
  type KaraokeSession,
} from "./karaoke-state.js";
import { buildWaitEmbed, buildReadyEmbed, buildLyricsEmbed } from "./karaoke-embeds.js";

/** Auto-launch the next queued song when the current session ends. */
async function processKaraokeQueue(guildId: string): Promise<void> {
  const queue = karaokeQueues.get(guildId);
  if (!queue || queue.length === 0) return;

  const next = queue.shift()!;
  if (queue.length === 0) karaokeQueues.delete(guildId);

  await startKaraokeFromQueue(next.message, next.query, guildId);
}

async function startKaraokeFromQueue(message: Message, query: string, guildId: string): Promise<void> {
  if (!message.channel.isSendable()) {
    logger.warn({ channelId: message.channelId, guildId }, "Skipping queued karaoke track in a non-sendable channel");
    await processKaraokeQueue(guildId);
    return;
  }
  const notifyMsg = await message.channel.send({ embeds: [buildWaitEmbed(`🎵 Up next — searching **${query}**…`)] }) as Message;

  const { synced: rawSynced } = await searchCandidates(query);
  const candidates = sortByPrimaryArtistRelevance(sortCandidatesByOriginality(filterRemixCandidates(deduplicateCandidates(rawSynced))), query);

  if (candidates.length === 0) {
    const remaining = karaokeQueues.get(guildId)?.length ?? 0;
    await notifyMsg.edit({
      embeds: [new EmbedBuilder().setColor(0xed4245).setTitle("🎤 Skipped")
        .setDescription(`❌ No synced lyrics found for **${query}**.${remaining > 0 ? " Loading next song…" : ""}`)],
    });
    await processKaraokeQueue(guildId);
    return;
  }

  const chosen = tryAutoPick(query, candidates) ?? candidates[0]!;
  const lrcData = {
    lines: parseLrc(chosen.syncedLyrics!),
    title: chosen.trackName,
    artist: chosen.artistName,
    duration: chosen.duration ?? 0,
  };

  await launchKaraoke(message, notifyMsg, lrcData, guildId, query);
}

// ── Lyrics loop ───────────────────────────────────────────────────────────────

function getCurrentLineIndex(lines: LrcLine[], elapsed: number): number {
  let idx = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.time <= elapsed) idx = i;
    else break;
  }
  return idx;
}

function startLyricsLoop(session: KaraokeSession): void {
  session.intervalId = setInterval(async () => {
    if (session.stopped) { clearInterval(session.intervalId!); return; }

    const elapsed = (Date.now() - session.startTime) / 1000;
    const idx = getCurrentLineIndex(session.lines, elapsed);
    if (idx === session.lastEditedIdx) return;
    session.lastEditedIdx = idx;

    try {
      await session.embedMessage.edit({ content: "", embeds: [buildLyricsEmbed(session, idx)] });
    } catch (err) {
      logger.warn({ err }, "Karaoke embed edit failed");
    }

    const last = session.lines[session.lines.length - 1];
    if (last && elapsed > last.time + 8) {
      stopKaraokeSession(session.guildId);
      const hasQueue = (karaokeQueues.get(session.guildId)?.length ?? 0) > 0;
      session.embedMessage.edit({
        content: "",
        embeds: [new EmbedBuilder().setColor(0x57f287).setTitle("🎤 Karaoke finished!").setDescription(`**${session.songTitle}** by ${session.artistName}\n\n${nextFinishMessage()}`).setFooter({ text: hasQueue ? "🎵 Loading next song in queue…" : "Use !karaoke <song> to sing another one!" })],
      }).catch(() => null);
      void processKaraokeQueue(session.guildId);
    }
  }, 1500);
}

// ── Reaction-based fallback (no audio) ───────────────────────────────────────

function startReactionSync(waitMsg: Message, lrcData: { lines: LrcLine[]; title: string; artist: string; duration: number }, guildId: string): void {
  // Auto-start immediately — no need to wait for ▶️
  const session: KaraokeSession = {
    guildId, lines: lrcData.lines, embedMessage: waitMsg,
    startTime: Date.now(), intervalId: null, stopped: false,
    songTitle: lrcData.title, artistName: lrcData.artist, lastEditedIdx: -1,
  };
  karaokeSessions.set(guildId, session);
  waitMsg.edit({ content: "", embeds: [buildLyricsEmbed(session, 0)] }).catch(() => null);
  startLyricsLoop(session);

  const stopCollector = waitMsg.createReactionCollector({
    filter: (r: MessageReaction, u: User) => r.emoji.name === "⏹" && !u.bot,
    time: 90 * 60 * 1000,
    max: 1,
  });
  stopCollector.on("collect", () => {
    const s = karaokeSessions.get(guildId);
    if (!s || s.stopped) return;
    stopKaraokeSession(guildId);
    karaokeQueues.delete(guildId);
    waitMsg.edit({ content: "", embeds: [new EmbedBuilder().setColor(0x9b59b6).setTitle("🎤 Karaoke stopped").setDescription(`**${lrcData.title}** by ${lrcData.artist}\n\nThanks for singing! 🎶`).setFooter({ text: "Use !karaoke <song> to start a new session" })] }).catch(() => null);
  });
}

// ── Attach lyrics to currently-playing YouTube audio ─────────────────────────

/**
 * Start a karaoke lyrics overlay on the audio ALREADY playing in the voice channel.
 * Does NOT stop/restart the player — just syncs the lyrics from the given start time.
 */
export async function attachLyricsToCurrentAudio(
  message: Message,
  waitMsg: Message,
  lrcData: { lines: LrcLine[]; title: string; artist: string; duration: number },
  guildId: string,
  audioStartTime: number,
): Promise<void> {
  if (lrcData.lines.length === 0) {
    await waitMsg.edit({
      embeds: [new EmbedBuilder().setColor(0xed4245).setTitle("🎤 Empty lyrics")
        .setDescription(`❌ The lyrics for **${lrcData.title}** appear empty. Try another song.`)],
    });
    return;
  }

  // Stop any existing karaoke session (without touching the audio player)
  stopKaraokeSession(guildId);

  const session: KaraokeSession = {
    guildId,
    lines: lrcData.lines,
    embedMessage: waitMsg,
    startTime: audioStartTime,
    intervalId: null,
    stopped: false,
    songTitle: lrcData.title,
    artistName: lrcData.artist,
    lastEditedIdx: -1,
  };
  karaokeSessions.set(guildId, session);

  const elapsed = (Date.now() - audioStartTime) / 1000;
  const currentIdx = getCurrentLineIndex(lrcData.lines, elapsed);

  const embed = buildLyricsEmbed(session, currentIdx).addFields(
    { name: "🎵 Source", value: "Current playback (synced ✨)", inline: true },
  );
  await waitMsg.edit({ content: "", embeds: [embed] }).catch(() => null);
  await waitMsg.react("⏹").catch(() => null);

  const stopCollector = waitMsg.createReactionCollector({
    filter: (r: MessageReaction, u: User) => r.emoji.name === "⏹" && !u.bot,
    time: 90 * 60 * 1000,
    max: 1,
  });
  stopCollector.on("collect", () => {
    const s = karaokeSessions.get(guildId);
    if (!s || s.stopped) return;
    stopKaraokeSession(guildId);
    karaokeQueues.delete(guildId);
    waitMsg.edit({
      content: "",
      embeds: [new EmbedBuilder().setColor(0x9b59b6).setTitle("🎤 Karaoke stopped")
        .setDescription(`**${lrcData.title}** by ${lrcData.artist}\n\nThanks for singing! 🎶`)
        .setFooter({ text: "Use !karaoke <song> to start a new session" })],
    }).catch(() => null);
  });

  startLyricsLoop(session);
}

// ── Shared karaoke launch (SoundCloud search + audio streaming) ───────────────

export async function launchKaraoke(
  message: Message,
  waitMsg: Message,
  lrcData: { lines: LrcLine[]; title: string; artist: string; duration: number },
  guildId: string,
  originalQuery: string,
): Promise<void> {
  if (lrcData.lines.length === 0) {
    await waitMsg.edit({
      embeds: [new EmbedBuilder()
        .setColor(0xed4245).setTitle("🎤 Empty lyrics")
        .setDescription(`❌ The lyrics for **${lrcData.title}** appear empty. Try another song.`)],
    });
    return;
  }

  const audioSource = getGuildKaraokeSource(guildId);
  const sourceLabel = audioSource === "soundcloud" ? "SoundCloud" : "YouTube";
  await waitMsg.edit({ embeds: [buildWaitEmbed(`✅ **${lrcData.title}** — *${lrcData.artist}*\n🎵 Searching audio on ${sourceLabel}…`, "Searching for the best audio source…")] });

  // Refresh voice state in case cache went stale during the lyrics search (can take 5-10s)
  if (message.member && !message.member.voice.channel && message.guild) {
    try { await message.guild.members.fetch(message.author.id); } catch { /* ignore */ }
  }
  const ready = await ensureVoiceConnection(message);
  if (!ready) { await waitMsg.edit({ content: "❌ You need to be in a voice channel. Join one and retry `!karaoke`.", components: [] }); return; }

  const radioState = radioStates.get(guildId);
  if (!radioState) { await waitMsg.edit("❌ Voice connection lost. Try again."); return; }

  const ytQueries = [`${lrcData.artist} ${lrcData.title} official audio`, `${lrcData.artist} ${lrcData.title}`, originalQuery];
  let ytTrack: YtTrack | null = null;
  for (const q of ytQueries) { ytTrack = await searchYouTube(q, 60, lrcData.title); if (ytTrack) break; }

  if (!ytTrack) {
    logger.warn({ originalQuery }, "YouTube not found — falling back to reaction sync");
    // Keep the voice connection alive so the bot stays in the channel with the user;
    // only destroy if no other voice activity (voice.ts player) is using it.
    radioState.player.stop();
    radioStates.delete(guildId);
    // Do NOT destroy the connection here — the bot should remain in the voice channel
    // even in reaction-sync mode so the user sees it present.
    await waitMsg.edit({ embeds: [buildReadyEmbed(lrcData.title, lrcData.artist, lrcData.lines.length, lrcData.duration)] });
    await waitMsg.react("⏹").catch(() => null);
    startReactionSync(waitMsg, lrcData, guildId);
    return;
  }

  try {
    const ytStream = await streamYouTube(ytTrack.url);
    if (!ytStream) throw new Error("YouTube stream returned null");
    const resource = createAudioResource(ytStream.stream, { inputType: ytStream.type });

    radioState.stationKey = null;
    radioState.youtubeTitle = `🎤 ${lrcData.title}`;
    radioState.youtubeUrl = ytTrack.url;
    radioState.queue = [];
    radioState.player.play(resource);

    radioState.player.once(AudioPlayerStatus.Playing, async () => {
      // Add the guild's audio offset so lyrics stay in sync with Discord's buffer delay
      const session: KaraokeSession = {
        guildId, lines: lrcData.lines, embedMessage: waitMsg,
        startTime: Date.now() + getKaraokeOffset(guildId), intervalId: null, stopped: false,
        songTitle: lrcData.title, artistName: lrcData.artist, lastEditedIdx: -1,
      };
      karaokeSessions.set(guildId, session);

      const dur = Math.floor(ytTrack!.durationMs / 1000);
      const embed = buildLyricsEmbed(session, 0).addFields(
        { name: "🎵 Source", value: "YouTube", inline: true },
        { name: "⏱ Duration", value: `${Math.floor(dur / 60)}:${(dur % 60).toString().padStart(2, "0")}`, inline: true },
      );
      if (ytTrack!.thumbnail) embed.setThumbnail(ytTrack!.thumbnail);
      await waitMsg.edit({ content: "", embeds: [embed] }).catch(() => null);
      await waitMsg.react("⏹").catch(() => null);

      const stopCollector = waitMsg.createReactionCollector({
        filter: (r: MessageReaction, u: User) => r.emoji.name === "⏹" && !u.bot,
        time: 90 * 60 * 1000, max: 1,
      });
      stopCollector.on("collect", () => {
        const s = karaokeSessions.get(guildId);
        if (!s || s.stopped) return;
        stopKaraokeSession(guildId);
        karaokeQueues.delete(guildId);
        cleanupKaraokeAudio(guildId);
        waitMsg.edit({ content: "", embeds: [new EmbedBuilder().setColor(0x9b59b6).setTitle("🎤 Karaoke stopped").setDescription(`**${lrcData.title}** by ${lrcData.artist}\n\nThanks for singing! 🎶`).setFooter({ text: "Use !karaoke <song> to start a new session" })] }).catch(() => null);
      });
      startLyricsLoop(session);
    });

    radioState.player.once("error", async (err) => {
      logger.error({ err }, "Karaoke SoundCloud playback error");
      stopKaraokeSession(guildId);
      cleanupKaraokeAudio(guildId);
      await waitMsg.edit({ embeds: [new EmbedBuilder().setColor(0xed4245).setTitle("🎤 Playback error").setDescription("❌ Audio playback failed. Trying next in queue…")] });
      await processKaraokeQueue(guildId);
    });

    radioState.player.once(AudioPlayerStatus.Idle, () => {
      const s = karaokeSessions.get(guildId);
      if (!s || s.stopped) return;
      stopKaraokeSession(guildId);
      cleanupKaraokeAudio(guildId);
      const hasQueue = (karaokeQueues.get(guildId)?.length ?? 0) > 0;
      waitMsg.edit({ content: "", embeds: [new EmbedBuilder().setColor(0x57f287).setTitle("🎤 Karaoke finished!").setDescription(`**${lrcData.title}** by ${lrcData.artist}\n\n${nextFinishMessage()}`).setFooter({ text: hasQueue ? "🎵 Loading next song in queue…" : "Use !karaoke <song> to start another!" })] }).catch(() => null);
      void processKaraokeQueue(guildId);
    });

  } catch (err) {
    logger.error({ err }, "Karaoke stream start error");
    stopKaraokeSession(guildId);
    if (!isInVoice(guildId)) getVoiceConnection(guildId)?.destroy();
    await waitMsg.edit({ embeds: [buildReadyEmbed(lrcData.title, lrcData.artist, lrcData.lines.length, lrcData.duration)] });
    await waitMsg.react("⏹").catch(() => null);
    startReactionSync(waitMsg, lrcData, guildId);
  }
}
