// Recherches YouTube en attente de choix : autorisation, sélection et navigation entre pages.
import { type Message } from "discord.js";
import { type SearchActor, searchActorAllowed } from "./audio-search-access.js";
import { queueInfoCache } from "./radio-stream.js";
import { buildSearchPage } from "./radio-youtube-search-pages.js";

// ── Search result picker ──────────────────────────────────────────────────────

export interface PendingSearchEntry {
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

export const pendingSearches = new Map<string, PendingSearchEntry>();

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
