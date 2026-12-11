import { HelpEmbedBuilder as EmbedBuilder, HELP_PREFIX_TOKEN } from "./help-embed.js";
import {
  COLORS,
  HELP_TOTAL_PAGES,
  MOBILE_HELP_COPY,
  t,
  type HelpLanguage,
  type HelpPage,
} from "./help-context.js";

// ── Page builder ──────────────────────────────────────────────────────────────

export function buildHelpEmbed(lang: HelpLanguage, page: HelpPage, prefix = "!"): EmbedBuilder {
  const p = HELP_PREFIX_TOKEN;
  const copy = MOBILE_HELP_COPY[lang];
  const args = copy.args;
  const sections = copy.sections;
  const favoriteCommand = lang === "fr" ? "favoris" : "favorites";
  const hangmanCommand = lang === "fr" ? "pendu" : "hangman";
  const weatherCommand = lang === "fr" ? "meteo" : "weather";
  const lawCommand = lang === "fr" ? "loi" : "law";
  const holidayCommand = lang === "fr" ? "feries" : "holidays";
  const embed = new EmbedBuilder()
    .setCommandPrefix(prefix)
    .setCompact()
    .setTitle(copy.titles[page - 1])
    .setColor(COLORS[lang])
    .setDescription(copy.descriptions[page - 1])
    .setFooter({ text: `${t("footer", lang)} ${page}/${HELP_TOTAL_PAGES} · ${t("nav", lang)}` });

  // Keep overviews short; topic help retains the full command lists and explanations.
  if (page === 1) {
    embed.addFields(
      {
        name: sections.general,
        value: `\`@bot <${args.question}>\` · \`/help\` · \`/poll\`\n\`${p}say\` · \`${p}profile\` · \`${p}website\`\n\`${p}image <${args.description}>\``,
      },
      {
        name: sections.transport,
        value: `\`${p}transport\` · \`${p}bus <${args.city}>\`\n\`${p}metro <${args.city}>\` · \`${p}train <${args.city}>\`\n\`${p}${favoriteCommand}\``,
      },
      {
        name: sections.fun,
        value: `\`${p}joke\` · \`/joke\` · \`${p}compliment\`\n\`${p}hug\` · \`${p}encouragement\` · \`${p}surprise\`\n\`${p}8ball <${args.question}>\` · \`${p}dice\` · \`/roll\``,
      },
      {
        name: sections.daily,
        value: `\`${p}birthday list\` · \`${p}agenda list\`\n\`${p}timer 20m <${args.title}>\``,
      },
    );

  } else if (page === 2) {
    embed.addFields(
      {
        name: sections.games,
        value: `\`${p}minesweeper\` · \`${p}geo\` · \`${p}trivia\`\n\`${p}${hangmanCommand}\` · \`${p}connect4\` · \`${p}guessnumber\`\n\`${p}guessthelogo\` · \`${p}tierlist\` · \`${p}blindtest\`\n\`/casino\` · \`/shellgame\``,
      },
      {
        name: sections.tools,
        value: `\`${p}define <${args.word}>\` · \`${p}pokemon <${args.name}>\`\n\`${p}qr <${args.text}>\` · \`${p}food\` · \`${p}translate <${args.language}>\`\n\`${p}meme\` · \`${p}shazam\`\n\`${p}excel <URL>\` · \`${p}pdf <URL>\``,
      },
      {
        name: lang === "fr" ? "Simulation crypto" : "Crypto simulation",
        value: "`/crypto demarrer` · `/crypto solde` · `/crypto strategie`\n`/crypto pilote demarrer` · `solde` · `arreter`\n`/crypto reel solde`",
      },
    );
  } else if (page === 3) {
    embed.addFields(
      {
        name: sections.youtube,
        value: `\`${p}y <${args.query}>\` · \`/play <${args.query}>\`\n\`${p}np\` · \`${p}skip\` · \`${p}queue\` · \`${p}likes\``,
      },
      {
        name: sections.radio,
        value: `\`${p}radio list\` · \`${p}radio <${args.station}>\`\n\`${p}dj\``,
      },
      {
        name: sections.music,
        value: `\`${p}karaoke <${args.artistSong}>\`\n\`${p}music generator <${args.prompt}>\``,
      },
    );

  } else if (page === 4) {
    embed.addFields(
      {
        name: sections.voice,
        value: `\`${p}join\` · \`${p}leave\` · \`${p}subtitles\`\n\`${p}voice say <${args.text}>\``,
      },
      {
        name: sections.voiceChat,
        value: `\`${p}voice chat on/off\` · \`${p}voice stop\` · \`${p}voice resume\``,
      },
    );
  } else if (page === 5) {
    embed.addFields(
      {
        name: sections.ai,
        value: [
          `\`@bot <${args.question}>\` · \`${p}ai enable\``,
          `\`${p}${weatherCommand} <${args.city}>\`${lang === "fr" ? ` · \`${p}trajet <${args.text}>\`` : ""}`,
          `\`${p}ai memory\` · \`${p}souvenir\` · \`${p}persona help\` · \`${p}persona top\` · \`${p}persona today\``,
        ].join("\n"),
      },
      {
        name: sections.quests,
        value: `\`${p}quest start\` · \`${p}quest list\`\n\`${p}quest add <${args.goal}>\` · \`${p}quest done <N>\``,
      },
      {
        name: sections.civic,
        value: `\`${p}vote <${args.topic}>\` · \`${p}${lawCommand} <${args.article}>\`\n\`${p}${holidayCommand} <${args.country}> [${args.year}]\``,
      },
    );
  }

  return embed;
}
