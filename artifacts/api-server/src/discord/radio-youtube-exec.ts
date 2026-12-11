// Exécution immédiate d’une lecture YouTube (flux yt-dlp, barre de chargement, embed).
import { type Message } from "discord.js";
import { ytdlpStreamWithFx, ytdlpStream, ytdlpInfo, type YtInfo, cleanYouTubeTitle } from "../lib/ytdlp";
import { logger } from "../lib/logger";
import { authorizeAudioStream } from "./audio-playback-state.js";
import { createAudioResource, StreamType, AudioPlayerStatus } from "@discordjs/voice";
import { setPlayingTrackAuthorization } from "./audio-queue-access.js";
import { radioStates, getGuildFx, clearIdleTimer, _activityCallback, _channelNameCallback, startIdleTimer } from "./radio-state.js";
import { preloadedStreamCache, maybeSaveArtistFromTitle } from "./radio-stream.js";
import { disableNpButtonsForState, buildNowPlayingEmbed, buildNpButtonRows } from "./radio-embeds.js";
import { playNextFromQueue } from "./radio-queue-playback.js";

// Private: plays a YouTube URL immediately given an existing state + a message to edit
export async function execPlayYoutube(
  guildId: string,
  url: string,
  waitMsg: Message,
  requestedBy?: string,
  knownMeta?: { title: string; duration: number; thumbnail: string | null },
  authorize?: () => Promise<boolean>,
): Promise<void> {
  const state = radioStates.get(guildId);
  if (!state) return;

  // 🚀 Start yt-dlp immediately — while Discord API calls below are in flight, it's already running.
  // If a guild FX filter is active, pipe the stream through FFmpeg before handing to Discord.
  const fxFilter = getGuildFx(guildId);
  const audioStream = fxFilter
    ? ytdlpStreamWithFx(url, fxFilter)
    : (preloadedStreamCache.get(url) ?? ytdlpStream(url));
  if (!fxFilter) preloadedStreamCache.delete(url);

  // Info fetch runs in parallel with stream startup (skipped when metadata already known).
  // Go straight to yt-dlp — play-dl is unreliable on YouTube and adds serial latency when it fails.
  const infoPromise: Promise<{ title: string; duration: number; thumbnail: string | null }> = knownMeta
    ? Promise.resolve(knownMeta)
    : ytdlpInfo(url).catch((): YtInfo => ({ title: "Unknown", duration: 0, thumbnail: null }));

  // Discord API calls — these overlap with yt-dlp startup time above
  await disableNpButtonsForState(state);

  clearIdleTimer(state);
  state.stationKey = null;
  state.youtubeTitle = "Loading…";
  state.youtubeUrl = url;
  state.isLive = false;
  state.nowPlayingMsg = waitMsg;
  state.paused = false;
  state.requestedBy = requestedBy ?? null;

  // ── Loading bar animation ─────────────────────────────────────────────────
  const FILL_FRAMES = [
    "▱▱▱▱▱▱▱▱▱▱", "▰▱▱▱▱▱▱▱▱▱", "▰▰▱▱▱▱▱▱▱▱", "▰▰▰▱▱▱▱▱▱▱",
    "▰▰▰▰▱▱▱▱▱▱", "▰▰▰▰▰▱▱▱▱▱", "▰▰▰▰▰▰▱▱▱▱", "▰▰▰▰▰▰▰▱▱▱",
    "▰▰▰▰▰▰▰▰▱▱", "▰▰▰▰▰▰▰▰▰▱", "▰▰▰▰▰▰▰▰▰▰",
  ];
  // Pulse frames shown after the bar fills if audio hasn't started yet
  const PULSE_FRAMES = [
    "▰▰▰▰▰▱▱▱▱▱", "▱▰▰▰▰▰▱▱▱▱", "▱▱▰▰▰▰▰▱▱▱", "▱▱▱▰▰▰▰▰▱▱",
    "▱▱▱▱▰▰▰▰▰▱", "▱▱▱▱▱▰▰▰▰▰", "▱▱▱▱▰▰▰▰▰▱", "▱▱▱▰▰▰▰▰▱▱",
    "▱▱▰▰▰▰▰▱▱▱", "▱▰▰▰▰▰▱▱▱▱",
  ];
  let loadFrame = 0;
  let pulsing = false;
  let pulseFrame = 0;
  const loadStartTime = Date.now();
  const MIN_BAR_MS = 600; // show bar for at least 0.6 s before showing embed
  // Show first frame immediately so the bar is visible even on fast preloaded streams
  await waitMsg.edit(`🎬 Loading… ${FILL_FRAMES[0]}`).catch(() => null);
  const loadInterval = setInterval(async () => {
    if (pulsing) {
      // Scroll the pulse window to show progress is still happening
      pulseFrame = (pulseFrame + 1) % PULSE_FRAMES.length;
      await waitMsg.edit(`🎬 Buffering… ${PULSE_FRAMES[pulseFrame]}`).catch(() => null);
    } else {
      loadFrame++;
      if (loadFrame >= FILL_FRAMES.length) {
        // Bar filled but audio hasn't started — switch to pulse mode
        pulsing = true;
        pulseFrame = 0;
        await waitMsg.edit(`🎬 Buffering… ${PULSE_FRAMES[0]}`).catch(() => null);
      } else {
        await waitMsg.edit(`🎬 Loading… ${FILL_FRAMES[loadFrame]}`).catch(() => null);
      }
    }
  }, 200);

  const postNowPlaying = async (title: string, duration: number, thumbnail: string | null) => {
    // Wait until the bar has been visible for the minimum time, then clear
    const elapsed = Date.now() - loadStartTime;
    if (elapsed < MIN_BAR_MS) await new Promise(r => setTimeout(r, MIN_BAR_MS - elapsed));
    clearInterval(loadInterval);
    const cleanTitle = cleanYouTubeTitle(title);
    const s = radioStates.get(guildId);
    if (s) { s.youtubeTitle = cleanTitle; s.youtubeStartTime = Date.now(); }
    maybeSaveArtistFromTitle(cleanTitle);
    _activityCallback?.(cleanTitle);
    _channelNameCallback?.(guildId, cleanTitle);
    const mins = Math.floor(duration / 60);
    const secs = duration % 60;
    const queueCount = radioStates.get(guildId)?.queue.length ?? 0;
    const embed = buildNowPlayingEmbed({
      title: cleanTitle,
      url,
      duration: duration > 0 ? `${mins}:${secs.toString().padStart(2, "0")}` : "—",
      thumbnail,
      requestedBy: requestedBy ?? undefined,
      queueCount,
    });
    await waitMsg.edit({ content: "", embeds: [embed], components: buildNpButtonRows(false) }).catch(() => null);
  };

  const onError = async (err: Error) => {
    clearInterval(loadInterval);
    logger.error({ err, url }, "YouTube playback error");
    state.nowPlayingMsg = null;
    await waitMsg.edit({ content: "❌ Playback error. The video may be unavailable or age-restricted.", components: [] }).catch(() => null);
  };

  if (!await authorizeAudioStream(audioStream, authorize)) {
    clearInterval(loadInterval);
    if (radioStates.get(guildId) === state && state.youtubeUrl === url && state.youtubeTitle === "Loading…") {
      state.youtubeTitle = null; state.youtubeUrl = null;
      if (!state.queue.length) startIdleTimer(guildId);
    }
    await waitMsg.edit({ content: "La lecture n’est plus autorisée. Aucune nouvelle lecture confirmée.", components: [] }).catch(() => null);
    return;
  }
  const resource = createAudioResource(audioStream, {
    inputType: fxFilter ? StreamType.Raw : StreamType.Arbitrary,
    inlineVolume: true,
  });
  resource.volume?.setVolume(state.volume ?? 1.0);
  state.activeResource = resource;
  setPlayingTrackAuthorization(state, authorize);
  state.player.play(resource);

  let started = false;

  const cleanup = () => {
    clearTimeout(bufferTimeout);
    state.player.off(AudioPlayerStatus.Playing, onPlaying);
    state.player.off(AudioPlayerStatus.Idle, onIdleBeforePlaying);
    state.player.off("error", onError);
  };

  const onPlaying = async () => {
    if (started) return;
    started = true;
    cleanup();
    try {
      const { title, duration, thumbnail } = await infoPromise;
      await postNowPlaying(title, duration, thumbnail);
    } catch (err) {
      logger.error({ err }, "postNowPlaying error (message may have been deleted)");
    }
  };

  // Player went Idle before ever playing → stream produced no audio (yt-dlp failed silently)
  const onIdleBeforePlaying = async () => {
    if (started) return;
    started = true;
    cleanup();
    clearInterval(loadInterval);
    logger.warn({ url }, "YouTube stream went idle before playing — likely bot-check or unavailable video");
    state.nowPlayingMsg = null;
    await waitMsg.edit({ content: "❌ Could not play this video. YouTube may be blocking the bot (cookies required) or the video is unavailable.", components: [] }).catch(() => null);
    if (state.queue.length > 0) playNextFromQueue(guildId).catch(() => null);
    else startIdleTimer(guildId);
  };

  // Hard timeout — if still buffering after 35s, give up
  const bufferTimeout = setTimeout(async () => {
    if (started) return;
    started = true;
    cleanup();
    state.player.stop();
    clearInterval(loadInterval);
    logger.warn({ url }, "YouTube stream timed out after 35s in buffering state");
    state.nowPlayingMsg = null;
    await waitMsg.edit({ content: "❌ Timed out — YouTube may be blocking requests from this server. Check your cookies (`YT_COOKIES`).", components: [] }).catch(() => null);
    if (state.queue.length > 0) playNextFromQueue(guildId).catch(() => null);
    else startIdleTimer(guildId);
  }, 35_000);

  state.player.once(AudioPlayerStatus.Playing, onPlaying);
  state.player.once(AudioPlayerStatus.Idle, onIdleBeforePlaying);
  state.player.once("error", onError);
}
