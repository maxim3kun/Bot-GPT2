// Lecture YouTube demandée (file d’attente, démarrage) et recherche avec lecture automatique ou choix paginé.
import { type Message, type TextChannel, EmbedBuilder } from "discord.js";
import { ytdlpInfo, cleanYouTubeTitle } from "../lib/ytdlp";
import { logger } from "../lib/logger";
import { getVoiceConnection } from "@discordjs/voice";
import { enqueueAuthorizedTrack } from "./audio-queue-access.js";
import { isKnownArtist } from "./artist-cache.js";
import { radioStates } from "./radio-state.js";
import { getPlay, queueInfoCache, preloadStream, prefetchTrackInfo, fastYouTubeSearch } from "./radio-stream.js";
import { ensureVoiceConnection } from "./radio-voice-connection.js";
import { execPlayYoutube } from "./radio-youtube-exec.js";
import { computePageSlices, buildSearchPage } from "./radio-youtube-search-pages.js";
import { pendingSearches } from "./radio-youtube-search-picker.js";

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
