import { Client, type AutocompleteInteraction } from "discord.js";
import { getMatchingArtists } from "./artist-cache";
import { transportCityAutocomplete } from "./transport-menu.js";
import { safeAutocompleteRespond } from "./interaction-error-reply.js";

// Autocomplete for the /bus city option and the /youtube artist/song
// options. Extracted from interaction-handlers.ts without behaviour changes.

export function registerAutocompleteHandler(client: Client): void {
// ── Autocomplete handler ─────────────────────────────────────────────────────
// Lazy play-dl loader (separate instance from radio's, used only for autocomplete)
let _acPlay: typeof import("play-dl") | null = null;
const getAcPlay = async (): Promise<typeof import("play-dl")> => {
  if (!_acPlay) _acPlay = await import("play-dl") as typeof import("play-dl");
  return _acPlay;
};

client.on("interactionCreate", async (interaction) => {
  if (!interaction.isAutocomplete()) return;
  try {
    await handleAutocomplete(interaction);
  } catch {
    // getFocused() and friends can throw before any branch runs; an
    // autocomplete interaction must still be answered (or expire quietly).
    await safeAutocompleteRespond(interaction, []);
  }
});

async function handleAutocomplete(interaction: AutocompleteInteraction): Promise<void> {
  if (interaction.commandName === "bus") {
    const focused = interaction.options.getFocused(true);
    if (focused.name !== "ville" || typeof focused.value !== "string" || focused.value.trim().length < 3) {
      await safeAutocompleteRespond(interaction, []);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const suggestions = await Promise.race([
        transportCityAutocomplete(focused.value),
        new Promise<[]>(resolve => {
          timer = setTimeout(() => resolve([]), 2_000);
          timer.unref();
        }),
      ]);
      await safeAutocompleteRespond(interaction, suggestions);
    } catch {
      await safeAutocompleteRespond(interaction, []);
    } finally {
      if (timer) clearTimeout(timer);
    }
    return;
  }
  if (interaction.commandName !== "youtube") return;

  const focused = interaction.options.getFocused(true);
  try {
    if (focused.name === "artist") {
      const query = focused.value.trim();
      if (!query) { await safeAutocompleteRespond(interaction, []); return; }

      // 1. Pull from local artist cache
      const cached = getMatchingArtists(query, 15).map(a => ({ name: a, value: a }));
      if (cached.length >= 20) { await safeAutocompleteRespond(interaction, cached.slice(0, 25)); return; }

      // 2. Supplement with YouTube channel names via play-dl
      try {
        const play = await getAcPlay();
        const results = await Promise.race([
          play.search(query, { source: { youtube: "video" }, limit: 10 }),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 2400)),
        ]);
        const channels = [
          ...new Set(
            (results as any[])
              .map((r: any) => (r.channel?.name as string | undefined)?.replace(/\s*-?\s*(Topic|VEVO|Official.*$)/i, "").trim())
              .filter((n): n is string => !!n && n.toLowerCase().includes(query.toLowerCase())),
          ),
        ].map(n => n.replace(/\b\w/g, c => c.toUpperCase()));

        const all = [...cached];
        for (const ch of channels) {
          if (!all.find(a => a.value.toLowerCase() === ch.toLowerCase())) all.push({ name: ch, value: ch });
        }
        await safeAutocompleteRespond(interaction, all.slice(0, 25));
      } catch {
        await safeAutocompleteRespond(interaction, cached.slice(0, 25));
      }
      return;
    }

    if (focused.name === "song") {
      const artist = interaction.options.getString("artist") ?? "";
      const partial = focused.value.trim();
      const searchQ = [artist, partial].filter(Boolean).join(" ");
      if (!searchQ) { await safeAutocompleteRespond(interaction, []); return; }
      try {
        const play = await getAcPlay();
        const results = await Promise.race([
          play.search(searchQ, { source: { youtube: "video" }, limit: 8 }),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 2400)),
        ]);
        const choices = (results as any[])
          .filter((r: any) => r?.url && r?.title)
          .map((r: any) => ({ name: (r.title as string).slice(0, 100), value: r.url as string }))
          .slice(0, 25);
        await safeAutocompleteRespond(interaction, choices);
      } catch {
        await safeAutocompleteRespond(interaction, []);
      }
      return;
    }

    await safeAutocompleteRespond(interaction, []);
  } catch {
    await safeAutocompleteRespond(interaction, []);
  }
}
}
