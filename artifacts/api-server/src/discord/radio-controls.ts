// Contrôles de lecture : skip, pause, stop, vote-skip, file, live et changement de station.
import { type Message, EmbedBuilder, type TextChannel } from "discord.js";
import { togglePlaybackState } from "./audio-playback-state.js";
import { getVoiceConnection, createAudioResource, StreamType, AudioPlayerStatus } from "@discordjs/voice";
import { enqueueAuthorizedTrack, playingTrackAuthorization } from "./audio-queue-access.js";
import { logger } from "../lib/logger";
import { ytdlpInfo, ytdlpStream, ytdlpSearch, cleanYouTubeTitle } from "../lib/ytdlp";
import { radioStates, _activityCallback, _channelNameCallback, clearIdleTimer, clearAloneTimer } from "./radio-state.js";
import { disableNpButtonsForState, buildRadioNpButtonRows, buildNowPlayingEmbed, buildNpButtonRows } from "./radio-embeds.js";
import { RADIO_STATIONS } from "./radio-stations.js";
import { fetchStream, queueInfoCache, getPlay } from "./radio-stream.js";
import { ensureVoiceConnection } from "./radio-voice-connection.js";
import { playNextFromQueue } from "./radio-queue-playback.js";

export async function skipYoutube(message: Message): Promise<void> {
  const guildId = message.guildId;
  if (!guildId) return;
  const state = radioStates.get(guildId);
  if (!state || !state.youtubeTitle) {
    await message.reply("❌ Nothing is currently playing.");
    return;
  }
  const skipped = state.youtubeTitle;
  skipCurrentTrack(guildId);
  if (state.queue.length > 0) {
    await message.reply(`⏭️ Skipped **${skipped}** — loading next…`);
  } else {
    await message.reply(`⏭️ Skipped **${skipped}** — queue is empty.`);
  }
}

/** Toggle pause/resume. Returns the new state or "not_playing". */
export function pauseToggle(guildId: string): "paused" | "resumed" | "not_playing" {
  return togglePlaybackState(radioStates.get(guildId));
}

/** Skip the current YouTube track (no message reply). Triggers Idle → next in queue or idle. */
export function skipCurrentTrack(guildId: string): string | null {
  const state = radioStates.get(guildId);
  if (!state || !state.youtubeTitle) return null;
  const title = state.youtubeTitle;
  state.youtubeTitle = null;
  state.youtubeUrl = null;
  state.youtubeStartTime = null;
  state.isLive = false;
  _activityCallback?.(null);
  _channelNameCallback?.(guildId, null);
  disableNpButtonsForState(state).catch(() => null);
  state.player.stop();
  return title;
}

/** Stop playback, disconnect, and clean up state for a guild. */
export function stopForGuild(guildId: string): boolean {
  const state = radioStates.get(guildId);
  if (!state) return false;
  clearIdleTimer(state);
  clearAloneTimer(state);
  disableNpButtonsForState(state).catch(() => null);
  state.player.stop();
  radioStates.delete(guildId);
  getVoiceConnection(guildId)?.destroy();
  return true;
}

/** Restart the currently playing YouTube track from the beginning. */
export async function rewindCurrentTrack(guildId: string, notifyMsg?: Message): Promise<boolean> {
  const state = radioStates.get(guildId);
  if (!state?.youtubeUrl || !state.youtubeTitle) return false;
  const url = state.youtubeUrl;
  const title = state.youtubeTitle;

  // Reset state for fresh play
  state.youtubeTitle = null;
  state.youtubeUrl = null;
  state.youtubeStartTime = null;
  enqueueAuthorizedTrack(state.queue, url, playingTrackAuthorization(state), true);
  state.queueMessages.unshift(null);
  state.player.stop(); // triggers Idle → playNextFromQueue picks up the URL

  logger.info({ guildId, url, title }, "DJ rewind");
  return true;
}

// ── Radio station navigation helpers ─────────────────────────────────────────

/** Returns the key of the next station in the same language as the current one. */
export function nextRadioStation(guildId: string): string | null {
  const state = radioStates.get(guildId);
  if (!state?.stationKey) return null;
  const currentKey = state.stationKey;
  const lang = RADIO_STATIONS[currentKey]?.lang;
  if (!lang) return null;
  const sameLang = Object.keys(RADIO_STATIONS).filter(k => RADIO_STATIONS[k]?.lang === lang);
  const idx = sameLang.indexOf(currentKey);
  return sameLang[(idx + 1) % sameLang.length] ?? null;
}

/** Switch to a different radio station using an existing message (from button handler). */
export async function execSwitchRadioStation(guildId: string, stationKey: string, replyMsg: Message): Promise<void> {
  const state = radioStates.get(guildId);
  if (!state) return;
  const station = RADIO_STATIONS[stationKey];
  if (!station) return;
  state.stationKey = stationKey;
  state.queue = [];
  state.queueMessages = [];
  try {
    const stream = await fetchStream(station.url);
    const resource = createAudioResource(stream, { inputType: StreamType.Arbitrary });
    state.player.play(resource);
    state.player.once(AudioPlayerStatus.Playing, async () => {
      state.paused = false;
      const embed = new EmbedBuilder()
        .setColor(0x57f287)
        .setTitle(`${station.emoji} Now playing — ${station.name}`)
        .addFields(
          { name: "Genre", value: station.genre, inline: true },
          { name: "Stop", value: "`!radio leave`", inline: true },
        )
        .setFooter({ text: "Switch station anytime with !radio <key>" });
      await replyMsg.edit({ content: "", embeds: [embed], components: buildRadioNpButtonRows(false) }).catch(() => null);
      state.nowPlayingMsg = replyMsg;
    });
  } catch (err) {
    logger.error({ err, stationKey }, "Radio switch error");
    await replyMsg.edit({ content: `❌ Failed to switch to **${station.name}**.` }).catch(() => null);
  }
}

// ── Vote skip ─────────────────────────────────────────────────────────────────

const activeVoteSkips = new Set<string>();

export async function startVoteSkip(message: Message): Promise<void> {
  const guildId = message.guildId;
  if (!guildId) return;

  const state = radioStates.get(guildId);
  if (!state?.youtubeTitle) {
    await message.reply("❌ Nothing is currently playing.");
    return;
  }

  if (activeVoteSkips.has(guildId)) {
    await message.reply("🗳️ A vote is already in progress, wait for it to finish!");
    return;
  }

  const voiceChannel = message.member?.voice.channel;
  if (!voiceChannel) {
    await message.reply("❌ You must be in a voice channel to start a vote.");
    return;
  }

  const humanMembers = voiceChannel.members.filter((m) => !m.user.bot);
  const totalHumans = humanMembers.size;

  if (totalHumans === 0) {
    await message.reply("❌ Nobody in the voice channel.");
    return;
  }

  // Only one person in the channel — instant skip, no vote needed
  if (totalHumans === 1) {
    const skipped = state.youtubeTitle;
    state.youtubeTitle = null;
    state.youtubeUrl = null;
    state.player.stop();
    const msg = state.queue.length > 0 ? "loading next track…" : "queue is empty.";
    await message.reply(`⏭️ Instant skip — **${skipped}** (only one in channel). ${msg}`);
    return;
  }

  const needed = Math.ceil(totalHumans / 2);
  const trackTitle = state.youtubeTitle;
  activeVoteSkips.add(guildId);

  const buildEmbed = (votes: number, color: number, title: string, desc?: string) =>
    new EmbedBuilder()
      .setColor(color)
      .setTitle(title)
      .setDescription(desc ?? `Skip **${trackTitle}** ?`)
      .addFields(
        { name: "Votes", value: `${votes}/${needed} needed`, inline: true },
        { name: "Present", value: `${totalHumans} humans`, inline: true },
      )
      .setFooter({ text: "React ✅ to vote  •  30 seconds" });

  const voteMsg = await message.reply({ embeds: [buildEmbed(0, 0xfee75c, "🗳️ Vote Skip")] });
  await voteMsg.react("✅").catch(() => null);

  const voted = new Set<string>();

  const collector = (voteMsg as unknown as {
    createReactionCollector: (opts: {
      filter: (r: { emoji: { name: string | null } }, u: { id: string; bot: boolean }) => boolean;
      time: number;
    }) => {
      on: (event: string, cb: (...args: unknown[]) => void) => void;
      stop: (reason?: string) => void;
    };
  }).createReactionCollector({
    filter: (r: { emoji: { name: string | null } }, u: { id: string; bot: boolean }) => {
      if (u.bot || r.emoji.name !== "✅") return false;
      return voiceChannel.members.has(u.id);
    },
    time: 30_000,
  });

  collector.on("collect", async (...args: unknown[]) => {
    const u = args[1] as { id: string };
    voted.add(u.id);
    // Update the embed live
    await voteMsg.edit({ embeds: [buildEmbed(voted.size, 0xfee75c, "🗳️ Vote Skip")] }).catch(() => null);
    if (voted.size >= needed) {
      (collector as unknown as { stop: (r: string) => void }).stop("passed");
    }
  });

  collector.on("end", async (...args: unknown[]) => {
    const reason = args[1] as string;
    activeVoteSkips.delete(guildId);
    const cur = radioStates.get(guildId);

    if (reason === "passed" && cur?.youtubeTitle === trackTitle) {
      cur.youtubeTitle = null;
      cur.youtubeUrl = null;
      cur.player.stop();
      const next = cur.queue.length > 0 ? " — loading next track…" : " — queue is empty.";
      await voteMsg.edit({
        embeds: [buildEmbed(
          voted.size, 0x57f287,
          "✅ Vote passed!",
          `**${trackTitle}** skipped by ${voted.size}/${totalHumans} vote${voted.size > 1 ? "s" : ""}.${next}`,
        )],
      }).catch(() => null);
    } else if (reason === "time") {
      await voteMsg.edit({
        embeds: [buildEmbed(
          voted.size, 0xed4245,
          "❌ Vote failed",
          `Not enough votes to skip **${trackTitle}** (${voted.size}/${needed} received).`,
        )],
      }).catch(() => null);
    }
  });
}

export function getQueueEmbed(guildId: string): EmbedBuilder | null {
  const state = radioStates.get(guildId);
  if (!state || (!state.youtubeTitle && state.queue.length === 0)) return null;

  const lines: string[] = [];
  if (state.youtubeTitle) {
    lines.push(`▶️ **[En cours]** ${state.youtubeTitle}`);
  }
  if (state.queue.length > 0) {
    state.queue.slice(0, 12).forEach((url, i) => {
      const cached = queueInfoCache.get(url);
      const label = cached
        ? `**${cached.title}** (${Math.floor(cached.duration / 60)}:${String(cached.duration % 60).padStart(2, "0")})`
        : `\`${url.match(/[?&]v=([^&]+)/)?.[1] ?? url.split("/").pop() ?? url}\``;
      lines.push(`${i + 2}. ${label}`);
    });
    if (state.queue.length > 12) lines.push(`… et ${state.queue.length - 12} autres`);
  }

  return new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle(`🎵 Queue — ${1 + state.queue.length} titre${state.queue.length !== 1 ? "s" : ""}`)
    .setDescription(lines.join("\n"))
    .setFooter({ text: "!skip  •  !y <titre>  •  !queue" });
}

export async function startQueue(message: Message, urls: string[], playlistName?: string): Promise<void> {
  if (urls.length === 0) {
    await message.reply("❌ The playlist is empty.");
    return;
  }

  const ready = await ensureVoiceConnection(message);
  if (!ready) return;

  const guildId = message.guildId!;
  const state = radioStates.get(guildId)!;
  state.stationKey = null;
  state.queue = urls.slice(1); // Rest of the queue after first video
  state.queueName = playlistName ?? null;
  state.notifyChannel = message.channel as TextChannel;

  const firstUrl = urls[0];
  const waitMsg = await message.reply(
    `🎵 Loading playlist **${playlistName ?? "queue"}** (${urls.length} video${urls.length !== 1 ? "s" : ""})...`,
  );

  try {
    const info = await ytdlpInfo(firstUrl);
    const { title, duration, thumbnail } = info;
    const audioStream = ytdlpStream(firstUrl);
    const resource = createAudioResource(audioStream, { inputType: StreamType.Arbitrary });

    state.youtubeTitle = title;
    state.youtubeUrl = firstUrl;
    state.player.play(resource);

    const mins = Math.floor(duration / 60);
    const secs = duration % 60;
    const embed = new EmbedBuilder()
      .setColor(0xed4245)
      .setTitle(`▶️ Now playing — ${playlistName ? `Playlist: ${playlistName}` : "Queue"}`)
      .setDescription(`**${title}**`)
      .addFields(
        { name: "Duration", value: `${mins}:${secs.toString().padStart(2, "0")}`, inline: true },
        { name: "Queue", value: state.queue.length > 0 ? `${state.queue.length} video${state.queue.length !== 1 ? "s" : ""} after this` : "Last video", inline: true },
      );
    if (thumbnail) embed.setThumbnail(thumbnail);
    await waitMsg.edit({ content: "", embeds: [embed] });

  } catch (err) {
    logger.error({ err, firstUrl }, "Playlist first video error");
    await waitMsg.edit("❌ Failed to load the first video. Skipping...");
    if (state.queue.length > 0) {
      await playNextFromQueue(guildId);
    }
  }
}

/** Play a live stream (YouTube Live or Twitch). Input can be a URL or a search query. */
export async function playLive(message: Message, input: string): Promise<void> {
  if (!input.trim()) {
    await message.reply("❓ Provide a URL or search query.\nExamples: `!live https://www.twitch.tv/channel`  •  `!live lofi girl`");
    return;
  }

  const isUrl = /^https?:\/\//.test(input) || input.includes("twitch.tv/") || input.includes("youtube.com/") || input.includes("youtu.be/");

  const ready = await ensureVoiceConnection(message, () => playLive(message, input));
  if (!ready) return;

  const guildId = message.guildId!;
  const state = radioStates.get(guildId)!;
  state.notifyChannel = message.channel as TextChannel;

  if (state.stationKey) {
    state.stationKey = null;
    state.player.stop();
    state.queue = [];
    state.queueName = null;
  }

  const waitMsg = await message.reply("🔴 Loading live stream…");

  let liveUrl: string | null = isUrl ? input : null;
  let liveTitle = "Live Stream";
  let liveThumbnail: string | null = null;

  if (!liveUrl) {
    try {
      const play = await getPlay();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const results: any[] = await play.search(input, { source: { youtube: "video" }, limit: 15 });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const liveResults = results.filter((v: any) => v.isLive || v.isLiveContent || v.durationInSec === 0);
      if (liveResults.length > 0) {
        liveUrl = liveResults[0].url as string;
        liveTitle = (liveResults[0].title as string) ?? "Live Stream";
      } else {
        // play-dl found no live results — fall back to yt-dlp which detects live reliably
        try {
          const ytResults = await ytdlpSearch(`${input} live`, 5);
          const ytLive = ytResults.filter(r => r.isLive || r.duration === 0);
          const pick = ytLive.length > 0 ? ytLive[0] : ytResults[0];
          if (pick) { liveUrl = pick.url; liveTitle = pick.title ?? "Live Stream"; }
        } catch { /* ignore */ }
      }
      if (!liveUrl) {
        await waitMsg.edit("❌ No live streams found for that query. Try a direct URL instead.");
        return;
      }
      await waitMsg.edit(`🔴 Found: **${liveTitle}** — connecting to stream…`);
    } catch (err) {
      logger.error({ err, input }, "Live stream search error");
      await waitMsg.edit("❌ Failed to search for live streams. Try a direct URL.");
      return;
    }
  }

  try {
    const audioStream = ytdlpStream(liveUrl);
    const resource = createAudioResource(audioStream, { inputType: StreamType.Arbitrary });

    clearIdleTimer(state);
    state.stationKey = null;
    state.youtubeTitle = liveTitle;
    state.youtubeUrl = liveUrl;
    state.youtubeStartTime = null;
    state.isLive = true;
    state.paused = false;
    state.requestedBy = message.author.id;

    await disableNpButtonsForState(state);
    state.nowPlayingMsg = waitMsg;

    state.player.play(resource);

    state.player.once(AudioPlayerStatus.Playing, async () => {
      try {
        const info = await ytdlpInfo(liveUrl!);
        liveTitle = cleanYouTubeTitle(info.title) || liveTitle;
        liveThumbnail = info.thumbnail;
      } catch {
        // ignore — use fallback title
      }

      const s = radioStates.get(guildId);
      if (s) { s.youtubeTitle = liveTitle; }
      _activityCallback?.(liveTitle);
      _channelNameCallback?.(guildId, liveTitle);

      const embed = buildNowPlayingEmbed({
        title: liveTitle,
        url: liveUrl!,
        duration: "🔴 LIVE",
        thumbnail: liveThumbnail,
        requestedBy: message.author.id,
        isLive: true,
      });
      await waitMsg.edit({ content: "", embeds: [embed], components: buildNpButtonRows(false) });
      const s2 = radioStates.get(guildId);
      if (s2) s2.nowPlayingMsg = waitMsg;
    });

    state.player.once("error", async (err: Error) => {
      logger.error({ err, url: liveUrl }, "Live stream playback error");
      const s = radioStates.get(guildId);
      if (s?.nowPlayingMsg === waitMsg) s.nowPlayingMsg = null;
      await waitMsg.edit({ content: "❌ Failed to play the live stream. The stream may have ended or the URL is invalid.", components: [] });
    });

  } catch (err) {
    logger.error({ err, input }, "Live stream load error");
    await waitMsg.edit("❌ Failed to load the live stream. Make sure the URL is valid and the stream is currently live.");
    state.isLive = false;
  }
}
