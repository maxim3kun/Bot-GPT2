import { Message, EmbedBuilder } from "discord.js";
import {
  cleanDisplayTitle,
  isVersionedTrack,
  type GeniusHit,
  type LrclibResult,
} from "./karaoke-lyrics-search.js";

// ── Reaction-based paginated song picker ─────────────────────────────────────

const MAX_SINGLE_PAGE = 6;
const PAGE_SIZE_MULTI = 4;
const MAX_PAGES = 5;
const EMOJIS_6 = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣"] as const;
const EMOJIS_4 = ["1️⃣", "2️⃣", "3️⃣", "4️⃣"] as const;

export async function runKaraokePicker(
  message: Message,
  pickMsg: Message,
  candidates: LrclibResult[],
): Promise<LrclibResult | null> {
  const isSinglePage = candidates.length <= MAX_SINGLE_PAGE;
  const pageSize   = isSinglePage ? MAX_SINGLE_PAGE : PAGE_SIZE_MULTI;
  const maxItems   = isSinglePage ? MAX_SINGLE_PAGE : MAX_PAGES * PAGE_SIZE_MULTI;
  const capped     = candidates.slice(0, maxItems);
  const totalPages = isSinglePage ? 1 : Math.min(MAX_PAGES, Math.ceil(capped.length / PAGE_SIZE_MULTI));
  const numberEmojis: readonly string[] = isSinglePage ? EMOJIS_6 : EMOJIS_4;

  let page = 0;

  const getPageItems = (p: number) => capped.slice(p * pageSize, (p + 1) * pageSize);

  const buildEmbed = (p: number) => {
    const items = getPageItems(p);
    const list  = items.map((r, i) => {
      const display = cleanDisplayTitle(r.trackName);
      const tag = isVersionedTrack(r.trackName) ? " ↪" : "";
      return `${numberEmojis[i]}${tag} **${display}** — *${r.artistName}*`;
    }).join("\n");
    const nav   = totalPages > 1 ? ` · ◀️ ▶️ to navigate` : "";
    return new EmbedBuilder()
      .setColor(0x9b59b6)
      .setTitle("🎤 Which song?")
      .setDescription(list)
      .setFooter({ text: `Page ${p + 1}/${totalPages}${nav} · ❌ to cancel · 60s timeout` });
  };

  await pickMsg.edit({ embeds: [buildEmbed(page)] });

  // Add all reactions once — no removeAll/re-add on navigation
  const firstPage = getPageItems(0);
  for (let i = 0; i < firstPage.length; i++) {
    await pickMsg.react(numberEmojis[i]!).catch(() => null);
  }
  if (totalPages > 1) {
    await pickMsg.react("◀️").catch(() => null);
    await pickMsg.react("▶️").catch(() => null);
  }
  await pickMsg.react("❌").catch(() => null);

  return new Promise<LrclibResult | null>((resolve) => {
    let resolved = false;

    const collector = pickMsg.createReactionCollector({
      filter: (r, u) => u.id === message.author.id && !u.bot,
      time: 60_000,
    });

    collector.on("collect", async (reaction, user) => {
      // Remove only the user's reaction — keep all others (no removeAll)
      await (reaction.users as unknown as { remove: (id: string) => Promise<void> })
        .remove(user.id)
        .catch(() => null);

      const emoji = reaction.emoji.name ?? "";

      if (emoji === "❌") {
        resolved = true;
        collector.stop("cancelled");
        resolve(null);
        return;
      }

      if (emoji === "▶️" && page < totalPages - 1) {
        page++;
        await pickMsg.edit({ embeds: [buildEmbed(page)] }).catch(() => null);
        return;
      }

      if (emoji === "◀️" && page > 0) {
        page--;
        await pickMsg.edit({ embeds: [buildEmbed(page)] }).catch(() => null);
        return;
      }

      const idx = (numberEmojis as string[]).indexOf(emoji);
      const items = getPageItems(page);
      if (idx !== -1 && idx < items.length) {
        resolved = true;
        collector.stop("selected");
        resolve(items[idx] ?? null);
      }
    });

    collector.on("end", (_c, _reason) => {
      if (!resolved) resolve(null);
      pickMsg.reactions.removeAll().catch(() => null);
    });
  });
}

// ── Genius picker — converts GeniusHit[] to the shared picker UI ─────────────

export async function runGeniusPicker(message: Message, pickMsg: Message, hits: GeniusHit[]): Promise<GeniusHit | null> {
  const pseudo: LrclibResult[] = hits.map(h => ({
    trackName: h.trackName,
    artistName: h.artistName,
    syncedLyrics: null,
    plainLyrics: null,
    duration: 0,
  }));
  const picked = await runKaraokePicker(message, pickMsg, pseudo);
  if (!picked) return null;
  return hits.find(h => h.trackName === picked.trackName && h.artistName === picked.artistName) ?? null;
}
