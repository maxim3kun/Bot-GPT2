// Commandes slash musique : recherche et lecture YouTube.
import { SlashCommandBuilder } from "discord.js";

export const MUSIC_SLASH_COMMANDS = [
  // ── YouTube (autocomplete) ─────────────────────────────────────────────────
  new SlashCommandBuilder()
    .setName("youtube")
    .setDescription("Search and play a YouTube video by artist + song")
    .addStringOption(opt =>
      opt.setName("artist")
        .setDescription("Artist name (type to get suggestions)")
        .setRequired(true)
        .setAutocomplete(true),
    )
    .addStringOption(opt =>
      opt.setName("song")
        .setDescription("Song name (type to get suggestions)")
        .setRequired(true)
        .setAutocomplete(true),
    )
    .toJSON(),

  // ── Play (URL or search query) ─────────────────────────────────────────────
  new SlashCommandBuilder()
    .setName("play")
    .setDescription("Play a YouTube URL or search for a track")
    .addStringOption(opt =>
      opt.setName("query")
        .setDescription("YouTube URL or search query (e.g. Dua Lipa Levitating)")
        .setRequired(true),
    )
    .toJSON(),
] as const;
