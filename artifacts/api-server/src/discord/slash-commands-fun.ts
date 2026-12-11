// Commandes slash fun et génération : blagues, dés, karaoke, musique et image IA.
import { SlashCommandBuilder } from "discord.js";

export const FUN_SLASH_COMMANDS = [
  // ── Joke ──────────────────────────────────────────────────────────────────
  new SlashCommandBuilder()
    .setName("joke")
    .setDescription("Get a random joke")
    .addStringOption(opt =>
      opt.setName("lang").setDescription("Language")
        .addChoices(
          { name: "English",  value: "en" },
          { name: "Français", value: "fr" },
          { name: "Español",  value: "es" },
        ),
    )
    .toJSON(),

  // ── Roll ──────────────────────────────────────────────────────────────────
  new SlashCommandBuilder()
    .setName("roll")
    .setDescription("Roll a dice")
    .addIntegerOption(opt =>
      opt.setName("faces")
        .setDescription("Number of faces (default: 6)")
        .setMinValue(2)
        .setMaxValue(1000)
        .setRequired(false),
    )
    .toJSON(),

  // ── 8ball ─────────────────────────────────────────────────────────────────
  new SlashCommandBuilder()
    .setName("8ball")
    .setDescription("Ask the magic 8-ball a yes/no question")
    .addStringOption(opt =>
      opt.setName("question")
        .setDescription("Your question")
        .setRequired(true),
    )
    .toJSON(),

  // ── Trivia ────────────────────────────────────────────────────────────────
  new SlashCommandBuilder()
    .setName("trivia")
    .setDescription("Start a trivia quiz question (requires AI)")
    .toJSON(),

  // ── Karaoke ───────────────────────────────────────────────────────────────
  new SlashCommandBuilder()
    .setName("karaoke")
    .setDescription("Start karaoke with live synced lyrics")
    .addStringOption(opt =>
      opt.setName("song")
        .setDescription("Artist and song name (e.g. Ed Sheeran Shape of You)")
        .setRequired(true),
    )
    .toJSON(),

  // ── Music (Suno) ──────────────────────────────────────────────────────────
  new SlashCommandBuilder()
    .setName("music")
    .setDescription("Generate a song with Suno AI")
    .addStringOption(opt =>
      opt.setName("prompt")
        .setDescription("Describe the style and mood (e.g. lo-fi hip hop chill rainy day)")
        .setRequired(true),
    )
    .toJSON(),

  // ── Image (Cloudflare, optional Hugging Face fallback) ────────────────────
  new SlashCommandBuilder()
    .setName("image")
    .setDescription("Generate an image with AI")
    .addStringOption(opt =>
      opt.setName("description")
        .setDescription("Describe the image (e.g. a sunset over Paris at golden hour)")
        .setRequired(true),
    )
    .toJSON(),
] as const;
