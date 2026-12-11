// Pagination des résultats de recherche YouTube (découpage en pages et embed/boutons).
import { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";

const MAX_PAGES = 3;

/**
 * Compute page slices so nav buttons and pick buttons all fit on one Discord row (max 5).
 * - Page with only ▶ or only ◀: 4 picks + 1 nav = 5 buttons
 * - Page with both ◀ and ▶: 3 picks + 2 nav = 5 buttons
 * - No nav at all: 4 picks
 * Max 3 pages → fetching 4+3+4 = 11 results is enough.
 */
export function computePageSlices(totalResults: number): Array<{ start: number; count: number }> {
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

export function buildSearchPage(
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
