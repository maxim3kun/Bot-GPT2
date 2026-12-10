// Lecture YouTube, effets sonores, recherche paginée et mise en file.
import { type Message, type TextChannel, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";
import { ytdlpStreamWithFx, ytdlpStream, ytdlpInfo, type YtInfo, cleanYouTubeTitle } from "../lib/ytdlp";
import { logger } from "../lib/logger";
import { authorizeAudioStream } from "./audio-playback-state.js";
import { createAudioResource, StreamType, AudioPlayerStatus, getVoiceConnection } from "@discordjs/voice";
import { setPlayingTrackAuthorization, playingTrackAuthorization, enqueueAuthorizedTrack } from "./audio-queue-access.js";
import { type SearchActor, searchActorAllowed } from "./audio-search-access.js";
import { isKnownArtist } from "./artist-cache.js";
import { radioStates, getGuildFx, clearIdleTimer, _activityCallback, _channelNameCallback, startIdleTimer } from "./radio-state.js";
import { preloadedStreamCache, maybeSaveArtistFromTitle, getPlay, queueInfoCache, preloadStream, prefetchTrackInfo, fastYouTubeSearch } from "./radio-stream.js";
import { disableNpButtonsForState, buildNowPlayingEmbed, buildNpButtonRows } from "./radio-embeds.js";
import { playNextFromQueue } from "./radio-queue-playback.js";
import { ensureVoiceConnection } from "./radio-voice-connection.js";

// Private: plays a YouTube URL immediately given an existing state + a message to edit
async function execPlayYoutube(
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

// ── Soundboard fast-play: skips search, goes direct to yt-dlp ────────────────
// Uses ytsearch1: prefix so yt-dlp resolves the search itself (no fastYouTubeSearch overhead).
// The dummy waitMsg swallows all Discord edits so nothing leaks into chat.
// resume: what to restart when the effect finishes playing.
export async function playSoundEffect(
  message: Message,
  urlOrQuery: string,
  resume?: { stationKey: string } | { youtubeUrl: string },
): Promise<void> {
  const ready = await ensureVoiceConnection(message);
  if (!ready) return;

  const guildId = message.guildId!;
  const state = radioStates.get(guildId);
  if (!state) return;

  // Store resume info BEFORE wiping state
  state.sbResume = resume && "youtubeUrl" in resume ? { ...resume, authorize: playingTrackAuthorization(state) } : resume ?? null;

  // Wipe current playback context (caller already stopped the player)
  state.stationKey = null;
  state.youtubeTitle = null;
  state.youtubeUrl = null;
  state.queue = [];
  state.queueMessages = [];
  state.paused = false;
  state.nowPlayingMsg = null;
  state.notifyChannel = message.channel as TextChannel;
  clearIdleTimer(state);

  // Build URL: real URL passes through; query gets ytsearch1: prefix for yt-dlp
  const url = urlOrQuery.startsWith("http") ? urlOrQuery : `ytsearch1:${urlOrQuery}`;

  // Silent dummy — all Discord edits from postNowPlaying are no-ops
  const dummy: Record<string, unknown> = {};
  dummy["edit"]   = async () => dummy;
  dummy["reply"]  = async () => dummy;
  dummy["delete"] = async () => {};
  const dummyMsg = dummy as unknown as Message;

  await execPlayYoutube(guildId, url, dummyMsg, undefined, undefined);
}

export async function playYoutube(
  message: Message,
  url: string,
  knownMeta?: { title: string; duration: number; thumbnail: string | null },
  authorize?: () => Promise<boolean>,
): Promise<void> {
  if (authorize && !await authorize()) return;
  if (!url.includes("youtube.com/") && !url.includes("youtu.be/")) {
    // Not a URL — treat as a search query
    await searchAndQueue(message, url, authorize);
    return;
  }

  const ready = await ensureVoiceConnection(message, () => playYoutube(message, url, knownMeta, authorize));
  if (!ready) return;

  const guildId = message.guildId!;
  const state = radioStates.get(guildId)!;
  state.notifyChannel = message.channel as TextChannel;

  // ── YouTube already playing → add to queue ────────────────────────────────
  if (state.youtubeTitle) {
    enqueueAuthorizedTrack(state.queue, url, authorize);
    state.queueMessages.push(null); // placeholder — updated below after fetch
    const pos = state.queue.length; // 1-indexed display position
    const qMsgIdx = pos - 1;        // 0-indexed position in queueMessages
    const waitMsg = await message.reply("⏳ Adding to queue…");
    try {
      // Use play-dl video_info (fast, in-process) and cache it for when the track plays
      const play = await getPlay();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const info = await (play.video_info(url) as Promise<any>).catch(() => null);
      const det = info?.video_details;
      const title: string = det?.title ?? "Unknown";
      const duration: number = det?.durationInSec ?? 0;
      const thumbnail: string | null = (det?.thumbnails as Array<{ url: string }>)?.[0]?.url ?? null;
      // Cache so playNextFromQueue can use it immediately when this track's turn comes
      queueInfoCache.set(url, { title: cleanYouTubeTitle(title), duration, thumbnail });
      // If this is the very next track, preload its audio stream now
      if (state.queue.length === 1) {
        preloadStream(url);
      }
      // Pre-fetch metadata for the track after this one too
      if (state.queue.length > 1) {
        prefetchTrackInfo(state.queue[state.queue.length - 2]!).catch(() => null);
      }
      const mins = Math.floor(duration / 60);
      const secs = duration % 60;
      const embed = new EmbedBuilder()
        .setColor(0x5865f2)
        .setTitle("📋 Added to Queue")
        .setURL(url)
        .setDescription(
          `**[${cleanYouTubeTitle(title)}](${url})**\n` +
          `\`${duration > 0 ? `${mins}:${secs.toString().padStart(2, "0")}` : "—"}\` • \`#${pos}\` • <@${message.author.id}>`
        )
        .setFooter({ text: "!queue  •  !skip" });
      await waitMsg.edit({ content: "", embeds: [embed] });
      // Store message for auto-deletion when this song starts playing
      if (qMsgIdx < state.queueMessages.length) state.queueMessages[qMsgIdx] = waitMsg;
      // Also auto-delete after 10 s so it doesn't clutter the channel
      setTimeout(() => waitMsg.delete().catch(() => null), 10_000);
    } catch {
      await waitMsg.edit(`Added to queue at position #${pos}.`);
      setTimeout(() => waitMsg.delete().catch(() => null), 8_000);
    }
    return;
  }

  // ── Radio playing → stop it, start YouTube immediately ───────────────────
  if (state.stationKey) {
    state.stationKey = null;
    state.player.stop();
    state.queue = [];
    state.queueMessages = [];
    state.queueName = null;
  }

  // ── Play immediately ───────────────────────────────────────────────────────
  // Reserve the title slot NOW — before any await — so concurrent !y calls queue instead of cutting.
  state.youtubeTitle = "Loading…";
  state.youtubeUrl = url;
  // Pre-warm yt-dlp before the Discord message round-trip (~200ms saved)
  preloadStream(url);
  const waitMsg = await message.reply("🎬 Loading…");
  try {
    await execPlayYoutube(guildId, url, waitMsg, message.author.id, knownMeta, authorize);
  } catch (err) {
    logger.error({ err, url }, "YouTube load error");
    await waitMsg.edit("❌ Failed to load the YouTube video. It may be private, age-restricted or unavailable.");
    radioStates.delete(guildId);
    getVoiceConnection(guildId)?.destroy();
  }
}

const MAX_PAGES = 3;

/**
 * Compute page slices so nav buttons and pick buttons all fit on one Discord row (max 5).
 * - Page with only ▶ or only ◀: 4 picks + 1 nav = 5 buttons
 * - Page with both ◀ and ▶: 3 picks + 2 nav = 5 buttons
 * - No nav at all: 4 picks
 * Max 3 pages → fetching 4+3+4 = 11 results is enough.
 */
function computePageSlices(totalResults: number): Array<{ start: number; count: number }> {
  if (totalResults <= 4) return [{ start: 0, count: totalResults }];

  const slices: Array<{ start: number; count: number }> = [];

  // Page 0: no ◀ → 4 picks (+ ▶ if more pages)
  slices.push({ start: 0, count: Math.min(4, totalResults) });

  const afterP0 = slices[0]!.count;
  if (afterP0 >= totalResults) return slices;

  const remaining = totalResults - afterP0;

  if (remaining <= 4) {
    // Only one more page (last, only ◀) → up to 4 picks
    slices.push({ start: afterP0, count: remaining });
  } else {
    // Middle page: both ◀ and ▶ → 3 picks to stay within 5 buttons
    slices.push({ start: afterP0, count: 3 });
    const afterP1 = afterP0 + 3;
    const remaining2 = totalResults - afterP1;
    if (remaining2 > 0) {
      // Last page: only ◀ → up to 4 picks
      slices.push({ start: afterP1, count: Math.min(4, remaining2) });
    }
  }

  return slices.slice(0, MAX_PAGES);
}

function buildSearchPage(
  results: Array<{ url: string; title: string; duration: number; thumbnail: string | null }>,
  page: number,
  msgId: string,
  slices: Array<{ start: number; count: number }>,
): { embed: EmbedBuilder; components: ActionRowBuilder<ButtonBuilder>[] } {
  const totalPages = slices.length;
  const slice = slices[page]!;
  const pageResults = results.slice(slice.start, slice.start + slice.count);

  const hasPrev = page > 0;
  const hasNext = page < totalPages - 1;

  const description = pageResults.map((r, i) => {
    const mins = Math.floor(r.duration / 60);
    const secs = r.duration % 60;
    const dur = r.duration > 0 ? `${mins}:${secs.toString().padStart(2, "0")}` : "—";
    return `**${i + 1}.** ${r.title}   *${dur}*`;
  }).join("\n");

  const pageLabel = totalPages > 1 ? `Page ${page + 1}/${totalPages} • ` : "";
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle("🔍 Search results")
    .setDescription(description)
    .setFooter({ text: `${pageLabel}Click a number to play • expires in 2 min` });

  // Single row: [◀?] [1] [2] [3] [4?] [▶?]
  const buttons: ButtonBuilder[] = [];

  if (hasPrev) {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`yt:nav:prev:${msgId}`)
        .setLabel("◀")
        .setStyle(ButtonStyle.Primary),
    );
  }
  pageResults.forEach((_, i) => {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`yt:pick:${i}:${msgId}`)
        .setLabel(String(i + 1))
        .setStyle(ButtonStyle.Secondary),
    );
  });
  if (hasNext) {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`yt:nav:next:${msgId}`)
        .setLabel("▶")
        .setStyle(ButtonStyle.Primary),
    );
  }

  return {
    embed,
    components: [new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons)],
  };
}

// ── Search result picker ──────────────────────────────────────────────────────

interface PendingSearchEntry {
  results: Array<{ url: string; title: string; duration: number; thumbnail: string | null }>;
  message: Message;
  requestedBy: string;
  originalQuery: string;
  expires: ReturnType<typeof setTimeout>;
  page: number;
  loadMsg: Message;
  slices: Array<{ start: number; count: number }>;
  authorize?: () => Promise<boolean>;
  expiresAt: number;
}

const pendingSearches = new Map<string, PendingSearchEntry>();

export function canUsePendingSearch(msgId: string, actor: SearchActor): boolean {
  const ps = pendingSearches.get(msgId);
  return searchActorAllowed(ps ? { userId: ps.requestedBy, guildId: ps.message.guildId, channelId: ps.message.channelId,
    messageId: ps.loadMsg.id, expiresAt: ps.expiresAt } : undefined, actor);
}

/** Called by the bot.ts button handler when the user clicks a search result (localIdx = position on current page). */
export function consumePendingSearch(msgId: string, localIdx: number, actor: SearchActor): {
  pick: { url: string; title: string; duration: number; thumbnail: string | null };
  message: Message;
  requestedBy: string;
  originalQuery: string;
  authorize?: () => Promise<boolean>;
} | null {
  if (!canUsePendingSearch(msgId, actor)) return null;
  const ps = pendingSearches.get(msgId);
  if (!ps) return null;
  const slice = ps.slices[ps.page];
  if (!slice || !Number.isInteger(localIdx) || localIdx < 0 || localIdx >= slice.count) return null;
  const globalIdx = slice.start + localIdx;
  if (globalIdx < 0 || globalIdx >= ps.results.length) return null;
  clearTimeout(ps.expires);
  pendingSearches.delete(msgId);
  const basePick = ps.results[globalIdx]!;
  const cached = queueInfoCache.get(basePick.url);
  const pick = cached
    ? { url: basePick.url, title: cached.title, duration: cached.duration, thumbnail: cached.thumbnail }
    : basePick;
  return { pick, message: ps.message, requestedBy: ps.requestedBy, originalQuery: ps.originalQuery, authorize: ps.authorize };
}

/** Called by the bot.ts button handler when the user clicks ◀ or ▶ to navigate pages. */
export async function navigateSearch(msgId: string, dir: "prev" | "next", actor: SearchActor): Promise<void> {
  if (!canUsePendingSearch(msgId, actor) || !["prev", "next"].includes(dir)) return;
  const ps = pendingSearches.get(msgId);
  if (!ps) return;
  const newPage = dir === "next" ? ps.page + 1 : ps.page - 1;
  if (newPage < 0 || newPage >= ps.slices.length) return;
  ps.page = newPage;
  const { embed, components } = buildSearchPage(ps.results, newPage, msgId, ps.slices);
  await ps.loadMsg.edit({ content: "", embeds: [embed], components }).catch(() => null);
}

export async function searchAndQueue(message: Message, query: string, authorize?: () => Promise<boolean>, autoplay = true): Promise<void> {
  if (!query.trim()) {
    await message.reply("❓ Provide keywords.\nExample: `!y stromae papaoutai`");
    return;
  }

  const loadMsg = await message.reply("🔍 Searching…");

  let results: { url: string; title: string; duration: number; channel: string | null; isLive?: boolean }[];
  try {
    // Fetch 15 candidates so we have enough after filtering out compilations/mixes
    results = await fastYouTubeSearch(query, 15);
  } catch (err) {
    logger.error({ err, query }, "YouTube search error");
    await loadMsg.edit("❌ Search failed. Please try again.");
    return;
  }

  if (results.length === 0) {
    await loadMsg.edit("❌ No results found.");
    return;
  }

  // Filter out long videos (compilations, mixes, full albums — anything > 15 min)
  const MAX_SINGLE_TRACK_SECS = 15 * 60;
  // Exclude live streams — they have no fixed duration and break queue playback; use !live instead
  const noLive = results.filter(r => !r.isLive);
  // Prefer results with a known duration under 15 min (excludes livestreams and broken entries)
  const withDuration = noLive.filter(r => r.duration > 0 && r.duration <= MAX_SINGLE_TRACK_SECS);
  // Fallback: if too few good results, include unknown-duration ones but still drop >15 min
  const pool = withDuration.length >= 2
    ? withDuration
    : noLive.filter(r => r.duration === 0 || r.duration <= MAX_SINGLE_TRACK_SECS);

  // Clean titles and cap at 11 (3 pages: 4 + 3 + 4)
  const cleaned = pool.slice(0, 11).map(r => ({
    ...r,
    title: cleanYouTubeTitle(r.title),
    thumbnail: null as string | null,
  }));
  if (!cleaned.length) { await loadMsg.edit("Aucun résultat musical exploitable."); return; }
  if (autoplay && authorize && !await authorize()) { await loadMsg.edit("La recherche n’est plus autorisée."); return; }

  // Auto-play heuristic:
  // - 3+ words → specific enough (e.g. "David Guetta Titanium") → play #1 directly
  // - 2 words → could be "Artist Song" (Gims Bella) OR "Firstname Lastname" (David Guetta)
  //   → check if word 2 appears in the *song* part of the top result's title (after " - ")
  //   → if yes: it's artist+song → auto-play; if no: it's just an artist → picker
  // - 1 word → always show picker
  const words = query.trim().split(/\s+/).filter(w => w.length > 1);
  const wordCount = words.length;

  if (autoplay && wordCount >= 3) {
    const sel = cleaned[0]!;
    await loadMsg.delete().catch(() => null);
    await playYoutube(message, sel.url, { title: sel.title, duration: sel.duration, thumbnail: null }, authorize);
    return;
  }

  if (autoplay && wordCount === 2) {
    const sel = cleaned[0]!;
    const word1 = words[0] ?? "";
    const word2 = (words[1] ?? "").toLowerCase();
    const titleLower = sel.title.toLowerCase();
    const dashIdx = titleLower.indexOf(" - ");

    // Known artist cache: if word1 is a recognized artist, word2 must be the song → auto-play
    if (isKnownArtist(word1)) {
      await loadMsg.delete().catch(() => null);
      await playYoutube(message, sel.url, { title: sel.title, duration: sel.duration, thumbnail: null }, authorize);
      return;
    }

    if (dashIdx !== -1) {
      const artistPart = titleLower.slice(0, dashIdx);
      const songPart   = titleLower.slice(dashIdx + 3);
      // word2 is in song part but NOT in artist part → it's a song title → auto-play
      if (songPart.includes(word2) && !artistPart.includes(word2)) {
        await loadMsg.delete().catch(() => null);
        await playYoutube(message, sel.url, { title: sel.title, duration: sel.duration, thumbnail: null }, authorize);
        return;
      }
    }
    // Otherwise fall through to picker
  }

  // 1-word query, or 2-word artist name → show a picker so the user can choose
  const allResults = cleaned;
  const slices = computePageSlices(allResults.length);
  const { embed, components } = buildSearchPage(allResults, 0, loadMsg.id, slices);

  await loadMsg.edit({ content: "", embeds: [embed], components });

  // Pre-warm yt-dlp for the top 3 results while the user reads the picker.
  // The user typically takes 3–10 s to choose — by then the stream is already buffered,
  // so audio starts almost instantly after the click.
  const warmCount = autoplay ? Math.min(3, allResults.length) : 0;
  for (let i = 0; i < warmCount; i++) {
    const r = allResults[i]!;
    preloadStream(r.url);
    // Also pre-fetch full metadata (real thumbnail, exact duration) in parallel
    if (!queueInfoCache.has(r.url)) {
      ytdlpInfo(r.url)
        .then(info => queueInfoCache.set(r.url, {
          title: cleanYouTubeTitle(info.title),
          duration: info.duration,
          thumbnail: info.thumbnail,
        }))
        .catch(() => null);
    }
  }

  // Expire after 2 min — remove buttons
  const expires = setTimeout(async () => {
    pendingSearches.delete(loadMsg.id);
    await loadMsg.edit({ embeds: [embed], components: [] }).catch(() => null);
  }, 120_000);

  pendingSearches.set(loadMsg.id, {
    results: allResults,
    message,
    requestedBy: message.author.id,
    originalQuery: query.trim(),
    expires,
    page: 0,
    loadMsg,
    slices,
    authorize,
    expiresAt: Date.now() + 120000,
  });
}
