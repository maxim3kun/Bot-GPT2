import { logger } from "../lib/logger";
import { playTrivia } from "../games";
import { botText } from "./bot-i18n.js";
import { JOKES, JOKES_FR, JOKES_ES, JOKES_DE, JOKES_PT, JOKES_IT, JOKES_JA, JOKES_NL, JOKES_RU, JOKES_PL, JOKES_TR, EIGHT_BALL_RESPONSES, EIGHT_BALL_RESPONSES_FR, EIGHT_BALL_RESPONSES_ES, EIGHT_BALL_RESPONSES_DE, EIGHT_BALL_RESPONSES_PT, EIGHT_BALL_RESPONSES_IT, EIGHT_BALL_RESPONSES_JA, EIGHT_BALL_RESPONSES_NL, EIGHT_BALL_RESPONSES_RU, EIGHT_BALL_RESPONSES_PL, EIGHT_BALL_RESPONSES_TR, getRandom, parseLanguage } from "./responses.js";
import { startShellGame, showShellGameStats } from "./shellgame.js";
import { handleCasinoCommand } from "./casino.js";
import type { SlashCommandContext } from "./interaction-context.js";

// Fun and games slash commands: jokes, dice, 8-ball, trivia, shell game
// and the casino.
// Extracted from the slash command switch without behaviour changes;

export async function handleSlashFunCommand(ctx: SlashCommandContext): Promise<boolean> {
  const { interaction, fakeMsg, responseLang, openai } = ctx;
  switch (interaction.commandName) {
    case "joke": {
      const jokeLangArg = interaction.options.getString("lang");
      const jokeLang = jokeLangArg ? parseLanguage(jokeLangArg) : responseLang;
      const jokeList = jokeLang === "fr" ? JOKES_FR : jokeLang === "es" ? JOKES_ES : jokeLang === "de" ? JOKES_DE : jokeLang === "pt" ? JOKES_PT : jokeLang === "it" ? JOKES_IT : jokeLang === "ja" ? JOKES_JA : jokeLang === "nl" ? JOKES_NL : jokeLang === "ru" ? JOKES_RU : jokeLang === "pl" ? JOKES_PL : jokeLang === "tr" ? JOKES_TR : JOKES;
      await interaction.editReply(getRandom(jokeList));
      break;
    }

    case "roll": {
      const faces = interaction.options.getInteger("faces") ?? 6;
      const rollResult = Math.floor(Math.random() * faces) + 1;
      await interaction.editReply(botText(responseLang, "diceResult", String(faces), String(rollResult)));
      break;
    }

    case "8ball": {
      const question = interaction.options.getString("question", true);
      const answers = responseLang === "fr" ? EIGHT_BALL_RESPONSES_FR : responseLang === "es" ? EIGHT_BALL_RESPONSES_ES : responseLang === "de" ? EIGHT_BALL_RESPONSES_DE : responseLang === "pt" ? EIGHT_BALL_RESPONSES_PT : responseLang === "it" ? EIGHT_BALL_RESPONSES_IT : responseLang === "ja" ? EIGHT_BALL_RESPONSES_JA : responseLang === "nl" ? EIGHT_BALL_RESPONSES_NL : responseLang === "ru" ? EIGHT_BALL_RESPONSES_RU : responseLang === "pl" ? EIGHT_BALL_RESPONSES_PL : responseLang === "tr" ? EIGHT_BALL_RESPONSES_TR : EIGHT_BALL_RESPONSES;
      await interaction.editReply(`${botText(responseLang, "eightBallQuestion", question)}\n${botText(responseLang, "eightBallAnswer", getRandom(answers))}`);
      break;
    }

    case "trivia": {
      if (!openai) { await interaction.editReply("❌ AI features are not configured. Ask a moderator to set it up — use `!mode d'emploi` for instructions."); break; }
      await interaction.editReply("🧠 Trivia is starting — watch this channel for your question!");
      playTrivia(fakeMsg, openai).catch((err) => logger.error({ err }, "/trivia error"));
      break;
    }

    case "shellgame": {
      if (!interaction.guildId) { await interaction.editReply("❌ Shell Game only works in a server."); break; }
      const sgAction = interaction.options.getString("action") ?? "play";
      if (sgAction === "stats") {
        await showShellGameStats(interaction);
      } else {
        await startShellGame(interaction);
      }
      break;
    }

    case "casino": {
      await handleCasinoCommand(interaction);
      break;
    }
    default:
      return false;
  }
  return true;
}
