import { EmbedBuilder, PermissionFlagsBits } from "discord.js";
import os from "os";
import { commandSuggestText } from "./command-suggest-i18n.js";
import { isMongoConnected, getDbStats } from "../lib/db";
import { getGroqCallCount, getUsageSnapshot, exceededUsageThresholds, exceededMonthlyUsageThresholds } from "../lib/bot-stats";
import { getMonthlyUsage, getMonthlyUsageHistory, formatMonthlyUsageHistoryFieldsFr, resolveUsageHistoryMonths } from "../lib/usage-monthly.js";
import { saveArtist, removeArtist, listArtists } from "./artist-cache";
import { sendSetupGuide } from "./help-builders.js";
import { configuredImageProviders } from "./image-provider.js";
import { handleAnimationTest } from "./shellgame.js";
import { isBotOwner } from "./owner.js";
import { type PrefixCommandContext } from "./message-handler-context.js";

// Setup guide, mode, owner status, artist cache, YouTube stream test and
// animation test prefixed commands. Extracted from the messageCreate command
// switch without behaviour changes.

export async function handleOwnerSetupPrefixCommand(ctx: PrefixCommandContext): Promise<boolean> {
  const { client, message, guildPrefix, responseLang, command, args } = ctx;
  switch (command) {
    // ── Setup guide (API keys) — multiple command aliases ────────────────────
    case "setup":
    case "instruction":
    case "guide":
    case "guia":
    case "guía": {
      await sendSetupGuide(message, responseLang);
      return true;
    }

    case "mode": {
      const modeRest = args.join(" ").toLowerCase().replace(/['\u2019\u02BC]/g, "'");
      const setupWords = ["emploi", "help", "setup", "guide", "ayuda", "hilfe", "ajuda", "aiuto", "ヘルプ", "hulp", "помощь", "pomoc", "yardım"];
      if (!setupWords.some((word) => modeRest.includes(word))) {
        await message.reply(commandSuggestText(responseLang, "modeHint", `${guildPrefix}guide`));
        return true;
      }
      await sendSetupGuide(message, responseLang);
      return true;
    }

    // ── Status (owner only) ──────────────────────────────────────────────────
    case "status": {
      if (!isBotOwner(message.author.id)) {
        await message.reply("🔒 Owner-only command.");
        return true;
      }
      const mongoOk  = isMongoConnected();
      const groqOk   = !!process.env["GROQ_API_KEY"];
      const sunoOk   = !!process.env["SUNO_API_KEY"];
      const imageProviders = configuredImageProviders();
      const token2Ok = !!process.env["DISCORD_TOKEN_2"];
      const guilds   = client.guilds.cache.size;
      const users    = client.guilds.cache.reduce((acc, g) => acc + g.memberCount, 0);
      const uptime   = process.uptime();
      const uh = Math.floor(uptime / 3600);
      const um = Math.floor((uptime % 3600) / 60);
      const us = Math.floor(uptime % 60);
      const uptimeStr = `${uh}h ${um}m ${us}s`;
      const mem    = process.memoryUsage();
      const memMb  = Math.round(mem.rss / 1024 / 1024);
      const memMax = Math.round(os.totalmem() / 1024 / 1024);

      // MongoDB storage stats
      const MONGO_LIMIT_MB = 512;
      const dbSt = await getDbStats();
      let mongoValue: string;
      if (!mongoOk) {
        mongoValue = "⚠️ Fallback JSON";
      } else if (!dbSt) {
        mongoValue = "✅ Connecté";
      } else {
        const usedMb = (dbSt.storageSize / 1024 / 1024).toFixed(1);
        const pct    = Math.min((dbSt.storageSize / (MONGO_LIMIT_MB * 1024 * 1024)) * 100, 100);
        const filled = Math.round(pct / 10);
        const bar    = `\`${"█".repeat(filled)}${"░".repeat(10 - filled)}\``;
        mongoValue   = `✅ ${usedMb} MB / ${MONGO_LIMIT_MB} MB\n${bar} **${pct.toFixed(1)}%**\n${dbSt.objects} docs • ${dbSt.collections} collections`;
      }

      // Provider usage this session (counters only; thresholds just warn)
      const usage = getUsageSnapshot();
      const usageAlerts = exceededUsageThresholds(usage);
      const groqCalls = getGroqCallCount();
      const groqValue = groqOk
        ? `✅ Active\n**${groqCalls}** appel${groqCalls !== 1 ? "s" : ""} cette session`
        : "❌ Désactivée";
      const elevenLabsOk = !!(process.env["ELEVENLABS_API_KEY"] && process.env["ELEVENLABS_VOICE_ID"]);
      const elevenLabsValue = elevenLabsOk
        ? `✅ Active\n**${usage.elevenLabsCalls}** appel${usage.elevenLabsCalls !== 1 ? "s" : ""} • **${usage.elevenLabsChars}** caractères cette session`
        : "❌ Désactivée";
      const sunoValue = sunoOk
        ? `✅ Active\n**${usage.sunoGenerations}** génération${usage.sunoGenerations !== 1 ? "s" : ""} cette session`
        : "❌ Désactivée";
      const imagesValue = imageProviders.length
        ? `✅ ${imageProviders.join(" → ")}\n**${usage.imageGenerations}** génération${usage.imageGenerations !== 1 ? "s" : ""} cette session`
        : "❌ Désactivée";
      // Persisted current-month totals (survive restarts; null without Mongo)
      const monthly = await getMonthlyUsage().catch(() => null);
      const monthlyAlerts = exceededMonthlyUsageThresholds(monthly);
      const alertLines = [
        usageAlerts.length
          ? `⚠️ Session : ${usageAlerts.join(", ")}`
          : "✅ Session : aucun seuil atteint",
        monthly
          ? (monthlyAlerts.length
              ? `⚠️ Mois en cours : ${monthlyAlerts.join(", ")}`
              : "✅ Mois en cours : aucun seuil atteint")
          : "⚠️ Mois en cours : indisponible (MongoDB absent)",
      ];
      const usageAlertValue = `${alertLines.join("\n")}\n(compteurs seulement, rien n'est bloqué)`;
      const monthlyValue = monthly
        ? `Groq **${monthly.groqCalls}** • ElevenLabs **${monthly.elevenLabsChars}** car. • Suno **${monthly.sunoGenerations}** • Images **${monthly.imageGenerations}**\n(${monthly.month}, persisté dans MongoDB)`
        : "⚠️ Indisponible (MongoDB absent) — compteurs de session seulement";
      // Previous months too, so a restart or a new month keeps the trend.
      // `!status <months>` overrides USAGE_HISTORY_MONTHS (default 6, 1-24);
      // an invalid argument silently keeps the configured length.
      const historyMonths = resolveUsageHistoryMonths(args[0]);
      const monthlyHistory = await getMonthlyUsageHistory(historyMonths).catch(() => null);
      const monthlyHistoryFields = monthlyHistory?.length
        ? formatMonthlyUsageHistoryFieldsFr(monthlyHistory).map((value, index) => ({
            name: index === 0
              ? `📆 Historique usage (${monthlyHistory.length} mois)`
              : "📆 Historique usage (suite)",
            value,
            inline: false,
          }))
        : [{ name: `📆 Historique usage (${historyMonths} mois)`, value: "⚠️ Indisponible (MongoDB absent)", inline: false }];

      // RAM bar
      const ramPct    = Math.min(Math.round((memMb / memMax) * 100), 100);
      const ramFilled = Math.round(ramPct / 10);
      const ramBar    = `\`${"█".repeat(ramFilled)}${"░".repeat(10 - ramFilled)}\``;
      const ramValue  = `${memMb} MB / ${memMax} MB\n${ramBar} **${ramPct}%**`;

      const SP = { name: "\u200b", value: "\u200b", inline: true }; // 2-col spacer

      const embed = new EmbedBuilder()
        .setTitle("🤖 Bot Status")
        .setColor(mongoOk ? 0x57f287 : 0xfee75c)
        .addFields(
          { name: "🗄️ MongoDB",       value: mongoValue,                                  inline: true },
          { name: "🧠 Groq IA",        value: groqValue,                                   inline: true },
          SP,
          { name: "🎵 Suno",           value: sunoValue,                                  inline: true },
          { name: "🖼️ Images",         value: imagesValue,                                inline: true },
          SP,
          { name: "🗣️ ElevenLabs",     value: elevenLabsValue,                            inline: true },
          { name: "📊 Alertes usage",  value: usageAlertValue,                            inline: true },
          SP,
          { name: "📅 Usage du mois",  value: monthlyValue,                               inline: true },
          SP,
          ...monthlyHistoryFields,
          { name: "⚔️ AI Battle",      value: token2Ok ? "✅ Active" : "❌ Désactivée",   inline: true },
          { name: "🏠 Serveurs",        value: `**${guilds}** serveur${guilds !== 1 ? "s" : ""}\n${users} membres`,  inline: true },
          SP,
          { name: "⏱️ Uptime",          value: uptimeStr,                                  inline: true },
          { name: "💾 RAM",             value: ramValue,                                   inline: true },
          SP,
        )
        .setTimestamp();
      await message.reply({ embeds: [embed] });
      return true;
    }

    // ── YouTube cookie/stream test (owner only) ──────────────────────────────
    case "artist": {
      const isArtistAdmin =
        isBotOwner(message.author.id) ||
        message.member?.permissions.has(PermissionFlagsBits.ManageGuild);
      if (!isArtistAdmin) {
        await message.reply("🔒 Only admins can manage the artist list.");
        return true;
      }
      const subCmd = args[0]?.toLowerCase();
      const artistName = args.slice(1).join(" ").trim();

      if (subCmd === "add") {
        if (!artistName) { await message.reply("❓ Usage: `!artist add <name>`"); return true; }
        await saveArtist(artistName);
        await message.reply(`✅ **${artistName}** added to the artist list. \`!${artistName.toLowerCase()}\` now works.`);
      } else if (subCmd === "remove" || subCmd === "delete") {
        if (!artistName) { await message.reply("❓ Usage: `!artist remove <name>`"); return true; }
        const removed = await removeArtist(artistName);
        await message.reply(removed
          ? `🗑️ **${artistName}** removed from the artist list.`
          : `❓ **${artistName}** was not in the list.`);
      } else if (subCmd === "list" || !subCmd) {
        const all = listArtists();
        if (all.length === 0) {
          await message.reply("📋 No artists registered yet. Use `!artist add <name>` to add one.");
        } else {
          const chunks: string[] = [];
          let chunk = "";
          for (const name of all) {
            const line = `• ${name}\n`;
            if (chunk.length + line.length > 1800) { chunks.push(chunk); chunk = ""; }
            chunk += line;
          }
          if (chunk) chunks.push(chunk);
          await message.reply(`📋 **Registered artists (${all.length}):**\n${chunks[0]}`);
          if (message.channel.isSendable()) {
            for (let i = 1; i < chunks.length; i++) await message.channel.send(chunks[i]!);
          }
        }
      } else {
        await message.reply("❓ Usage:\n`!artist add <name>` — register an artist\n`!artist remove <name>` — unregister\n`!artist list` — show all");
      }
      return true;
    }

    case "yt-test":
    case "yttest": {
      if (!isBotOwner(message.author.id)) {
        await message.reply("🔒 Owner-only command.");
        return true;
      }

      const statusMsg = await message.reply("🔍 Testing YouTube…");

      // 1. Cookie file status
      const ytCookiesRaw = process.env["YT_COOKIES"] ?? "";
      const cookieSet = ytCookiesRaw.length > 0;
      let cookieEntries = 0;
      if (cookieSet) {
        try {
          const { readFileSync, existsSync } = await import("fs");
          const cookiePath = "/tmp/yt-cookies.txt";
          if (existsSync(cookiePath)) {
            const content = readFileSync(cookiePath, "utf8");
            cookieEntries = content.split("\n").filter(l => l.trim() && !l.startsWith("#")).length;
          }
        } catch { /* ignore */ }
      }

      // 2. Live yt-dlp test on a short public video (Rick Astley — 3:32)
      const testUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
      let ytResult = "⏳ test…";
      let ytError = "";
      try {
        const { execFile } = await import("child_process");
        const { promisify } = await import("util");
        const exec = promisify(execFile);
        const { existsSync } = await import("fs");
        const homeBin = `${process.env["HOME"] ?? "/home/runner"}/.local/bin/yt-dlp`;
        const bin = existsSync(homeBin) ? homeBin : "yt-dlp";
        const cookieArgs = cookieEntries > 0 ? ["--cookies", "/tmp/yt-cookies.txt"] : [];
        const { stdout } = await exec(
          bin,
          [
            "--print", "%(title)s",
            "--no-playlist",
            "--no-check-formats",
            "--extractor-args=youtube:player_client=android;formats=missing_pot",
            ...cookieArgs,
            testUrl,
          ],
          { timeout: 25_000, maxBuffer: 256 * 1024 },
        );
        ytResult = `✅ \`${stdout.trim().slice(0, 60)}\``;
      } catch (err) {
        const msg = String((err as { stderr?: string })?.stderr ?? err);
        ytResult = "❌ Échec";
        ytError = msg.slice(0, 200);
      }

      const embed = new EmbedBuilder()
        .setTitle("🧪 Diagnostic YouTube")
        .setColor(ytResult.startsWith("✅") ? 0x57f287 : 0xed4245)
        .addFields(
          {
            name: "🍪 Cookies",
            value: cookieSet
              ? (cookieEntries > 0 ? `✅ ${cookieEntries} entrées chargées` : "⚠️ Secret défini mais 0 entrées — les sauts de ligne sont perdus à la saisie. Encode en base64 avant de coller.")
              : "❌ `YT_COOKIES` non défini",
            inline: false,
          },
          { name: "▶️ Lecture test", value: ytResult, inline: false },
          ...(ytError ? [{ name: "⚠️ Erreur yt-dlp", value: `\`\`\`${ytError}\`\`\``, inline: false }] : []),
        )
        .setFooter({ text: "Client utilisé : android+formats=missing_pot • Vidéo test : Rick Astley" });

      await statusMsg.edit({ content: "", embeds: [embed] });
      return true;
    }

    // ── Animation test ───────────────────────────────────────────────────────
    case "animation": {
      if (args[0]?.toLowerCase() === "test") {
        await handleAnimationTest(message);
      } else {
        await message.reply(`🎩 Unknown sub-command. Usage: \`${guildPrefix}animation test\``);
      }
      return true;
    }

    default:
      return false;
  }
  return false;
}
