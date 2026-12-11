// Commandes slash vocales et radio : lecture en cours, file, say, radio.
import { SlashCommandBuilder } from "discord.js";

export const VOICE_SLASH_COMMANDS = [
  // ── Now Playing ───────────────────────────────────────────────────────────
  new SlashCommandBuilder()
    .setName("np")
    .setDescription("Show what is currently playing")
    .toJSON(),

  // ── Skip ──────────────────────────────────────────────────────────────────
  new SlashCommandBuilder()
    .setName("skip")
    .setDescription("Skip the current track")
    .toJSON(),

  // ── Stop ──────────────────────────────────────────────────────────────────
  new SlashCommandBuilder()
    .setName("stop")
    .setDescription("Stop playback and disconnect the bot from voice")
    .toJSON(),

  // ── Join ──────────────────────────────────────────────────────────────────
  new SlashCommandBuilder()
    .setName("join")
    .setDescription("Make the bot join your voice channel")
    .toJSON(),

  // ── Leave ─────────────────────────────────────────────────────────────────
  new SlashCommandBuilder()
    .setName("leave")
    .setDescription("Make the bot leave the voice channel")
    .toJSON(),

  // ── Queue ─────────────────────────────────────────────────────────────────
  new SlashCommandBuilder()
    .setName("queue")
    .setDescription("Show the current playback queue")
    .toJSON(),

  // ── Say ───────────────────────────────────────────────────────────────────
  new SlashCommandBuilder()
    .setName("say")
    .setDescription("Make the bot send a message in this channel")
    .addStringOption(opt =>
      opt.setName("text")
        .setDescription("The text to send")
        .setRequired(true),
    )
    .toJSON(),

  // ── Radio ─────────────────────────────────────────────────────────────────
  new SlashCommandBuilder()
    .setName("radio")
    .setDescription("Play a radio station or browse the station list")
    .addStringOption(opt =>
      opt.setName("station")
        .setDescription("Station key (e.g. nrj, heart, kexp) — leave empty for the full list")
        .setRequired(false),
    )
    .toJSON(),
] as const;
