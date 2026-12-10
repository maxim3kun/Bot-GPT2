import { EmbedBuilder, PermissionFlagsBits } from "discord.js";
import { isValidUserLang } from "./user-lang-store";
import { parseLanguage } from "./responses.js";
import { type HelpLanguage, resolveTopicKey, sendHelpTopic, sendHelpPaginator, sendSetupGuide, sendAdminGuide } from "./help-builders.js";
import { isBotOwner } from "./owner.js";
import { type PrefixCommandContext } from "./message-handler-context.js";

// The !help / !aide prefixed command, including the owner-only guide and
// topic pages. Extracted from the messageCreate command switch without
// behaviour changes.

export async function handleHelpPrefixCommand(ctx: PrefixCommandContext): Promise<boolean> {
  const { message, guildPrefix, responseLang, command, args } = ctx;
  switch (command) {
    // ── Help ─────────────────────────────────────────────────────────────────
    case "help":
    case "aide": {
      const arg0 = (args[0] ?? "").toLowerCase();
      const arg1 = (args[1] ?? "").toLowerCase();

      // Owner-only guide — !help Maxim3kun
      if (arg0 === "maxim3kun") {
        if (!isBotOwner(message.author.id)) {
          await message.reply("🔒 Owner-only command.");
          return true;
        }
        const ownerEmbed = new EmbedBuilder()
          .setTitle("👑 Owner Commands — Maxim3kun")
          .setColor(0xf1c40f)
          .setDescription("Owner-only commands, visible only to you.")
          .addFields(
            {
              name: "🔧 Diagnostics & Status",
              value:
                `\`${guildPrefix}status\` — Full bot status (RAM, MongoDB, Groq, Suno…)\n` +
                `\`${guildPrefix}yt-test\` — Test YouTube cookies & yt-dlp live`,
              inline: false,
            },
            {
              name: "🛡️ Moderation",
              value:
                `\`${guildPrefix}unblock @user\` — Unblock a user\n` +
                `\`${guildPrefix}banlist\` — List blocked users\n` +
                `\`${guildPrefix}admin channel #channel\` — Set the admin notification channel`,
              inline: false,
            },
            {
              name: "📻 Radios custom",
              value:
                `\`${guildPrefix}radio add <clé> <nom> <url>\` — Ajoute une station\n` +
                `\`${guildPrefix}radio remove <clé>\` — Supprime une station custom`,
              inline: false,
            },
            {
              name: "🎨 Logo Brands (admin)",
              value:
                `\`${guildPrefix}logo test\` — Lance les tests OCR sur les logos\n` +
                `\`${guildPrefix}logo approve <domain>\` — Approuve manuellement un logo\n` +
                `\`${guildPrefix}logo exclude <domain>\` — Exclut manuellement un logo`,
              inline: false,
            },
            {
              name: "⚙️ Serveur",
              value:
                `\`${guildPrefix}prefix <nouveau>\` — Change le préfixe\n` +
                `\`${guildPrefix}server language [en|fr|es|de|pt|it|ja|nl|ru|pl|tr]\` — Langue par défaut\n` +
                `\`${guildPrefix}voicechannels <id1> <id2>\` — Salons vocaux du picker`,
              inline: false,
            },
          )
          .setFooter({ text: "Ces commandes ne sont pas listées dans !help public." });
        await message.reply({ embeds: [ownerEmbed] });
        return true;
      }

      // Admin commands guide — !help admin
      if (arg0 === "admin") {
        await sendAdminGuide(message, guildPrefix, responseLang);
        return true;
      }

      // Setup guide (API keys) — !help setup
      if (arg0 === "setup") {
        await sendSetupGuide(message, responseLang);
        return true;
      }

      // Plain `!help`, `!help fr`, `!help es`, `!help de`, `!help pt`, `!help it` → paginated help
      if (!arg0 || arg0 === "fr" || arg0 === "es" || arg0 === "en" || arg0 === "de" || arg0 === "pt" || arg0 === "it" || arg0 === "ja" || arg0 === "nl" || arg0 === "ru" || arg0 === "pl" || arg0 === "tr") {
        const helpLang: HelpLanguage = arg0 ? parseLanguage(arg0) : responseLang;
        await sendHelpPaginator(message, helpLang);
        return true;
      }

      // Topic-specific help
      const detected = resolveTopicKey(arg0, isValidUserLang(arg1) ? parseLanguage(arg1) : responseLang);
      if (detected) {
        if (detected.topic === "guesslogo" && !message.member?.permissions.has(PermissionFlagsBits.ManageGuild)) {
          await message.reply({ content: "🔒 The `!help guesslogo` page is restricted to moderators (requires **Manage Server** permission).", ephemeral: true } as Parameters<typeof message.reply>[0]);
          return true;
        }
        await sendHelpTopic(message, detected.topic, detected.lang, guildPrefix);
      } else {
        await sendHelpPaginator(message, responseLang);
      }
      return true;
    }

    default:
      return false;
  }
  return false;
}
