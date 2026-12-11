import { EmbedBuilder, AttachmentBuilder } from "discord.js";
import { radioStates, RADIO_STATIONS, getVolume } from "./radio.js";
import { isDjLoopEnabled } from "./dj-state.js";

// ── DJ image helpers ──────────────────────────────────────────────────────────

/**
 * Returns the filename for the DJ image based on playback state.
 *  stopped.png  — nothing playing
 *  playing1.gif — 1 source active (radio OR youtube)
 *  playing2.gif — 2 sources simultaneously (soundboard effect over radio/youtube)
 */
export function getDjImageFilename(guildId: string): string {
  const state = radioStates.get(guildId);
  if (!state) return "stopped.png";
  // "Loading…" is a transient placeholder, not a real playing state
  const hasRealTitle = !!(state.youtubeTitle && state.youtubeTitle !== "Loading…");
  const isPlaying = !!(state.stationKey || hasRealTitle);
  if (!isPlaying) return "stopped.png";
  const twoDecks = !!(state.sbResume);
  return twoDecks ? "playing2.gif" : "playing1.gif";
}

/**
 * Returns an AttachmentBuilder for the DJ image so it works universally
 * (Replit, Railway, Docker) without needing a public HTTP URL.
 */
export function getDjImageFile(guildId: string): AttachmentBuilder {
  const filename = getDjImageFilename(guildId);
  // dist/index.mjs is one level below api-server root, so ../public/dj/ is correct
  const filePath = new URL(`../public/dj/${filename}`, import.meta.url).pathname;
  return new AttachmentBuilder(filePath, { name: filename });
}

// ── Volume helpers ─────────────────────────────────────────────────────────────

function volBar(vol: number): string {
  const pct = Math.round((vol / 2.0) * 10);
  const filled = "█".repeat(Math.min(pct, 10));
  const empty  = "░".repeat(Math.max(0, 10 - pct));
  return `${filled}${empty} **${Math.round(vol * 100)}%**`;
}

// ── DJ console embed ──────────────────────────────────────────────────────────

export function buildDjEmbed(guildId: string, highlightMsg?: string, imageFilename?: string): EmbedBuilder {
  const state  = radioStates.get(guildId);
  const loopOn = isDjLoopEnabled(guildId);
  const vol    = getVolume(guildId);

  const isIdle    = !state || (!state.stationKey && !state.youtubeTitle);
  const isPlaying = !isIdle && !state?.paused;

  // ── DECK line ─────────────────────────────────────────────────────────────
  let deckStatus: string;
  if (isIdle) {
    deckStatus = "⏹️  *Idle — ready to mix*";
  } else if (state?.paused) {
    if (state.stationKey) {
      const st = RADIO_STATIONS[state.stationKey];
      deckStatus = `⏸️  ${st ? `${st.emoji} **${st.name}**` : `📻 ${state.stationKey}`}`;
    } else {
      deckStatus = `⏸️  🎵 **${state.youtubeTitle}**`;
    }
  } else {
    if (state?.stationKey) {
      const st = RADIO_STATIONS[state.stationKey];
      deckStatus = `▶️  ${st ? `${st.emoji} **${st.name}**` : `📻 ${state.stationKey}`}`;
    } else {
      deckStatus = `▶️  🎵 **${state?.youtubeTitle ?? "Unknown"}**`;
    }
  }

  // ── MIX line (loop + volume) ───────────────────────────────────────────────
  const loopTag  = loopOn ? "🔁  " : "";
  const mixLine  = `${loopTag}🔊 ${volBar(vol)}`;

  // ── Queue preview ─────────────────────────────────────────────────────────
  const queueLen = state?.queue.length ?? 0;
  let queueSection = "";
  if (queueLen > 0) {
    queueSection = `\n**▐ QUEUE**   📋 **${queueLen}** track${queueLen > 1 ? "s" : ""} up next`;
  }

  // ── Requested by ─────────────────────────────────────────────────────────
  const reqLine = state?.requestedBy && !state.stationKey
    ? `\n**▐ DJ**        👤 <@${state.requestedBy}>`
    : "";

  // ── Idle guide ────────────────────────────────────────────────────────────
  const idleGuide = isIdle
    ? "\n*💡 Click **➕** to queue a YouTube track — or pick a station / pad below ↓*"
    : "";

  const lines: (string | null)[] = [
    highlightMsg ? `> ${highlightMsg}` : null,
    "",
    `**▐ DECK**   ${deckStatus}`,
    `**▐ MIX**    ${mixLine}`,
    queueSection  || null,
    reqLine       || null,
    idleGuide     || null,
  ];

  const desc = lines.filter(s => s !== null && s !== "").join("\n");

  const filename = imageFilename ?? getDjImageFilename(guildId);

  return new EmbedBuilder()
    .setColor(isIdle ? 0x2b2d31 : isPlaying ? 0x57f287 : 0x5865f2)
    .setTitle("🎚️  DJ Console")
    .setDescription(desc)
    .setImage(`attachment://${filename}`)
    .setFooter({ text: "⏮ restart · ▶/⏸ play-pause · ⏭ skip · 🔁 loop · ⏹ stop · ➕ add track" });
}
