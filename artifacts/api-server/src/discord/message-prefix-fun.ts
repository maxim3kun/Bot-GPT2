import { EmbedBuilder, PermissionFlagsBits } from "discord.js";
import { isValidUserLang } from "./user-lang-store";
import { botText } from "./bot-i18n.js";
import { handleFood, handleFoodRate } from "./food";
import { getStoreStats, setBrandApproval, addBrandToStore, removeBrandFromStore } from "./logo-brand-store";
import { startLogoTestingJob, isTestingRunning, getTestingProgress } from "../lib/logo-tester";
import { COMPLIMENTS, COMPLIMENTS_FR, COMPLIMENTS_ES, COMPLIMENTS_DE, COMPLIMENTS_PT, COMPLIMENTS_IT, COMPLIMENTS_JA, COMPLIMENTS_NL, COMPLIMENTS_RU, COMPLIMENTS_PL, COMPLIMENTS_TR, JOKES, JOKES_FR, JOKES_ES, JOKES_DE, JOKES_PT, JOKES_IT, JOKES_JA, JOKES_NL, JOKES_RU, JOKES_PL, JOKES_TR, ENCOURAGEMENTS, ENCOURAGEMENTS_FR, ENCOURAGEMENTS_ES, ENCOURAGEMENTS_DE, ENCOURAGEMENTS_PT, ENCOURAGEMENTS_IT, ENCOURAGEMENTS_JA, ENCOURAGEMENTS_NL, ENCOURAGEMENTS_RU, ENCOURAGEMENTS_PL, ENCOURAGEMENTS_TR, EIGHT_BALL_RESPONSES, EIGHT_BALL_RESPONSES_FR, EIGHT_BALL_RESPONSES_ES, EIGHT_BALL_RESPONSES_DE, EIGHT_BALL_RESPONSES_PT, EIGHT_BALL_RESPONSES_IT, EIGHT_BALL_RESPONSES_JA, EIGHT_BALL_RESPONSES_NL, EIGHT_BALL_RESPONSES_RU, EIGHT_BALL_RESPONSES_PL, EIGHT_BALL_RESPONSES_TR, HUGS, HUGS_FR, HUGS_ES, HUGS_DE, HUGS_PT, HUGS_IT, HUGS_JA, HUGS_NL, HUGS_RU, HUGS_PL, HUGS_TR, getRandom, parseLanguage } from "./responses.js";
import { directGreeting } from "./ai-router.js";
import { isSendable } from "./message-utils.js";
import { type PrefixCommandContext } from "./message-handler-context.js";
import { randomDiscoverableCommand } from "./command-suggest.js";
import { commandDescription } from "./command-suggest-i18n.js";

// General and fun prefixed commands: say, greetings, compliment, joke,
// encouragement, hug, 8ball, dice, food and the logo guessing game setup.
// Extracted from the messageCreate command switch without behaviour changes.

export async function handleFunPrefixCommand(ctx: PrefixCommandContext): Promise<boolean> {
  const { openai, message, guildPrefix, responseLang, command, args } = ctx;
  switch (command) {
    // ── General ─────────────────────────────────────────────────────────────
    case "say": {
      const text = args.join(" ");
      if (!text) {
        await message.reply("❓ Tell me what to say! e.g. `!say Hello everyone`");
      } else {
        // Delete silently — bot may lack MANAGE_MESSAGES permission
        await message.delete().catch(() => null);
        if (isSendable(message.channel)) await message.channel.send(text);
      }
      return true;
    }

    case "bonjour":
    case "salut":
    case "hello":
    case "hi": {
      await message.reply(directGreeting(message, responseLang));
      return true;
    }

    // ── Fun ──────────────────────────────────────────────────────────────────
    case "compliment": {
      const lang = args[0] ? parseLanguage(args[0]) : responseLang;
      const list = lang === "fr" ? COMPLIMENTS_FR : lang === "es" ? COMPLIMENTS_ES : lang === "de" ? COMPLIMENTS_DE : lang === "pt" ? COMPLIMENTS_PT : lang === "it" ? COMPLIMENTS_IT : lang === "ja" ? COMPLIMENTS_JA : lang === "nl" ? COMPLIMENTS_NL : lang === "ru" ? COMPLIMENTS_RU : lang === "pl" ? COMPLIMENTS_PL : lang === "tr" ? COMPLIMENTS_TR : COMPLIMENTS;
      await message.reply(`${message.author.displayName}, ${getRandom(list)}`);
      return true;
    }

    case "joke": {
      const lang = args[0] ? parseLanguage(args[0]) : responseLang;
      const list = lang === "fr" ? JOKES_FR : lang === "es" ? JOKES_ES : lang === "de" ? JOKES_DE : lang === "pt" ? JOKES_PT : lang === "it" ? JOKES_IT : lang === "ja" ? JOKES_JA : lang === "nl" ? JOKES_NL : lang === "ru" ? JOKES_RU : lang === "pl" ? JOKES_PL : lang === "tr" ? JOKES_TR : JOKES;
      await message.reply(getRandom(list));
      return true;
    }

    case "encouragement":
    case "cheer": {
      const lang = args[0] ? parseLanguage(args[0]) : responseLang;
      const list = lang === "fr" ? ENCOURAGEMENTS_FR : lang === "es" ? ENCOURAGEMENTS_ES : lang === "de" ? ENCOURAGEMENTS_DE : lang === "pt" ? ENCOURAGEMENTS_PT : lang === "it" ? ENCOURAGEMENTS_IT : lang === "ja" ? ENCOURAGEMENTS_JA : lang === "nl" ? ENCOURAGEMENTS_NL : lang === "ru" ? ENCOURAGEMENTS_RU : lang === "pl" ? ENCOURAGEMENTS_PL : lang === "tr" ? ENCOURAGEMENTS_TR : ENCOURAGEMENTS;
      await message.reply(`${message.author.displayName}, ${getRandom(list)}`);
      return true;
    }

    case "hug": {
      const lang = args[0] ? parseLanguage(args[0]) : responseLang;
      const list = lang === "fr" ? HUGS_FR : lang === "es" ? HUGS_ES : lang === "de" ? HUGS_DE : lang === "pt" ? HUGS_PT : lang === "it" ? HUGS_IT : lang === "ja" ? HUGS_JA : lang === "nl" ? HUGS_NL : lang === "ru" ? HUGS_RU : lang === "pl" ? HUGS_PL : lang === "tr" ? HUGS_TR : HUGS;
      await message.reply(`${message.author.displayName}, ${getRandom(list)}`);
      return true;
    }

    case "8ball": {
      const firstArgIsLanguage = args[0] ? isValidUserLang(args[0].toLowerCase()) : false;
      const lang = firstArgIsLanguage ? parseLanguage(args.shift()) : responseLang;
      const question = args.join(" ");
      if (!question) {
        await message.reply(botText(responseLang, "eightBallPrompt", guildPrefix));
      } else {
        const answers = lang === "fr" ? EIGHT_BALL_RESPONSES_FR : lang === "es" ? EIGHT_BALL_RESPONSES_ES : lang === "de" ? EIGHT_BALL_RESPONSES_DE : lang === "pt" ? EIGHT_BALL_RESPONSES_PT : lang === "it" ? EIGHT_BALL_RESPONSES_IT : lang === "ja" ? EIGHT_BALL_RESPONSES_JA : lang === "nl" ? EIGHT_BALL_RESPONSES_NL : lang === "ru" ? EIGHT_BALL_RESPONSES_RU : lang === "pl" ? EIGHT_BALL_RESPONSES_PL : lang === "tr" ? EIGHT_BALL_RESPONSES_TR : EIGHT_BALL_RESPONSES;
        await message.reply(`${botText(lang, "eightBallQuestion", question)}\n${botText(lang, "eightBallAnswer", getRandom(answers))}`);
      }
      return true;
    }

    case "surprise":
    case "hasard":
    case "random": {
      const entry = randomDiscoverableCommand();
      const description = commandDescription(responseLang, entry.cmd, entry.desc);
      const french = responseLang === "fr";
      await message.reply(
        french
          ? `🎁 **Commande surprise :** ${entry.emoji} \`${guildPrefix}${entry.cmd}\` — ${description}\nEssaie-la, ou relance \`${guildPrefix}surprise\` pour en découvrir une autre !`
          : `🎁 **Surprise command:** ${entry.emoji} \`${guildPrefix}${entry.cmd}\` — ${description}\nGive it a try, or run \`${guildPrefix}surprise\` again to discover another one!`,
      );
      return true;
    }

    case "dice":
    case "roll": {
      const faces = parseInt(args[0] ?? "6");
      const nb = isNaN(faces) || faces < 2 ? 6 : Math.min(faces, 1000);
      const result = Math.floor(Math.random() * nb) + 1;
      await message.reply(botText(responseLang, "diceResult", String(nb), String(result)));
      return true;
    }

    case "food":
    case "aliment":
    case "produit": {
      await handleFood(message, args, openai);
      return true;
    }

    case "rate": {
      // !rate food <product> → food rate
      if (args[0]?.toLowerCase() === "food") {
        args.shift();
        await handleFoodRate(message, args, openai);
      } else {
        await message.reply(`❓ Try \`${guildPrefix}rate food <product>\` to rate a food product!`);
      }
      return true;
    }

    case "logo": {
      const logoSub = args[0]?.toLowerCase();
      const logoArg = args[1]?.toLowerCase();

      const requirePerm = () => {
        if (!message.member?.permissions.has(PermissionFlagsBits.ManageGuild)) {
          message.reply("🔒 You need **Manage Server** permission to use this command.").catch(() => null);
          return false;
        }
        return true;
      };

      if (logoSub === "stats") {
        const s = getStoreStats();
        const bar = (n: number, total: number) => {
          const pct = total > 0 ? Math.round((n / total) * 10) : 0;
          return "█".repeat(pct) + "░".repeat(10 - pct);
        };
        const embed = new EmbedBuilder()
          .setTitle("🏷️ Logo Brand Store — Stats")
          .setColor(0x5865f2)
          .addFields(
            { name: "Total brands",  value: `**${s.total}**`, inline: true },
            { name: "Tested",        value: `**${s.tested}** / ${s.total}`, inline: true },
            { name: "Untested",      value: `**${s.untested}**`, inline: true },
            { name: "✅ Approved",   value: `**${s.approved}**\n${bar(s.approved, s.total)}`, inline: true },
            { name: "📝 Text logos", value: `**${s.textLogos}** (excluded by OCR)`, inline: true },
            { name: "❌ Invalid",    value: `**${s.invalid}** (no image on logo.dev)`, inline: true },
          )
          .setFooter({ text: "Use !logo test start to test untested brands • !logo test all to re-test everything" });
        await message.reply({ embeds: [embed] });

      } else if (logoSub === "test") {
        if (!requirePerm()) return true;

        if (logoArg === "status") {
          const p = getTestingProgress();
          if (!p.running && p.total === 0) {
            await message.reply("💤 No test job has been run yet. Use `!logo test start` to begin.");
          } else {
            const pct = p.total > 0 ? Math.round((p.done / p.total) * 100) : 0;
            const bar = "█".repeat(Math.round(pct / 10)) + "░".repeat(10 - Math.round(pct / 10));
            await message.reply(
              `🔬 **Logo test${p.running ? " in progress" : " — last run"}**\n` +
              `Progress: \`${bar}\` **${pct}%** (${p.done}/${p.total})\n` +
              `✅ Approved: **${p.approved}**  •  📝 Text logos: **${p.textLogos}**  •  ❌ Invalid: **${p.invalid}**`,
            );
          }

        } else if (logoArg === "start" || logoArg === "all") {
          if (isTestingRunning()) {
            const p = getTestingProgress();
            const pct = p.total > 0 ? Math.round((p.done / p.total) * 100) : 0;
            const bar = "█".repeat(Math.round(pct / 10)) + "░".repeat(10 - Math.round(pct / 10));
            await message.reply(`⏳ A test job is already running — \`${bar}\` **${pct}%** (${p.done}/${p.total})`);
            return true;
          }
          const token = process.env["LOGO_DEV_PUBLIC_KEY"] ?? process.env["LOGO_DEV_TOKEN"] ?? "";
          const retestAll = logoArg === "all";
          startLogoTestingJob(token, retestAll);
          const s = getStoreStats();
          const toTest = retestAll ? s.total : s.untested;

          const buildTestContent = (): string => {
            const p = getTestingProgress();
            const pct = p.total > 0 ? Math.round((p.done / p.total) * 100) : 0;
            const filled = Math.round(pct / 10);
            const bar = "█".repeat(filled) + "░".repeat(10 - filled);
            if (!p.running && p.total > 0) {
              return (
                `✅ **Logo test complete!**\n` +
                `\`${bar}\` **100%** (${p.total}/${p.total})\n` +
                `✅ Approved: **${p.approved}**  •  📝 Text logos: **${p.textLogos}**  •  ❌ Invalid: **${p.invalid}**`
              );
            }
            return (
              `🔬 **Logo test in progress…** *(${toTest} brand${toTest !== 1 ? "s" : ""}${retestAll ? " — re-testing all" : ""})*\n` +
              `\`${bar}\` **${pct}%** (${p.done}/${p.total})\n` +
              `✅ Approved: **${p.approved}**  •  📝 Text logos: **${p.textLogos}**  •  ❌ Invalid: **${p.invalid}**`
            );
          };

          const liveMsg = await message.reply(buildTestContent());
          const liveInterval = setInterval(async () => {
            try {
              await liveMsg.edit(buildTestContent());
              if (!isTestingRunning()) clearInterval(liveInterval);
            } catch {
              clearInterval(liveInterval);
            }
          }, 5_000);

        } else {
          await message.reply(
            "**!logo test** subcommands:\n" +
            "`!logo test start` — test untested brands\n" +
            "`!logo test all` — re-test ALL brands\n" +
            "`!logo test status` — show progress",
          );
        }

      } else if (logoSub === "approve" && args[1]) {
        if (!requirePerm()) return true;
        const domain = args[1];
        const ok = await setBrandApproval(domain, true, false);
        await message.reply(ok ? `✅ **${domain}** marked as approved.` : `❌ Brand \`${domain}\` not found in the store.`);

      } else if ((logoSub === "exclude" || logoSub === "ban") && args[1]) {
        if (!requirePerm()) return true;
        const domain = args[1];
        const ok = await setBrandApproval(domain, false, true);
        await message.reply(ok ? `🚫 **${domain}** manually excluded from the game.` : `❌ Brand \`${domain}\` not found in the store.`);

      } else if ((logoSub === "include" || logoSub === "unban") && args[1]) {
        if (!requirePerm()) return true;
        const domain = args[1];
        const ok = await setBrandApproval(domain, true, false);
        await message.reply(ok ? `✅ **${domain}** re-included in the game.` : `❌ Brand \`${domain}\` not found in the store.`);

      } else if (logoSub === "add" && args[1] && args[2]) {
        if (!requirePerm()) return true;
        // !logo add <domain> <name> [tier:1|2|3] [category] [country] [hint...]
        const domain  = args[1]!;
        const name    = args[2]!;
        const tierRaw = Number(args[3] ?? "2");
        const tier: 1 | 2 | 3 = (tierRaw === 1 || tierRaw === 3) ? tierRaw : 2;
        const category = args[4] ?? "Brand";
        const country  = args[5] ?? "🌍";
        const hints    = args.slice(6);
        const result   = await addBrandToStore({ domain, name, tier, category, country, hints: hints.length ? hints : [] });
        if (result.ok) {
          const s = getStoreStats();
          await message.reply(
            `✅ **${name}** (\`${domain}\`) added to the store — tier **${tier}**, auto-approved.\n` +
            `Store now has **${s.total}** brand${s.total !== 1 ? "s" : ""} (${s.approved} approved).\n` +
            `💡 Run \`!logo test start\` to OCR-test the new brand.`,
          );
        } else {
          await message.reply(`❌ ${result.reason}`);
        }

      } else if ((logoSub === "remove" || logoSub === "delete") && args[1]) {
        if (!requirePerm()) return true;
        const domain = args[1]!;
        const ok = await removeBrandFromStore(domain);
        await message.reply(ok
          ? `🗑️ **${domain}** removed from the store.`
          : `❌ Brand \`${domain}\` not found in the store.`);

      } else if (logoSub === "bulkload") {
        if (!requirePerm()) return true;
        const { BULK_DOMAINS } = await import("./logo-domains-bulk.js");
        const { bulkSeedFromDomainList } = await import("./logo-brand-store.js");
        const statusMsg = await message.reply(`⏳ Loading **${BULK_DOMAINS.length}** domains into the store…`);
        const result = await bulkSeedFromDomainList(BULK_DOMAINS);
        const s = getStoreStats();
        await statusMsg.edit(
          `✅ Bulk load complete!\n` +
          `**${result.added}** new brands added · **${result.skipped}** already in store\n` +
          `Store now has **${s.total}** brands total.\n` +
          `💡 Run \`!logo test start\` to OCR-validate all untested entries.`,
        );

      } else {
        const embed = new EmbedBuilder()
          .setTitle("🏷️ Logo Brand Store — Admin")
          .setColor(0x5865f2)
          .addFields(
            {
              name: "📊 Info",
              value:
                "`!logo stats` — database statistics",
            },
            {
              name: "➕ Add / Remove",
              value:
                "`!logo add <domain> <name> [tier] [category] [country] [hint…]`\n" +
                "  → e.g. `!logo add zara.com Zara 2 Fashion 🇪🇸`\n" +
                "`!logo remove <domain>` — remove a brand",
            },
            {
              name: "📦 Bulk Load",
              value:
                "`!logo bulkload` — import ~1 200 domains from the built-in list",
            },
            {
              name: "🔬 OCR Testing",
              value:
                "`!logo test start` — test untested brands (image + OCR)\n" +
                "`!logo test all` — re-test all brands\n" +
                "`!logo test status` — current test progress",
            },
            {
              name: "✅ Approval",
              value:
                "`!logo approve <domain>` — manually approve a brand\n" +
                "`!logo exclude <domain>` — manually exclude a brand\n" +
                "`!logo include <domain>` — re-include a brand",
            },
          )
          .setFooter({ text: "Manage Server permission required for all commands" });
        await message.reply({ embeds: [embed] });
      }
      return true;
    }

    default:
      return false;
  }
  return false;
}
