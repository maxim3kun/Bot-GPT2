// Commandes slash générales : sondage et aide.
import { SlashCommandBuilder } from "discord.js";

export const GENERAL_SLASH_COMMANDS = [
  new SlashCommandBuilder()
    .setName("poll")
    .setDescription("Créer un sondage / Create a poll")
    .addStringOption(opt => opt.setName("question").setDescription("Question du sondage").setMaxLength(250).setRequired(true))
    .addStringOption(opt => opt.setName("choices").setDescription("Choix séparés par | (2 à 9)").setMaxLength(1800).setRequired(true))
    .toJSON(),
  // ── Help ──────────────────────────────────────────────────────────────────
  new SlashCommandBuilder()
    .setName("help")
    .setDescription("Show bot commands and help")
    .addStringOption(opt =>
      opt.setName("lang").setDescription("Language")
        .addChoices(
          { name: "English",  value: "en" },
          { name: "Français", value: "fr" },
          { name: "Español",  value: "es" },
        ),
    )
    .toJSON(),
] as const;
