import { EmbedBuilder, PermissionFlagsBits } from "discord.js";
import { logger } from "../lib/logger";
import { handleBirthday } from "./birthdays";
import { startQuestSetup, showQuestList, markQuestDone, markAllQuestsDone, showQuestProfile, resetQuests, setBullyMode, addQuestWithCoach, setReminderChannel, setSchedule, showQuestStats, getUserQuestData, negotiateQuests, improveActiveQuests, buildQuestCommandHelp } from "./quests";
import { casinoWallet, getCasinoUserStats } from "./casino-store.js";
import { buildPlayerProfileEmbed } from "./player-profile.js";
import { handleProfilePrefixSubcommand, loadProfileBannerAttachment, resolveProfileStyle } from "./player-profile-cosmetics.js";
import { getPrefix } from "./prefix-store";
import { getLang, setLang } from "./lang-store";
import { getUserLangOverride, setUserLang, clearUserLang, isValidUserLang, USER_LANG_LABELS } from "./user-lang-store";
import { getEffectiveLanguage } from "./effective-language.js";
import { handleSetLanguageCommand } from "./server-language-command.js";
import { botText, languageStoreErrorText } from "./bot-i18n.js";
import { getUserProfileVisibility } from "../lib/db";
import { handlePollCommand } from "./poll.js";
import { loadPlayerProfileCardData } from "./player-profile-card-data.js";
import { buildWebsiteMessage } from "./website-message.js";
import { type PrefixCommandContext } from "./message-handler-context.js";

// Credits, website, birthday, poll, quests, profile and language/server
// settings prefixed commands. Extracted from the messageCreate command
// switch without behaviour changes.

export async function handleCommunityPrefixCommand(ctx: PrefixCommandContext): Promise<boolean> {
  const { openai, message, guildPrefix, responseLang, command, args } = ctx;
  switch (command) {
    // ── Credits ──────────────────────────────────────────────────────────────
    case "credits": {
      const embed = new EmbedBuilder()
        .setTitle("✨ Project Credits")
        .setColor(0x5865f2)
        .setDescription("This bot wouldn't exist without these technologies and people. Thank you all! 🙏")
        .addFields(
          { name: "👨‍💻 Creator", value: "**Maxime** — Design, development & ideas", inline: false },
          { name: "🧠 AI Assistants", value: "**Claude** — Suggestions & problem-solving\n**ChatGPT** — Creative vision", inline: false },
          { name: "🤖 Artificial Intelligence", value: "**Meta LLaMA** — AI model (via Groq)\n**Suno AI** — Music generation", inline: false },
          { name: "🔊 Voice & Images", value: "**Google Translate** — Text-to-speech (free TTS)\n**HuggingFace / FLUX** — Image generation", inline: false },
          { name: "🚀 Infrastructure", value: "**Railway** — Hosting & deployment\n**Replit** — Development environment\n**GitHub** — Version control & collaboration", inline: false },
          { name: "🛠️ Technologies", value: "**discord.js** — Discord API\n**Node.js + TypeScript** — Runtime & language\n**Express** — API server", inline: false },
        )
        .setFooter({ text: "Made with ❤️ by Maxime • www.maximeGPT.com" });
      await message.reply({ embeds: [embed] });
      return true;
    }

    // ── Website viewer ────────────────────────────────────────────────────────
    case "website":
    case "site": {
      await message.reply(buildWebsiteMessage(0));
      return true;
    }

    // ── Birthday ──────────────────────────────────────────────────────────────
    case "anniversaire":
    case "b":
    case "birthday": {
      await handleBirthday(message, args);
      return true;
    }

    // ── Sondage ───────────────────────────────────────────────────────────────
    case "sondage":
    case "poll": {
      await handlePollCommand(message, args, responseLang);
      return true;
    }

    // ── Quest tracker ─────────────────────────────────────────────────────────
    case "quests":
    case "quest": {
      const sub = args[0]?.toLowerCase();
      if (!sub || sub === "start") {
        await startQuestSetup(message, openai);
      } else if (sub === "list") {
        await showQuestList(message);
      } else if (sub === "done") {
        if (args[1]?.toLowerCase() === "all") await markAllQuestsDone(message);
        else await markQuestDone(message, args[1] ?? "");
      } else if (sub === "profile" || sub === "profil") {
        await showQuestProfile(message);
      } else if (sub === "reset") {
        await resetQuests(message);
      } else if (sub === "remind") {
        await setReminderChannel(message);
      } else if (sub === "schedule") {
        await setSchedule(message, args.slice(1).join(" "));
      } else if (sub === "stats") {
        await showQuestStats(message);
      } else if (sub === "add") {
        const objective = args.slice(1).join(" ");
        await addQuestWithCoach(message, objective, openai);
      } else if (sub === "edit" || sub === "change" || sub === "modify") {
        await negotiateQuests(message, openai, args.slice(1).join(" "));
      } else if (sub === "improve" || sub === "ameliore" || sub === "améliore") {
        await improveActiveQuests(message, openai);
      } else if (sub === "bully") {
        const toggle = args[1]?.toLowerCase();
        if (toggle === "on") await setBullyMode(message, true);
        else if (toggle === "off") await setBullyMode(message, false);
        else await message.reply("❓ Usage: `!quest bully on` or `!quest bully off`");
      } else if (sub === "negotiate") {
        await negotiateQuests(message, openai);
      } else {
        await message.reply(buildQuestCommandHelp(responseLang, getPrefix(message.guildId)));
      }
      return true;
    }

    // ── Profile ───────────────────────────────────────────────────────────────
    case "profile":
    case "profil": {
      if (await handleProfilePrefixSubcommand(message, args, () => loadPlayerProfileCardData(
        message.author,
        message.member,
        message.guildId,
        message.guild?.name ?? null,
      ))) return true;
      const targetMember = message.mentions.members?.first() ?? null;
      const target = targetMember?.user ?? message.mentions.users.first() ?? message.author;
      const isSelf = target.id === message.author.id;
      const lang = getEffectiveLanguage(message.guildId, isSelf ? message.author.id : target.id);
      const questData = getUserQuestData(target.id);
      let profileVisibility: { quests: boolean; games: boolean } = { quests: false, games: false };
      try {
        profileVisibility = await getUserProfileVisibility(target.id);
      } catch (err) {
        logger.warn({ err, guildId: message.guildId }, "Could not load player profile visibility preferences");
      }
      let style = null;
      let bannerAttachment = null;
      try {
        const cosmeticSnapshot = await casinoWallet.profileCosmetics(target.id);
        style = resolveProfileStyle(cosmeticSnapshot);
        if (style.banner) {
          try {
            bannerAttachment = await loadProfileBannerAttachment(style.banner);
          } catch {
            style = { ...style, banner: null };
          }
        }
      } catch (err) {
        logger.warn({ err, guildId: message.guildId }, "Could not load player profile cosmetics");
      }
      let casinoStats = null;
      let casinoStatsState: "available" | "unavailable" | "no-server" = "no-server";
      if (message.guildId) {
        try {
          casinoStats = await getCasinoUserStats(message.guildId, target.id);
          casinoStatsState = "available";
        } catch (err) {
          logger.warn({ err, guildId: message.guildId }, "Could not load public profile game statistics");
          casinoStatsState = "unavailable";
        }
      }

      const embed = buildPlayerProfileEmbed({
        displayName: target.displayName ?? target.username,
        avatarUrl: target.displayAvatarURL({ size: 512 }),
        language: lang,
        languageLabel: USER_LANG_LABELS[lang] ?? "🇬🇧 English",
        isSelf,
        accountCreatedAt: target.createdAt,
        guildJoinedAt: targetMember?.joinedAt ?? null,
        guildName: message.guild?.name ?? null,
        roleColor: targetMember?.displayColor,
        quests: questData,
        casino: casinoStats,
        casinoStatsState,
        profileVisibility,
        style: style ?? undefined,
      });

      await message.reply({
        embeds: [embed],
        ...(bannerAttachment ? { files: [bannerAttachment] } : {}),
        allowedMentions: { parse: [] },
      });
      return true;
    }

    // ── User language ─────────────────────────────────────────────────────────
    case "language":
    case "langue":
    case "lang":
    case "langage": {
      const input = args[0]?.toLowerCase();
      const currentLang = getEffectiveLanguage(message.guildId, message.author.id);
      const personalOverride = getUserLangOverride(message.author.id);
      if (!input) {
        await message.reply(
          `${botText(currentLang, "languageCurrent", USER_LANG_LABELS[currentLang])}\n` +
          `${botText(currentLang, "languageOptions")}\n` +
          `\`${guildPrefix}language en\` — 🇬🇧 English\n` +
          `\`${guildPrefix}language fr\` — 🇫🇷 Français\n` +
          `\`${guildPrefix}language es\` — 🇪🇸 Español\n` +
          `\`${guildPrefix}language de\` — 🇩🇪 Deutsch\n` +
          `\`${guildPrefix}language pt\` — 🇧🇷 Português\n` +
          `\`${guildPrefix}language it\` — 🇮🇹 Italiano\n` +
          `\`${guildPrefix}language ja\` — 🇯🇵 日本語\n` +
          `\`${guildPrefix}language nl\` — 🇳🇱 Nederlands\n` +
          `\`${guildPrefix}language ru\` — 🇷🇺 Русский\n` +
          `\`${guildPrefix}language pl\` — 🇵🇱 Polski\n` +
          `\`${guildPrefix}language tr\` — 🇹🇷 Türkçe\n` +
          `${botText(currentLang, "languageResetOption", guildPrefix)}`,
        );
        return true;
      }
      if (input === "reset" || input === "server" || input === "default") {
        const cleared = await clearUserLang(message.author.id);
        if (!cleared) {
          await message.reply(languageStoreErrorText(responseLang, "personal-reset"));
          return true;
        }
        const inheritedLang = getEffectiveLanguage(message.guildId, message.author.id);
        await message.reply(botText(inheritedLang, "languageReset", USER_LANG_LABELS[inheritedLang]));
        return true;
      }
      if (!isValidUserLang(input)) {
        await message.reply(botText(currentLang, "languageInvalid", guildPrefix));
        return true;
      }
      if (input === personalOverride) {
        await message.reply(botText(input, "languageAlready", USER_LANG_LABELS[input]));
        return true;
      }
      const saved = await setUserLang(message.author.id, input);
      await message.reply(saved
        ? botText(input, "languageChanged", USER_LANG_LABELS[input])
        : languageStoreErrorText(responseLang, "personal-save"));
      return true;
    }

    // ── Explicit server language shortcut ───────────────────────────────────
    case "set": {
      await handleSetLanguageCommand(message, args, guildPrefix, responseLang);
      return true;
    }

    // ── Server settings ───────────────────────────────────────────────────────
    case "server": {
      const sub = args[0]?.toLowerCase();
      if (sub === "language" || sub === "langue" || sub === "lang" || sub === "langage") {
        const guildId = message.guildId;
        if (!guildId) { await message.reply("❌ This command can only be used in a server."); return true; }
        const langArg = args[1]?.toLowerCase();
        const currentGuildLang = getLang(guildId);
        const GUILD_LANG_LABELS = USER_LANG_LABELS;
        if (!langArg) {
          await message.reply(
            `${botText(responseLang, "serverLanguageCurrent", GUILD_LANG_LABELS[currentGuildLang] ?? currentGuildLang)}\n` +
            `${botText(responseLang, "serverLanguageOptions")}\n` +
            `\`${guildPrefix}server language en\` — 🇬🇧 English\n` +
            `\`${guildPrefix}server language fr\` — 🇫🇷 Français\n` +
            `\`${guildPrefix}server language es\` — 🇪🇸 Español\n` +
            `\`${guildPrefix}server language de\` — 🇩🇪 Deutsch\n` +
            `\`${guildPrefix}server language pt\` — 🇧🇷 Português\n` +
            `\`${guildPrefix}server language it\` — 🇮🇹 Italiano\n` +
            `\`${guildPrefix}server language ja\` — 🇯🇵 日本語\n` +
            `\`${guildPrefix}server language nl\` — 🇳🇱 Nederlands\n` +
            `\`${guildPrefix}server language ru\` — 🇷🇺 Русский\n` +
            `\`${guildPrefix}server language pl\` — 🇵🇱 Polski\n` +
            `\`${guildPrefix}server language tr\` — 🇹🇷 Türkçe`,
          );
          return true;
        }
        const isAdmin =
          message.member?.permissions.has(PermissionFlagsBits.Administrator) ||
          message.member?.permissions.has(PermissionFlagsBits.ManageGuild);
        if (!isAdmin) { await message.reply(botText(responseLang, "serverLanguageAdminOnly")); return true; }
        if (!isValidUserLang(langArg)) {
          await message.reply(botText(responseLang, "serverLanguageInvalid", guildPrefix));
          return true;
        }
        if (langArg === currentGuildLang) {
          await message.reply(botText(responseLang, "serverLanguageAlready", GUILD_LANG_LABELS[langArg]));
          return true;
        }
        const saved = await setLang(guildId, langArg);
        if (!saved) {
          await message.reply("⚠️ The server language could not be saved. No change is confirmed.");
          return true;
        }
        await message.reply(botText(responseLang, "serverLanguageChanged", GUILD_LANG_LABELS[langArg]));
      } else {
        await message.reply(`❓ Unknown server command. Try \`${guildPrefix}server language [en|fr|es|de|pt|it|ja|nl|ru|pl|tr]\`.`);
      }
      return true;
    }

    default:
      return false;
  }
  return false;
}
