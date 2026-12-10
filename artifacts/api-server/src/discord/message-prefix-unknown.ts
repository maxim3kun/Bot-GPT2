import { EmbedBuilder, PermissionFlagsBits } from "discord.js";
import { logger } from "../lib/logger";
import { playMinesweeper, playGeoguessr, playTrivia, playGuessNumber, playConnect4, playGuessLogo, stopGuessLogo, isLogoActive } from "../games";
import { joinVoice, leaveVoice, toggleSubtitles } from "./voice";
import { playRadio, playYoutube, nowPlaying, RADIO_STATIONS, searchAndQueue, skipYoutube, getQueueEmbed, startVoteSkip, playLive } from "./radio";
import { startKaraoke } from "./karaoke";
import { handleSunoBalanceCommand } from "./music-generation-commands.js";
import { handleBirthday } from "./birthdays";
import { shazam } from "./shazam";
import { handleVoiceCommand } from "./voice-commands.js";
import { botText } from "./bot-i18n.js";
import { handleUnknownCommand } from "./command-suggest";
import { getSuggestPref } from "./suggest-prefs";
import { getStoreStats, addBrandToStore } from "./logo-brand-store";
import { loadDynamicBrands } from "./logo-brands";
import { startLogoTestingJob, isTestingRunning, getTestingProgress } from "../lib/logo-tester";
import { isKnownArtist } from "./artist-cache";
import { COMPLIMENTS, COMPLIMENTS_FR, COMPLIMENTS_ES, COMPLIMENTS_DE, COMPLIMENTS_PT, COMPLIMENTS_IT, COMPLIMENTS_JA, COMPLIMENTS_NL, COMPLIMENTS_RU, COMPLIMENTS_PL, COMPLIMENTS_TR, JOKES, JOKES_FR, JOKES_ES, JOKES_DE, JOKES_PT, JOKES_IT, JOKES_JA, JOKES_NL, JOKES_RU, JOKES_PL, JOKES_TR, ENCOURAGEMENTS, ENCOURAGEMENTS_FR, ENCOURAGEMENTS_ES, ENCOURAGEMENTS_DE, ENCOURAGEMENTS_PT, ENCOURAGEMENTS_IT, ENCOURAGEMENTS_JA, ENCOURAGEMENTS_NL, ENCOURAGEMENTS_RU, ENCOURAGEMENTS_PL, ENCOURAGEMENTS_TR, EIGHT_BALL_RESPONSES, EIGHT_BALL_RESPONSES_FR, EIGHT_BALL_RESPONSES_ES, EIGHT_BALL_RESPONSES_DE, EIGHT_BALL_RESPONSES_PT, EIGHT_BALL_RESPONSES_IT, EIGHT_BALL_RESPONSES_JA, EIGHT_BALL_RESPONSES_NL, EIGHT_BALL_RESPONSES_RU, EIGHT_BALL_RESPONSES_PL, EIGHT_BALL_RESPONSES_TR, HUGS, HUGS_FR, HUGS_ES, HUGS_DE, HUGS_PT, HUGS_IT, HUGS_JA, HUGS_NL, HUGS_RU, HUGS_PL, HUGS_TR, getRandom, parseLanguage } from "./responses.js";
import { sendHelpPaginator, sendSetupGuide } from "./help-builders.js";
import { directGreeting } from "./ai-router.js";
import { isSendable } from "./message-utils.js";
import { runCustomCommand } from "./custom-commands.js";
import { type PrefixCommandContext } from "./message-handler-context.js";

// Fallback for prefixed commands matched by no domain handler, formerly
// the switch default clause: direct and compound radio station shortcuts,
// known-artist music search, custom commands and fuzzy command suggestions.
// Runs after every domain handler, as the default clause did. Extracted
// without behaviour changes.

export async function handleUnknownPrefixCommand(ctx: PrefixCommandContext): Promise<boolean> {
  const { client, openai, answerAiQuestion, message, guildPrefix, responseLang, command, args } = ctx;
  // Direct radio station shortcut — e.g. !nrj, !heart, !kexp
  if (command && command in RADIO_STATIONS) {
    await playRadio(message, command);
    return true;
  }

  // Compound station shortcut — e.g. !rock es → rock_es, !cadena 100 → cadena100
  if (command && args[0]) {
    const compound = `${command}_${args[0].toLowerCase()}`;
    if (compound in RADIO_STATIONS) {
      await playRadio(message, compound);
      return true;
    }
  }

  // If command matches a known artist in the cache, treat as a music search
  if (command && isKnownArtist(command)) {
    await searchAndQueue(message, args.length > 0 ? `${command} ${args.join(" ")}` : command);
    return true;
  }

  // Fuzzy command suggestion (with opt-in preference per user)
  if (!command) return true;

  if (await runCustomCommand(message, command, client.user?.id ?? "", openai, responseLang)) return true;

  await handleUnknownCommand(message, command, guildPrefix, async (match) => {
    switch (match.cmd) {
      case "hello":
        await message.reply(directGreeting(message, responseLang));
        break;
      case "say": {
        const text = args.join(" ");
        if (!text) { await message.reply(botText(responseLang, "sayPrompt", guildPrefix)); break; }
        await message.delete().catch(() => null);
        if (isSendable(message.channel)) await message.channel.send(text);
        break;
      }
      case "compliment": {
        const lang = args[0] ? parseLanguage(args[0]) : responseLang;
        const list = lang === "fr" ? COMPLIMENTS_FR : lang === "es" ? COMPLIMENTS_ES : lang === "de" ? COMPLIMENTS_DE : lang === "pt" ? COMPLIMENTS_PT : lang === "it" ? COMPLIMENTS_IT : lang === "ja" ? COMPLIMENTS_JA : lang === "nl" ? COMPLIMENTS_NL : lang === "ru" ? COMPLIMENTS_RU : lang === "pl" ? COMPLIMENTS_PL : lang === "tr" ? COMPLIMENTS_TR : COMPLIMENTS;
        await message.reply(`${message.author.displayName}, ${getRandom(list)}`);
        break;
      }
      case "joke": {
        const lang = args[0] ? parseLanguage(args[0]) : responseLang;
        const list = lang === "fr" ? JOKES_FR : lang === "es" ? JOKES_ES : lang === "de" ? JOKES_DE : lang === "pt" ? JOKES_PT : lang === "it" ? JOKES_IT : lang === "ja" ? JOKES_JA : lang === "nl" ? JOKES_NL : lang === "ru" ? JOKES_RU : lang === "pl" ? JOKES_PL : lang === "tr" ? JOKES_TR : JOKES;
        await message.reply(getRandom(list));
        break;
      }
      case "encouragement": {
        const lang = args[0] ? parseLanguage(args[0]) : responseLang;
        const list = lang === "fr" ? ENCOURAGEMENTS_FR : lang === "es" ? ENCOURAGEMENTS_ES : lang === "de" ? ENCOURAGEMENTS_DE : lang === "pt" ? ENCOURAGEMENTS_PT : lang === "it" ? ENCOURAGEMENTS_IT : lang === "ja" ? ENCOURAGEMENTS_JA : lang === "nl" ? ENCOURAGEMENTS_NL : lang === "ru" ? ENCOURAGEMENTS_RU : lang === "pl" ? ENCOURAGEMENTS_PL : lang === "tr" ? ENCOURAGEMENTS_TR : ENCOURAGEMENTS;
        await message.reply(`${message.author.displayName}, ${getRandom(list)}`);
        break;
      }
      case "hug": {
        const lang = args[0] ? parseLanguage(args[0]) : responseLang;
        const list = lang === "fr" ? HUGS_FR : lang === "es" ? HUGS_ES : lang === "de" ? HUGS_DE : lang === "pt" ? HUGS_PT : lang === "it" ? HUGS_IT : lang === "ja" ? HUGS_JA : lang === "nl" ? HUGS_NL : lang === "ru" ? HUGS_RU : lang === "pl" ? HUGS_PL : lang === "tr" ? HUGS_TR : HUGS;
        await message.reply(`${message.author.displayName}, ${getRandom(list)}`);
        break;
      }
      case "8ball": {
        const question = args.join(" ");
        if (!question) { await message.reply(botText(responseLang, "eightBallPrompt", guildPrefix)); break; }
        const answers = responseLang === "fr" ? EIGHT_BALL_RESPONSES_FR : responseLang === "es" ? EIGHT_BALL_RESPONSES_ES : responseLang === "de" ? EIGHT_BALL_RESPONSES_DE : responseLang === "pt" ? EIGHT_BALL_RESPONSES_PT : responseLang === "it" ? EIGHT_BALL_RESPONSES_IT : responseLang === "ja" ? EIGHT_BALL_RESPONSES_JA : responseLang === "nl" ? EIGHT_BALL_RESPONSES_NL : responseLang === "ru" ? EIGHT_BALL_RESPONSES_RU : responseLang === "pl" ? EIGHT_BALL_RESPONSES_PL : responseLang === "tr" ? EIGHT_BALL_RESPONSES_TR : EIGHT_BALL_RESPONSES;
        await message.reply(`${botText(responseLang, "eightBallQuestion", question)}\n${botText(responseLang, "eightBallAnswer", getRandom(answers))}`);
        break;
      }
      case "dice": {
        const faces = parseInt(args[0] ?? "6");
        const nb = isNaN(faces) || faces < 2 ? 6 : Math.min(faces, 1000);
        await message.reply(botText(responseLang, "diceResult", String(nb), String(Math.floor(Math.random() * nb) + 1)));
        break;
      }
      case "conspiracy":
        await message.reply(`🕵️ Type \`${guildPrefix}conspiracy ${args.join(" ")}\` to generate a theory!`);
        break;
      case "minesweeper": {
        const board = playMinesweeper(message, args[0]?.toLowerCase());
        if (board) await message.reply(board);
        break;
      }
      case "geo":
        playGeoguessr(message, (["easy","medium","hard"].includes(args[0] ?? "") ? args[0] : "easy") as "easy" | "medium" | "hard")
          .catch(() => null);
        break;
      case "trivia":
        if (!openai) { await message.reply("❌ AI features not configured. Use `!mode d'emploi` for instructions."); break; }
        playTrivia(message, openai).catch(() => null);
        break;
      case "guessnumber":
        playGuessNumber(message).catch(() => null);
        break;
      case "connect4":
        await playConnect4(message, args);
        break;
      case "guessthelogo":
      case "guesslogo":
      case "devinelelogo": {
        const logoSub = args[0]?.toLowerCase();
        if (logoSub === "stop") {
          if (isLogoActive(message.channelId)) { stopGuessLogo(message.channelId); await message.reply("🏳️ Logo game abandoned!"); }
          else { await message.reply("🤷 No logo game in progress."); }
        } else {
          const ld = logoSub && ["easy","medium","hard"].includes(logoSub) ? logoSub : "easy";
          playGuessLogo(message, ld).catch(() => null);
        }
        break;
      }
      case "logo": {
        const lSub = args[0]?.toLowerCase();
        const lArg = args[1]?.toLowerCase();
        if (lSub === "stats") {
          const s = getStoreStats();
          const embed = new EmbedBuilder()
            .setTitle("🏷️ Logo Brand Store — Stats")
            .setColor(0x5865f2)
            .addFields(
              { name: "Total", value: `**${s.total}**`, inline: true },
              { name: "Tested", value: `**${s.tested}** / ${s.total}`, inline: true },
              { name: "Untested", value: `**${s.untested}**`, inline: true },
              { name: "✅ Approved", value: `**${s.approved}**`, inline: true },
              { name: "📝 Text logos", value: `**${s.textLogos}**`, inline: true },
              { name: "❌ Invalid", value: `**${s.invalid}**`, inline: true },
            );
          await message.reply({ embeds: [embed] });
        } else if (lSub === "test" && (lArg === "start" || lArg === "all")) {
          if (!message.member?.permissions.has(PermissionFlagsBits.ManageGuild)) { await message.reply("🔒 Manage Server required."); break; }
          if (isTestingRunning()) { await message.reply("⏳ Test already running. Use `!logo test status`."); break; }
          const token = process.env["LOGO_DEV_PUBLIC_KEY"] ?? process.env["LOGO_DEV_TOKEN"] ?? "";
          startLogoTestingJob(token, lArg === "all");
          const s2 = getStoreStats();
          const n = lArg === "all" ? s2.total : s2.untested;
          await message.reply(`🔬 Testing **${n}** brands in background. Use \`!logo test status\` to follow progress.`);
        } else if (lSub === "test" && lArg === "status") {
          const p = getTestingProgress();
          const pct = p.total > 0 ? Math.round((p.done / p.total) * 100) : 0;
          await message.reply(p.total === 0
            ? "💤 No test job run yet."
            : `🔬 ${p.running ? "Running" : "Last run"}: **${pct}%** (${p.done}/${p.total}) — ✅ ${p.approved} approved, 📝 ${p.textLogos} text, ❌ ${p.invalid} invalid`);
        } else if (lSub === "fetch") {
          if (!message.member?.permissions.has(PermissionFlagsBits.ManageGuild)) { await message.reply("🔒 Manage Server required."); break; }
          const token = process.env["LOGO_DEV_PUBLIC_KEY"] ?? process.env["LOGO_DEV_TOKEN"] ?? "";
          if (!token) { await message.reply("❌ `LOGO_DEV_PUBLIC_KEY` is not set. Ask a moderator to configure it."); break; }
          const statusMsg = await message.reply(
            `🔍 Searching logos across **36 categories** on logo.dev...\n` +
            `This fetches all discoverable brands and saves them to the database. Please wait (~30s).`,
          );
          // Run in background — uses the existing loadDynamicBrands pipeline
          (async () => {
            try {
              const before = getStoreStats();
              // Fetch all brands from logo.dev across 36 search terms
              const discovered = await loadDynamicBrands(token);
              let added = 0;
              let skipped = 0;
              for (const brand of discovered) {
                const result = await addBrandToStore({
                  domain: brand.domain,
                  name: brand.name,
                  tier: brand.tier,
                  aliases: brand.aliases,
                  category: brand.category,
                  country: brand.country,
                  hints: brand.hints,
                });
                if (result.ok) added++;
                else skipped++;
              }
              const after = getStoreStats();
              // Kick off OCR validation for newly added logos
              if (added > 0 && !isTestingRunning()) {
                startLogoTestingJob(token, false);
              }
              await statusMsg.edit(
                `✅ **Logo fetch complete!**\n` +
                `• **${discovered.length}** brands discovered from logo.dev\n` +
                `• **${added}** new brands added to the store\n` +
                `• **${skipped}** already existed (skipped)\n` +
                `• Store: **${after.total}** total (was ${before.total}) — **${after.approved}** approved\n` +
                (added > 0 ? `• 🔬 OCR validation started automatically — use \`!logo test status\` to track.` : ""),
              );
            } catch (err) {
              logger.error({ err }, "Logo fetch job failed");
              await statusMsg.edit("❌ Logo fetch failed. Check that `LOGO_DEV_PUBLIC_KEY` is valid and try again.").catch(() => null);
            }
          })().catch(() => null);
        } else {
          await message.reply("`!logo stats` • `!logo fetch` • `!logo test start` • `!logo test all` • `!logo test status`");
        }
        break;
      }
      case "music":
        await message.reply(`🎵 Usage: \`${guildPrefix}music generator <description>\`\nExample: \`${guildPrefix}music generator lo-fi chill beats\``);
        break;
      case "credits": {
        const credEmbed = new EmbedBuilder()
          .setTitle("✨ Project Credits")
          .setColor(0x5865f2)
          .setDescription("This bot wouldn't exist without these technologies and people. Thank you all! 🙏")
          .addFields(
            { name: "👨‍💻 Creator", value: "**Maxime** — Design, development & ideas", inline: false },
            { name: "🧠 AI Assistants", value: "**Claude** — Suggestions & problem-solving\n**ChatGPT** — Creative vision", inline: false },
            { name: "🤖 Artificial Intelligence", value: "**Meta LLaMA** — AI model (via Groq)\n**Suno AI** — Music generation", inline: false },
            { name: "🔊 Voice & Images", value: "**Google Translate** — Text-to-speech (free TTS)\n**HuggingFace / FLUX** — Image generation", inline: false },
            { name: "🚀 Infrastructure", value: "**Railway** — Hosting & deployment\n**Replit** — Development environment", inline: false },
            { name: "🛠️ Technologies", value: "**discord.js** — Discord API\n**Node.js + TypeScript** — Runtime & language", inline: false },
          )
          .setFooter({ text: "Made with ❤️ by Maxime • www.maximeGPT.com" });
        await message.reply({ embeds: [credEmbed] });
        break;
      }
      case "balance":
        await handleSunoBalanceCommand(message);
        break;
      case "radio":
        await playRadio(message, args.join(" ") || "list");
        break;
      case "youtube": {
        if (args[0]?.toLowerCase() === "search") {
          await searchAndQueue(message, args.slice(1).join(" "));
        } else {
          await playYoutube(message, args.join(" "));
        }
        break;
      }
      case "live": {
        await playLive(message, args.join(" "));
        break;
      }
      case "skip":
        await skipYoutube(message);
        break;
      case "voteskip":
        await startVoteSkip(message);
        break;
      case "queue": {
        if (!message.guildId) break;
        const qEmbed = getQueueEmbed(message.guildId);
        if (!qEmbed) await message.reply("🔇 The queue is empty. Use `!youtube <url>` to add tracks.");
        else await message.reply({ embeds: [qEmbed] });
        break;
      }
      case "np": {
        if (!message.guildId) break;
        const npEmbed = nowPlaying(message.guildId);
        if (!npEmbed) await message.reply("🔇 Nothing is currently playing.");
        else await message.reply({ embeds: [npEmbed] });
        break;
      }
      case "join":
        await joinVoice(message);
        break;
      case "leave":
        await leaveVoice(message);
        break;
      case "voice":
        await handleVoiceCommand(message, args);
        break;
      case "subtitles":
        await toggleSubtitles(message);
        break;
      case "karaoke":
        if (!message.guildId) break;
        await startKaraoke(message, args.join(" ").trim());
        break;
      case "shazam":
        await shazam(message);
        break;
      case "playlist":
        await message.reply(`📁 Usage: \`${guildPrefix}playlist add <nom> <url>\` · \`${guildPrefix}playlist play <nom>\` · \`${guildPrefix}playlist list\``);
        break;
      case "ask":
        await answerAiQuestion(message, args.join(" "), responseLang, guildPrefix);
        break;
      case "ai":
        await message.reply(`🤖 Usage: \`${guildPrefix}ai battle <sujet>\` · \`${guildPrefix}ai stop\``);
        break;
      case "image":
        await message.reply("🖼️ Use the slash command `/image <description>` to generate an image.");
        break;
      case "help":
        await sendHelpPaginator(message, responseLang);
        break;
      case "guide":
        await sendSetupGuide(message, responseLang);
        break;
      case "birthday":
        await handleBirthday(message, args);
        break;
      case "poll":
        await message.reply(`📊 Usage: \`${guildPrefix}poll Question | Option 1 | Option 2 | ...\``);
        break;
      case "quest":
        await message.reply(`⚔️ Usage: \`${guildPrefix}quest\` · \`${guildPrefix}quest list\` · \`${guildPrefix}quest done <n>\` · \`${guildPrefix}quest profile\``);
        break;
      case "prefix":
        await message.reply(`⚙️ Current prefix: \`${guildPrefix}\` · Change: \`${guildPrefix}prefix <new>\` (admin only)`);
        break;
      case "suggest":
      case "suggestion":
      case "sugerencia": {
        const current = getSuggestPref(message.author.id);
        const status  = current === true ? "**on** ✅" : current === false ? "**off** 🔕" : "**not set yet**";
        await message.reply(
          `💡 Command suggestions are currently ${status}.\n` +
          `➤ \`${guildPrefix}suggest on\` — enable\n` +
          `➤ \`${guildPrefix}suggest off\` — disable`,
        );
        break;
      }
      default:
        await message.reply(`❓ Use \`${guildPrefix}help\` to see all available commands.`);
    }
  });
  return true;
  return false;
}
