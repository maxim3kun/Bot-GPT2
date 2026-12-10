// Lecture de la file d’attente YouTube (piste suivante, enchaînement, présence).
import { removeAuthorizedTrack, playAuthorizedQueuedStream, setPlayingTrackAuthorization } from "./audio-queue-access.js";
import { createAudioResource, StreamType, AudioPlayerStatus, getVoiceConnection } from "@discordjs/voice";
import { ytdlpStreamWithFx, ytdlpStream, ytdlpInfo, cleanYouTubeTitle } from "../lib/ytdlp";
import { type Message } from "discord.js";
import { logger } from "../lib/logger";
import { radioStates, getGuildFx, startIdleTimer, _activityCallback, _channelNameCallback } from "./radio-state.js";
import { prefetchTrackInfo, preloadStream, preloadedStreamCache, queueInfoCache, maybeSaveArtistFromTitle } from "./radio-stream.js";
import { buildNowPlayingEmbed, disableNpButtonsForState, buildNpButtonRows } from "./radio-embeds.js";

// ── Queue playback (internal) ─────────────────────────────────────────────────
export async function playNextFromQueue(guildId: string): Promise<void> {
  const state = radioStates.get(guildId);
  if (!state || state.queue.length === 0) return;

  const track = removeAuthorizedTrack(state.queue)!;
  const { url } = track;
  const previousResource = state.activeResource;
  const ownsTurn = () => radioStates.get(guildId) === state && state.activeResource === previousResource;
  const addedMsg = state.queueMessages.shift() ?? null;

  // Pre-fetch info AND pre-load audio stream for the next track in background
  if (state.queue.length > 0) {
    prefetchTrackInfo(state.queue[0]!).catch(() => null);
    preloadStream(state.queue[0]!); // spawn yt-dlp early so it's buffered
  }

  let queuedResource: ReturnType<typeof createAudioResource> | undefined;
  try {
    // Use pre-loaded stream if available (already buffering), else spawn fresh.
    // If a guild FX filter is active, skip the preload cache and pipe through FFmpeg instead.
    const fxFilterQ = getGuildFx(guildId);
    const preloaded = preloadedStreamCache.get(url);
    preloadedStreamCache.delete(url);
    if (fxFilterQ) preloaded?.destroy();
    const audioStream = fxFilterQ
      ? ytdlpStreamWithFx(url, fxFilterQ)
      : (preloaded ?? ytdlpStream(url));
    const resource = createAudioResource(audioStream, {
      inputType: fxFilterQ ? StreamType.Raw : StreamType.Arbitrary, inlineVolume: true,
    });
    queuedResource = resource;
    resource.volume?.setVolume(state.volume ?? 1.0);
    const result = await playAuthorizedQueuedStream({
      ...track, authorize: async () => {
        if (!ownsTurn()) return false;
        const allowed = !track.authorize || await track.authorize();
        return allowed && ownsTurn();
      },
    }, audioStream, async () => {
      const info = queueInfoCache.get(url) ?? await ytdlpInfo(url);
      const title = cleanYouTubeTitle(info.title);
      if (title === "Unknown" && info.duration === 0) throw Error("Unresolvable queued track");
      return { ...info, title };
    }, (_stream, info) => {
      if (!ownsTurn()) throw Error("Queue turn was superseded");
      state.activeResource = resource;
      state.stationKey = null;
      state.youtubeTitle = info.title;
      state.youtubeUrl = url;
      state.youtubeStartTime = Date.now();
      state.paused = false;
      setPlayingTrackAuthorization(state, track.authorize);
      state.player.play(resource);
    });
    if (!result.played) {
      resource.playStream.destroy();
      if (addedMsg) addedMsg.delete().catch(() => null);
      if (!ownsTurn()) return;
      state.notifyChannel?.send("Un morceau en attente n’a pas été joué : son autorisation n’est plus valable.").catch(() => null);
      if (state.queue.length) await playNextFromQueue(guildId);
      else { state.youtubeTitle = null; state.youtubeUrl = null; setPlayingTrackAuthorization(state); startIdleTimer(guildId); }
      return;
    }
    const { title: cleanTitle, duration, thumbnail } = result.metadata;
    const announce = async () => {
    if (radioStates.get(guildId) !== state || state.activeResource !== resource) return;
    maybeSaveArtistFromTitle(cleanTitle);
    _activityCallback?.(cleanTitle);
    _channelNameCallback?.(guildId, cleanTitle);

    if (state.notifyChannel) {
      const mins = Math.floor(duration / 60);
      const secs = duration % 60;
      const embed = buildNowPlayingEmbed({
        title: cleanTitle,
        url,
        duration: duration > 0 ? `${mins}:${secs.toString().padStart(2, "0")}` : "—",
        thumbnail: thumbnail ?? null,
        queueCount: state.queue.length,
      });
      if (addedMsg) addedMsg.delete().catch(() => null);
      await disableNpButtonsForState(state);
      const sent = await state.notifyChannel
        .send({ embeds: [embed], components: buildNpButtonRows(false) })
        .catch(() => null);
      state.nowPlayingMsg = (sent as Message | null);
    }
    };
    if (state.player.state.status === AudioPlayerStatus.Playing) await announce();
    else {
      const cleanup = () => {
        state.player.off(AudioPlayerStatus.Playing, onPlaying);
        state.player.off(AudioPlayerStatus.Idle, cleanup);
        state.player.off("error", cleanup);
      };
      const onPlaying = () => { cleanup(); announce().catch(err => logger.warn({ err }, "Queue playback announcement failed")); };
      state.player.once(AudioPlayerStatus.Playing, onPlaying);
      state.player.once(AudioPlayerStatus.Idle, cleanup);
      state.player.once("error", cleanup);
    }
  } catch (err) {
    queuedResource?.playStream.destroy();
    if (radioStates.get(guildId) !== state || state.activeResource !== previousResource && state.activeResource !== queuedResource) return;
    logger.error({ err, url }, "Queue playback error");
    if (state.queue.length > 0) {
      await playNextFromQueue(guildId);
    } else {
      radioStates.delete(guildId);
      getVoiceConnection(guildId)?.destroy();
    }
  }
}
