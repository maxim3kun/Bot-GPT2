import { AttachmentBuilder, Client, Message, EmbedBuilder, GuildMember, PermissionFlagsBits, MessageFlags } from "discord.js";
import OpenAI from "openai";
import { logger } from "../lib/logger";
import { playTrivia, startLogoGameFromButton } from "../games";
import { joinVoice, leaveVoice } from "./voice";
import {
  playRadio, buildRadioListEmbed, playYoutube, nowPlaying, RADIO_STATIONS, searchAndQueue, getQueueEmbed,
  consumePendingVoiceCmd, pauseToggle, skipCurrentTrack, stopForGuild, buildNpButtonRows, buildRadioNpButtonRows,
  radioStates, consumePendingSearch, navigateSearch, nextRadioStation, execSwitchRadioStation,
} from "./radio";
import { addLike, removeLike, isLiked } from "./likes-store";
import { startKaraoke } from "./karaoke";
import { generateMusicTrack } from "./music-generation-commands.js";
import {
  startQuestSetup, showQuestList, showQuestProfile, resetQuests, addQuestWithCoach, showQuestStats, negotiateQuests,
  improveActiveQuests, handleQuestReminderButton, handleQuestProposalButton,
} from "./quests";
import { handleProfileCosmeticSlashCommand } from "./player-profile-cosmetics.js";
import { shazam } from "./shazam";
import { getPrefix } from "./prefix-store";
import { getEffectiveLanguage } from "./effective-language.js";
import { botText } from "./bot-i18n.js";
import { saveArtist, getMatchingArtists } from "./artist-cache";
import { formatSearchSources } from "../lib/web-search.js";
import {
  JOKES, JOKES_FR, JOKES_ES, JOKES_DE, JOKES_PT, JOKES_IT, JOKES_JA, JOKES_NL, JOKES_RU, JOKES_PL, JOKES_TR,
  EIGHT_BALL_RESPONSES, EIGHT_BALL_RESPONSES_FR, EIGHT_BALL_RESPONSES_ES, EIGHT_BALL_RESPONSES_DE,
  EIGHT_BALL_RESPONSES_PT, EIGHT_BALL_RESPONSES_IT, EIGHT_BALL_RESPONSES_JA, EIGHT_BALL_RESPONSES_NL,
  EIGHT_BALL_RESPONSES_RU, EIGHT_BALL_RESPONSES_PL, EIGHT_BALL_RESPONSES_TR, getRandom, parseLanguage,
} from "./responses.js";
import { type HelpLanguage, sendHelpPaginator } from "./help-builders.js";
import { createSlashMessageAdapter, replyToSlash } from "./slash-message-adapter.js";
import { handleDefine } from "./define.js";
import { handleQrCreate } from "./qrcode.js";
import { toggleEcho } from "./echo.js";
import { handlePokemon } from "./pokemon.js";
import { sendGeneratedImage } from "./image-command.js";
import {
  cancelPrivateAgendaReminder, handlePrivateAgendaDeletionButton, snoozePrivateAgendaReminder,
  undoRecentPrivateAgendaEvent,
} from "./private-agenda.js";
import { handleBotReplyDeletionButton } from "./ai-bot-message-deletion.js";
import { handleDjButton } from "./dj.js";
import { handleSoundboardButton } from "./soundboard.js";
import {
  handleConsentButton, handleGeminiDirectConsentButton, handleGeminiRoutingConsentButton, handleMemoryConsentButton,
} from "./ai-consent.js";
import {
  cancelResearchChartMeasureSelection, completeResearchChartMeasureSelection, removeResearchChartMeasureQuestion,
  researchChartMeasureCopy, researchChartNotice,
} from "./research-charts.js";
import { openResearchChartInputModal, submitResearchChartInput } from "./research-chart-input.js";
import { registerChart } from "./ai-chart-context.js";
import { getSearchSources } from "./ai-research-sources.js";
import { canUsePendingSearch } from "./radio.js";
import { handleCorrectionChoice } from "./ai-corrections.js";
import { handleTransportSearch, transportCityAutocomplete } from "./transport-menu.js";
import { handleTierlistButton } from "./tierlist.js";
import { handleBlindtestButton } from "./blindtest.js";
import { handleMgButton } from "./milliongame.js";
import { startShellGame, handleShellGameButton, showShellGameStats } from "./shellgame.js";
import { handleCasinoButton, handleCasinoCommand } from "./casino.js";
import { handlePollCommand } from "./poll.js";
import { handleTranslationButton, translationInteractionError } from "./translation-command.js";
import {
  moduleForMessageCommand, moduleDependencyForCommand, recordModuleSuccess, getModuleLastFailureAt,
  reportModuleFailure,
} from "./module-technician.js";
import { moduleFallbackMessage, runModuleWithFallback } from "./module-fallback.js";
import { buildCryptoPaperEmbed, cryptoPaperSimulator, getKrakenQuote, isCryptoAsset } from "./crypto-simulator.js";
import { buildCrossoverBacktestEmbed, CRYPTO_STRATEGY, getBinanceHourlyCandles, runSmaCrossoverBacktest } from "./crypto-strategy.js";
import { buildCryptoPaperAutopilotEmbed, cryptoPaperAutopilot } from "./crypto-paper-autopilot.js";
import { binanceLiveConnection } from "./binance-live-connection.js";
import { loadPlayerProfileCardData } from "./player-profile-card-data.js";
import { getAiResponseLanguage } from "./ai-conversation-history.js";

// ── Interaction handlers ─────────────────────────────────────────────────────
// Autocomplete, slash commands, the research-chart modal and every button
// interaction, registered in the same order as they were in bot.ts.
// Extracted without behaviour changes; the OpenAI client is injected by the
// bot entry point.

export interface InteractionHandlerDeps {
  openai: OpenAI | null;
}

export function registerInteractionHandlers(client: Client, deps: InteractionHandlerDeps): void {
  const { openai } = deps;

  // ── Autocomplete handler ─────────────────────────────────────────────────────
  // Lazy play-dl loader (separate instance from radio's, used only for autocomplete)
  let _acPlay: typeof import("play-dl") | null = null;
  const getAcPlay = async (): Promise<typeof import("play-dl")> => {
    if (!_acPlay) _acPlay = await import("play-dl") as typeof import("play-dl");
    return _acPlay;
  };

  client.on("interactionCreate", async (interaction) => {
    if (!interaction.isAutocomplete()) return;
    if (interaction.commandName === "bus") {
      const focused = interaction.options.getFocused(true);
      if (focused.name !== "ville" || typeof focused.value !== "string" || focused.value.trim().length < 3) {
        await interaction.respond([]);
        return;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const suggestions = await Promise.race([
          transportCityAutocomplete(focused.value),
          new Promise<[]>(resolve => {
            timer = setTimeout(() => resolve([]), 2_000);
            timer.unref();
          }),
        ]);
        await interaction.respond(suggestions);
      } catch {
        await interaction.respond([]);
      } finally {
        if (timer) clearTimeout(timer);
      }
      return;
    }
    if (interaction.commandName !== "youtube") return;

    const focused = interaction.options.getFocused(true);
    try {
      if (focused.name === "artist") {
        const query = focused.value.trim();
        if (!query) { await interaction.respond([]); return; }

        // 1. Pull from local artist cache
        const cached = getMatchingArtists(query, 15).map(a => ({ name: a, value: a }));
        if (cached.length >= 20) { await interaction.respond(cached.slice(0, 25)); return; }

        // 2. Supplement with YouTube channel names via play-dl
        try {
          const play = await getAcPlay();
          const results = await Promise.race([
            play.search(query, { source: { youtube: "video" }, limit: 10 }),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 2400)),
          ]);
          const channels = [
            ...new Set(
              (results as any[])
                .map((r: any) => (r.channel?.name as string | undefined)?.replace(/\s*-?\s*(Topic|VEVO|Official.*$)/i, "").trim())
                .filter((n): n is string => !!n && n.toLowerCase().includes(query.toLowerCase())),
            ),
          ].map(n => n.replace(/\b\w/g, c => c.toUpperCase()));

          const all = [...cached];
          for (const ch of channels) {
            if (!all.find(a => a.value.toLowerCase() === ch.toLowerCase())) all.push({ name: ch, value: ch });
          }
          await interaction.respond(all.slice(0, 25));
        } catch {
          await interaction.respond(cached.slice(0, 25));
        }
        return;
      }

      if (focused.name === "song") {
        const artist = interaction.options.getString("artist") ?? "";
        const partial = focused.value.trim();
        const searchQ = [artist, partial].filter(Boolean).join(" ");
        if (!searchQ) { await interaction.respond([]); return; }
        try {
          const play = await getAcPlay();
          const results = await Promise.race([
            play.search(searchQ, { source: { youtube: "video" }, limit: 8 }),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 2400)),
          ]);
          const choices = (results as any[])
            .filter((r: any) => r?.url && r?.title)
            .map((r: any) => ({ name: (r.title as string).slice(0, 100), value: r.url as string }))
            .slice(0, 25);
          await interaction.respond(choices);
        } catch {
          await interaction.respond([]);
        }
        return;
      }

      await interaction.respond([]);
    } catch {
      await interaction.respond([]).catch(() => null);
    }
  });

  // ── Slash command handler ─────────────────────────────────────────────────────

  client.on("interactionCreate", async (interaction) => {
    if (!interaction.isChatInputCommand()) return;
    const commandModule = moduleForMessageCommand(interaction.commandName);
    const failureBefore = getModuleLastFailureAt(commandModule);

    try {
      const casinoSubcommand = interaction.commandName === "casino"
        ? interaction.options.getSubcommand()
        : "";
      const questAction = interaction.commandName === "quest"
        ? interaction.options.getString("action")
        : "";
      const casinoGroup = interaction.commandName === "casino"
        ? interaction.options.getSubcommandGroup(false)
        : null;
      if (interaction.commandName === "crypto"
        || interaction.commandName === "profile"
        || (interaction.commandName === "quest" && ["add", "edit", "improve", "negotiate"].includes(questAction ?? ""))
        || (interaction.commandName === "casino" && (
          ["solde", "quotidien", "defis", "reclamer", "tip"].includes(casinoSubcommand)
          || casinoGroup === "boutique"
          || casinoGroup === "surnom"
        ))) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      } else {
        await interaction.deferReply();
      }
      const responseLang = getEffectiveLanguage(interaction.guildId, interaction.user.id);

      // Fetch full GuildMember for voice-state access
      const member = interaction.member instanceof GuildMember
        ? interaction.member
        : interaction.guild
          ? await interaction.guild.members.fetch(interaction.user.id).catch(() => null)
          : null;

      const fakeMsg = createSlashMessageAdapter(interaction, member);

      switch (interaction.commandName) {
        case "bus": {
          const city = interaction.options.getString("ville", true);
          await handleTransportSearch(fakeMsg, { place: city, territory: "fr", mode: "bus" },
            responseLang, getPrefix(interaction.guildId));
          break;
        }

        case "poll":
          await handlePollCommand(fakeMsg, [
            interaction.options.getString("question", true), "|", interaction.options.getString("choices", true),
          ], responseLang);
          break;

        case "help": {
          const lang = (interaction.options.getString("lang") ?? responseLang) as HelpLanguage;
          await sendHelpPaginator(interaction, lang);
          break;
        }

        case "radio": {
          const station = interaction.options.getString("station")?.toLowerCase();
          if (!station) {
            await interaction.editReply({ embeds: [buildRadioListEmbed(1)] });
          } else {
            await playRadio(fakeMsg, station);
          }
          break;
        }

        case "karaoke": {
          if (!interaction.guildId) { await interaction.editReply("❌ This command only works in a server."); break; }
          const query = interaction.options.getString("song", true);
          await startKaraoke(fakeMsg, query);
          break;
        }

        case "music": {
          const prompt = interaction.options.getString("prompt", true);
          await runModuleWithFallback(
            fakeMsg,
            "music",
            () => generateMusicTrack(fakeMsg, prompt, "slash music"),
            async () => {
              await fakeMsg.reply(moduleFallbackMessage("music", responseLang));
              return false;
            },
            "suno",
          );
          break;
        }

        case "image": {
          const desc = interaction.options.getString("description", true);
          const imageLanguage = getAiResponseLanguage(
            interaction.user.id,
            desc,
            getEffectiveLanguage(interaction.guildId, interaction.user.id),
          );
          await sendGeneratedImage(fakeMsg, desc, imageLanguage);
          break;
        }

        case "quest": {
          const action = interaction.options.getString("action") ?? "start";
          if      (action === "list")    await showQuestList(fakeMsg);
          else if (action === "profile") await showQuestProfile(fakeMsg);
          else if (action === "stats")   await showQuestStats(fakeMsg);
          else if (action === "reset")   await resetQuests(fakeMsg);
          else if (action === "add") {
            await addQuestWithCoach(
              fakeMsg,
              interaction.options.getString("goal") ?? "",
              openai,
              { details: interaction.options.getString("details") ?? "", allowFollowup: false },
            );
          } else if (action === "edit" || action === "negotiate") {
            await negotiateQuests(
              fakeMsg,
              openai,
              interaction.options.getString("request") ?? "",
              interaction.options.getString("details") ?? "",
              false,
            );
          } else if (action === "improve") {
            await improveActiveQuests(fakeMsg, openai, false);
          } else await startQuestSetup(fakeMsg, openai);
          break;
        }

        case "shazam": {
          await shazam(fakeMsg);
          break;
        }

        case "define": {
          const word = interaction.options.getString("word", true);
          await handleDefine(word, interaction.locale, (opts) => interaction.editReply(opts as Parameters<typeof interaction.editReply>[0]));
          break;
        }

        case "qr": {
          const text = interaction.options.getString("text");
          const image = interaction.options.getAttachment("image");
          if (image) {
            if (!image.contentType?.startsWith("image/")) {
              await interaction.editReply("❌ Please attach a valid image file.");
              break;
            }
            try {
              const jsQRMod = await import("jsqr");
              const jsQR = (jsQRMod as unknown as { default: typeof import("jsqr").default }).default ?? jsQRMod;
              const sharpMod = (await import("sharp")).default;
              const res = await fetch(image.url);
              const buf = Buffer.from(await res.arrayBuffer());
              const { data, info } = await sharpMod(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
              const code = (jsQR as (d: Uint8ClampedArray, w: number, h: number) => { data: string } | null)(
                new Uint8ClampedArray(data), info.width, info.height,
              );
              if (!code) {
                const loc = interaction.locale;
                await interaction.editReply(loc.startsWith("fr") ? "❌ Aucun QR code trouvé dans l'image." : loc.startsWith("es") ? "❌ No se encontró ningún código QR." : "❌ No QR code found in the image.");
              } else {
                const embed = new EmbedBuilder().setColor(0x57f287).setTitle("✅ QR Code detected")
                  .addFields({ name: "Content", value: `\`\`\`${code.data.slice(0, 1000)}\`\`\`` });
                await interaction.editReply({ embeds: [embed] });
              }
            } catch (err) {
              logger.error({ err }, "QR read slash error");
              await interaction.editReply("❌ Could not read the image.");
            }
          } else if (text) {
            await handleQrCreate(text, interaction.locale, (opts) => interaction.editReply(opts as Parameters<typeof interaction.editReply>[0]));
          } else {
            const loc = interaction.locale;
            await interaction.editReply(loc.startsWith("fr")
              ? "📷 Fournis un **texte** à encoder OU joins une **image** à lire."
              : loc.startsWith("es")
                ? "📷 Proporciona un **texto** OU adjunta una **imagen** para leer."
                : "📷 Provide **text** to encode OR attach an **image** to read.");
          }
          break;
        }

        case "echo": {
          if (!interaction.guildId) { await interaction.editReply("❌ Server only."); break; }
          const result = toggleEcho(interaction.guildId, interaction.channelId);
          await interaction.deleteReply().catch(() => null);
          await interaction.followUp({ content: result, ephemeral: true });
          break;
        }

        case "pokemon": {
          const pokeName = interaction.options.getString("name", true);
          await handlePokemon(pokeName, responseLang, (opts) => interaction.editReply(opts as Parameters<typeof interaction.editReply>[0]));
          break;
        }

        case "crypto": {
          const action = interaction.options.getSubcommandGroup(false) ?? interaction.options.getSubcommand();
          const fr = responseLang === "fr";
          if (action === "reel") {
            const result = await binanceLiveConnection.getBalance(interaction.user.id);
            if (result.status === "ready") {
              const locale = fr ? "fr-FR" : "en-GB";
              const estimate = new Intl.NumberFormat(locale, {
                style: "currency",
                currency: "EUR",
                minimumFractionDigits: 2,
                maximumFractionDigits: 6,
              });
              const totalEstimate = new Intl.NumberFormat(locale, {
                style: "currency",
                currency: "EUR",
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              });
              const rows = result.balances.slice(0, 25).map(({ asset, free, locked, estimatedValueEur }) => {
                const lockedAmount = Number(locked) > 0
                  ? ` · ${fr ? "Bloqué" : "Locked"} ${locked}`
                  : "";
                const estimatedValue = estimatedValueEur === null
                  ? fr ? "Valeur EUR indisponible" : "EUR value unavailable"
                  : `≈ ${estimate.format(estimatedValueEur)}`;
                return `\`${asset}\` · ${fr ? "Libre" : "Available"} ${free}${lockedAmount} · ${estimatedValue}`;
              });
              if (result.balances.length > rows.length) {
                rows.push(fr
                  ? `… et ${result.balances.length - 25} autres actifs`
                  : `… and ${result.balances.length - 25} more assets`);
              }
              const totalLine = result.valuation.estimatedTotalEur === null
                ? fr
                  ? "Valeur totale estimée : indisponible"
                  : "Estimated total value: unavailable"
                : result.valuation.status === "partial"
                  ? fr
                    ? `Sous-total estimé : **${totalEstimate.format(result.valuation.estimatedTotalEur)}** · estimation partielle`
                    : `Estimated subtotal: **${totalEstimate.format(result.valuation.estimatedTotalEur)}** · partial estimate`
                  : fr
                    ? `Valeur totale estimée : **${totalEstimate.format(result.valuation.estimatedTotalEur)}**`
                    : `Estimated total value: **${totalEstimate.format(result.valuation.estimatedTotalEur)}**`;
              const embed = new EmbedBuilder()
                .setColor(0x5865f2)
                .setTitle(fr ? "Solde Binance Spot" : "Binance Spot balance")
                .setDescription(rows.length
                  ? `${totalLine}\n\n${rows.join("\n")}`
                  : fr ? "Aucun actif non nul." : "No non-zero assets.");
              if (result.valuation.unpricedAssets.length) {
                embed.addFields({
                  name: fr ? "Estimation indisponible pour" : "No estimate for",
                  value: result.valuation.unpricedAssets.slice(0, 10).map(asset => `\`${asset}\``).join(", "),
                  inline: false,
                });
              }
              embed.setFooter({
                text: fr
                  ? "Estimations indicatives à partir des cours Binance Spot; valeur de vente réelle susceptible de varier."
                  : "Indicative estimates from Binance Spot prices; actual selling value may vary.",
              });
              await interaction.editReply({ embeds: [embed] });
              break;
            }
            const messages = fr
              ? {
                  forbidden: "🔒 Cette vérification est réservée au propriétaire du bot.",
                  not_configured: "🔐 Clé Binance absente. Ajoute une clé **en lecture seule** dans les Secrets Replit, jamais dans Discord ou le code.",
                  invalid_credentials: "❌ Binance ne reconnaît pas la clé API. Vérifie que la clé et le secret associés sont ceux de la même clé.",
                  access_restricted: "🔒 Binance refuse cet accès. Vérifie que la lecture du compte est autorisée et que l’adresse IP du serveur est permise dans les restrictions de la clé.",
                  signature_error: "🔐 Binance refuse la signature. La clé API et le secret ne correspondent peut-être pas.",
                  timestamp_error: "🕒 Binance refuse l’horodatage de la demande. Réessaie dans un instant.",
                  invalid_time_response: "⚠️ Binance a renvoyé une réponse inattendue pour son horloge. Aucun solde n’a été affiché.",
                  invalid_permissions_response: "⚠️ Binance a renvoyé une réponse inattendue pour les permissions de la clé. Aucun solde n’a été affiché.",
                  invalid_balance_response: "⚠️ Binance a renvoyé une réponse inattendue pour le portefeuille. Aucun solde n’a été affiché.",
                  balance_list_missing: "⚠️ Binance n’a pas renvoyé la liste des soldes. Aucun solde n’a été affiché.",
                  balance_list_invalid: "⚠️ Binance a renvoyé une liste de soldes inexploitable. Aucun solde n’a été affiché.",
                  balance_entry_invalid: "⚠️ Binance a renvoyé une ligne de solde illisible. Aucun solde n’a été affiché.",
                  balance_asset_invalid: "⚠️ Un solde non nul de Binance porte un symbole d’actif illisible. Je ne l’affiche pas pour éviter de mal l’attribuer.",
                  balance_value_invalid: "⚠️ Binance a renvoyé un montant de solde inexploitable. Aucun solde n’a été affiché.",
                  rate_limited: "⏳ Binance limite temporairement les demandes. Réessaie dans un instant.",
                  unsafe_permissions: "⛔ Clé refusée : elle doit être en lecture seule, sans trading, retrait, transfert, marge ni contrats à terme.",
                  network_error: "⚠️ Binance n’est pas joignable pour le moment.",
                  exchange_error: "⚠️ Binance rencontre un problème temporaire. Aucun solde n’a été affiché.",
                }
              : {
                  forbidden: "🔒 This check is reserved for the bot owner.",
                  not_configured: "🔐 Binance key missing. Add a **read-only** key in Replit Secrets, never in Discord or code.",
                  invalid_credentials: "❌ Binance does not recognize the API key. Check that the API key and secret belong to the same key.",
                  access_restricted: "🔒 Binance denied this access. Check that account reading is enabled and the server IP is allowed by the key restrictions.",
                  signature_error: "🔐 Binance rejected the signature. The API key and secret may not match.",
                  timestamp_error: "🕒 Binance rejected the request timestamp. Try again shortly.",
                  invalid_time_response: "⚠️ Binance returned an unexpected clock response. No balance was displayed.",
                  invalid_permissions_response: "⚠️ Binance returned an unexpected API-key permissions response. No balance was displayed.",
                  invalid_balance_response: "⚠️ Binance returned an unexpected wallet response. No balance was displayed.",
                  balance_list_missing: "⚠️ Binance did not return the balances list. No balance was displayed.",
                  balance_list_invalid: "⚠️ Binance returned an unusable balances list. No balance was displayed.",
                  balance_entry_invalid: "⚠️ Binance returned an unreadable balance row. No balance was displayed.",
                  balance_asset_invalid: "⚠️ A non-zero Binance balance has an unreadable asset symbol. It was hidden to avoid mislabeling it.",
                  balance_value_invalid: "⚠️ Binance returned an unusable balance amount. No balance was displayed.",
                  rate_limited: "⏳ Binance is temporarily rate-limiting requests. Try again shortly.",
                  unsafe_permissions: "⛔ Key rejected: it must be read-only, with trading, withdrawals, transfers, margin and futures disabled.",
                  network_error: "⚠️ Binance is unreachable right now.",
                  exchange_error: "⚠️ Binance has a temporary problem. No balance was displayed.",
                };
            await interaction.editReply(messages[result.status]);
          } else if (action === "pilote") {
            const pilotAction = interaction.options.getSubcommand();
            if (pilotAction === "demarrer") {
              const started = await cryptoPaperAutopilot.start(interaction.user.id);
              if (started.status === "created" || started.status === "exists") {
                await interaction.editReply({ embeds: [buildCryptoPaperAutopilotEmbed(started.account, responseLang)] });
              } else if (started.status === "forbidden") {
                await interaction.editReply(fr
                  ? "🔒 Ce test de trading privé est réservé au propriétaire du bot."
                  : "🔒 This private trading test is reserved for the bot owner.");
              } else if (started.status === "unavailable") {
                await interaction.editReply(fr
                  ? "⚠️ Le paper trading est indisponible : le stockage chiffré n’est pas prêt."
                  : "⚠️ Paper trading is unavailable: encrypted storage is not ready.");
              } else if (started.status === "market_unavailable") {
                await interaction.editReply(fr
                  ? "⚠️ Aucune paire EUR éligible n’a fourni assez de bougies horaires synchronisées. Aucun test n’a été démarré."
                  : "⚠️ No eligible EUR pair supplied enough synchronized hourly candles. No test was started.");
              } else {
                await interaction.editReply(fr
                  ? "⚠️ Impossible d’enregistrer ce paper trading. Aucun ordre réel n’a été passé."
                  : "⚠️ This paper-trading test could not be saved. No real order was placed.");
              }
            } else if (pilotAction === "solde") {
              const current = await cryptoPaperAutopilot.refresh(interaction.user.id);
              if (current.status === "ok") {
                await interaction.editReply({ embeds: [buildCryptoPaperAutopilotEmbed(current.account, responseLang)] });
              } else if (current.status === "empty") {
                await interaction.editReply(fr
                  ? "Aucun paper trading automatique. Lance `/crypto pilote demarrer` pour commencer."
                  : "No automatic paper test. Use `/crypto pilote demarrer` to start one.");
              } else if (current.status === "forbidden") {
                await interaction.editReply(fr
                  ? "🔒 Ce portefeuille fictif privé est réservé au propriétaire du bot."
                  : "🔒 This private paper portfolio is reserved for the bot owner.");
              } else {
                await interaction.editReply(fr
                  ? "⚠️ Impossible de lire ton paper trading chiffré."
                  : "⚠️ Your encrypted paper-trading account could not be read.");
              }
            } else if (pilotAction === "arreter") {
              const stopped = await cryptoPaperAutopilot.stop(interaction.user.id);
              if (stopped.status === "stopped" || stopped.status === "already_stopped") {
                await interaction.editReply({ embeds: [buildCryptoPaperAutopilotEmbed(stopped.account, responseLang)] });
              } else if (stopped.status === "empty") {
                await interaction.editReply(fr ? "Aucun paper trading à arrêter." : "There is no paper test to stop.");
              } else if (stopped.status === "forbidden") {
                await interaction.editReply(fr
                  ? "🔒 L’arrêt de ce portefeuille fictif est réservé au propriétaire du bot."
                  : "🔒 Stopping this paper portfolio is reserved for the bot owner.");
              } else {
                await interaction.editReply(fr
                  ? "⚠️ Impossible de confirmer l’arrêt. Le statut n’a pas été modifié."
                  : "⚠️ The stop could not be confirmed. The status was not changed.");
              }
            }
          } else if (action === "demarrer") {
            const requestedAsset: unknown = interaction.options.getString("actif", true);
            if (!isCryptoAsset(requestedAsset)) {
              await interaction.editReply(fr ? "❌ Choisis Bitcoin, Ethereum ou Solana." : "❌ Choose Bitcoin, Ethereum or Solana.");
              break;
            }
            const started = await cryptoPaperSimulator.start(interaction.user.id, requestedAsset);
            if (started.status === "created") {
              await interaction.editReply({ embeds: [buildCryptoPaperEmbed(started.account, started.quote, responseLang)] });
            } else if (started.status === "exists") {
              await interaction.editReply(fr
                ? "Tu as déjà une simulation. Consulte-la avec `/crypto solde` ou efface-la avec `/crypto reinitialiser`."
                : "You already have a simulation. View it with `/crypto solde` or erase it with `/crypto reinitialiser`.");
            } else if (started.status === "unavailable") {
              await interaction.editReply(fr
                ? "⚠️ Simulation indisponible : le stockage chiffré n’est pas prêt. Aucun compte n’a été créé."
                : "⚠️ Simulation unavailable: encrypted storage is not ready. No account was created.");
            } else if (started.status === "price_unavailable") {
              await interaction.editReply(fr
                ? "⚠️ Le cours Kraken n’a pas pu être vérifié. Aucun portefeuille fictif n’a été créé; réessaie plus tard."
                : "⚠️ The Kraken price could not be verified. No paper portfolio was created; try again later.");
            } else {
              await interaction.editReply(fr
                ? "⚠️ Impossible d’enregistrer la simulation. Aucune transaction réelle n’a eu lieu."
                : "⚠️ The simulation could not be saved. No real transaction took place.");
            }
          } else if (action === "strategie") {
            const requestedAsset: unknown = interaction.options.getString("actif", true);
            const feePercent = interaction.options.getNumber("frais_pct") ?? CRYPTO_STRATEGY.defaultFeePercentPerSide;
            const slippagePercent = interaction.options.getNumber("glissement_pct") ?? CRYPTO_STRATEGY.defaultSlippagePercentPerSide;
            if (!isCryptoAsset(requestedAsset)) {
              await interaction.editReply(fr ? "❌ Choisis Bitcoin, Ethereum ou Solana." : "❌ Choose Bitcoin, Ethereum or Solana.");
              break;
            }
            try {
              const candles = await getBinanceHourlyCandles(requestedAsset);
              const result = runSmaCrossoverBacktest(requestedAsset, candles, {
                initialEur: 10,
                feeRate: feePercent / 100,
                slippageRate: slippagePercent / 100,
              });
              await interaction.editReply({ embeds: [buildCrossoverBacktestEmbed(result, responseLang)] });
            } catch {
              await interaction.editReply(fr
                ? "⚠️ Le test historique n’a pas pu être calculé : données Binance manquantes ou insuffisantes. Aucun ordre réel n’a été envoyé."
                : "⚠️ The historical test could not be calculated: Binance data is missing or insufficient. No real order was sent.");
            }
          } else if (action === "solde") {
            const stored = await cryptoPaperSimulator.get(interaction.user.id);
            if (stored.status === "empty") {
              await interaction.editReply(fr
                ? "Tu n’as pas encore de portefeuille fictif. Lance `/crypto demarrer` pour investir virtuellement 10 €."
                : "You do not have a paper portfolio yet. Use `/crypto demarrer` to start a virtual €10 investment.");
            } else if (stored.status === "unavailable") {
              await interaction.editReply(fr
                ? "⚠️ Simulation indisponible : le stockage chiffré n’est pas prêt."
                : "⚠️ Simulation unavailable: encrypted storage is not ready.");
            } else if (stored.status === "error") {
              await interaction.editReply(fr
                ? "⚠️ Impossible de lire ta simulation. Aucune donnée n’a été modifiée."
                : "⚠️ The simulation could not be read. No data was changed.");
            } else {
              try {
                const quote = await getKrakenQuote(stored.account.asset);
                await interaction.editReply({ embeds: [buildCryptoPaperEmbed(stored.account, quote, responseLang)] });
              } catch {
                await interaction.editReply(fr
                  ? "⚠️ Le cours Kraken est momentanément indisponible. Ta simulation n’a pas été modifiée."
                  : "⚠️ The Kraken price is temporarily unavailable. Your simulation was not changed.");
              }
            }
          } else if (action === "reinitialiser") {
            const result = await cryptoPaperSimulator.reset(interaction.user.id);
            await interaction.editReply(result === "deleted"
              ? fr ? "Simulation effacée. Aucun argent réel n’a été touché." : "Simulation deleted. No real money was affected."
              : result === "empty"
                ? fr ? "Aucune simulation à effacer." : "There is no simulation to delete."
                : result === "unavailable"
                  ? fr ? "⚠️ Le stockage chiffré n’est pas prêt; la simulation n’a pas été effacée." : "⚠️ Encrypted storage is not ready; the simulation was not deleted."
                  : fr ? "⚠️ Impossible de confirmer l’effacement. Réessaie plus tard." : "⚠️ Deletion could not be confirmed. Try again later.");
          }
          break;
        }

        case "welcome": {
          if (!interaction.guildId) { await interaction.editReply("❌ Server only."); break; }
          const memberObj = interaction.member instanceof GuildMember ? interaction.member : null;
          const isAdminUser = memberObj?.permissions.has(PermissionFlagsBits.Administrator) || memberObj?.permissions.has(PermissionFlagsBits.ManageGuild);
          if (!isAdminUser) {
            const loc = interaction.locale;
            await interaction.editReply(loc.startsWith("fr") ? "❌ Réservé aux admins." : loc.startsWith("es") ? "❌ Solo administradores." : "❌ Admin only.");
            break;
          }
          const wSub = interaction.options.getSubcommand();
          const wGuildId = interaction.guildId;
          const wLocale = interaction.locale;
          if (wSub === "set") {
            const ch = interaction.options.getChannel("channel", true);
            const { handleWelcomeSlashSet } = await import("./welcome.js");
            await handleWelcomeSlashSet(wGuildId, ch.id, wLocale, (o) => interaction.editReply(o as Parameters<typeof interaction.editReply>[0]));
          } else if (wSub === "message") {
            const txt = interaction.options.getString("text", true);
            const { handleWelcomeSlashMsg } = await import("./welcome.js");
            await handleWelcomeSlashMsg(wGuildId, txt, wLocale, (o) => interaction.editReply(o as Parameters<typeof interaction.editReply>[0]));
          } else if (wSub === "clear") {
            const { handleWelcomeSlashClear } = await import("./welcome.js");
            await handleWelcomeSlashClear(wGuildId, wLocale, (o) => interaction.editReply(o as Parameters<typeof interaction.editReply>[0]));
          } else if (wSub === "status") {
            const { handleWelcomeSlashStatus } = await import("./welcome.js");
            await handleWelcomeSlashStatus(wGuildId, wLocale, (o) => interaction.editReply(o as Parameters<typeof interaction.editReply>[0]));
          }
          break;
        }

        case "schedule": {
          if (!interaction.guildId) { await interaction.editReply("❌ Server only."); break; }
          const schSub = interaction.options.getSubcommand();
          const schGuildId = interaction.guildId;
          const schLocale = interaction.locale;
          const memberObj2 = interaction.member instanceof GuildMember ? interaction.member : null;
          const isSchAdmin = memberObj2?.permissions.has(PermissionFlagsBits.Administrator) || memberObj2?.permissions.has(PermissionFlagsBits.ManageGuild);
          const { handleScheduleSlash } = await import("./schedule.js");
          await handleScheduleSlash(schSub, schGuildId, interaction, isSchAdmin ?? false, schLocale, (o) => interaction.editReply(o as Parameters<typeof interaction.editReply>[0]));
          break;
        }

        case "youtube": {
          if (!interaction.guildId) { await interaction.editReply("❌ This command only works in a server."); break; }
          const artist  = interaction.options.getString("artist", true);
          const songVal = interaction.options.getString("song", true);
          // songVal is a YouTube URL when the user picked from autocomplete, or free text otherwise
          if (songVal.startsWith("http://") || songVal.startsWith("https://")) {
            await playYoutube(fakeMsg, songVal);
          } else {
            await searchAndQueue(fakeMsg, `${artist} ${songVal}`.trim());
          }
          break;
        }

        case "play": {
          if (!interaction.guildId) { await interaction.editReply("❌ This command only works in a server."); break; }
          const q = interaction.options.getString("query", true);
          if (q.startsWith("http://") || q.startsWith("https://")) {
            await playYoutube(fakeMsg, q);
          } else {
            await searchAndQueue(fakeMsg, q);
          }
          break;
        }

        case "say": {
          const text = interaction.options.getString("text", true);
          if (interaction.channel && "send" in interaction.channel) {
            await (interaction.channel as import("discord.js").TextChannel).send(text);
            await interaction.deleteReply().catch(() => null);
          } else {
            await interaction.editReply(text);
          }
          break;
        }

        case "np": {
          if (!interaction.guildId) { await interaction.editReply("❌ This command only works in a server."); break; }
          const npEmbed = nowPlaying(interaction.guildId);
          if (!npEmbed) { await interaction.editReply("❌ Nothing is playing right now."); break; }
          await interaction.editReply({ embeds: [npEmbed] });
          break;
        }

        case "skip": {
          if (!interaction.guildId) { await interaction.editReply("❌ This command only works in a server."); break; }
          const skipped = skipCurrentTrack(interaction.guildId);
          if (!skipped) { await interaction.editReply("❌ Nothing is playing right now."); break; }
          await interaction.editReply(`⏭️ Skipped **${skipped}**.`);
          break;
        }

        case "stop": {
          if (!interaction.guildId) { await interaction.editReply("❌ This command only works in a server."); break; }
          const stopped = stopForGuild(interaction.guildId);
          if (!stopped) { await interaction.editReply("❌ Nothing is playing right now."); break; }
          await interaction.editReply("⏹️ Stopped and disconnected.");
          break;
        }

        case "join": {
          await joinVoice(fakeMsg);
          break;
        }

        case "leave": {
          if (!interaction.guildId) { await interaction.editReply("❌ This command only works in a server."); break; }
          await leaveVoice(fakeMsg);
          break;
        }

        case "queue": {
          if (!interaction.guildId) { await interaction.editReply("❌ This command only works in a server."); break; }
          const qEmbed = getQueueEmbed(interaction.guildId);
          if (!qEmbed) { await interaction.editReply("📭 The queue is empty."); break; }
          await interaction.editReply({ embeds: [qEmbed] });
          break;
        }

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

        case "profile": {
          await handleProfileCosmeticSlashCommand(interaction, async () => {
            let member: GuildMember | null = null;
            if (interaction.member instanceof GuildMember) {
              member = interaction.member;
            } else if (interaction.guild) {
              member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
            }
            return loadPlayerProfileCardData(
              interaction.user,
              member,
              interaction.guildId,
              interaction.guild?.name ?? null,
            );
          });
          break;
        }
      }
      if (getModuleLastFailureAt(commandModule) === failureBefore) {
        recordModuleSuccess(commandModule, moduleDependencyForCommand(interaction.commandName, []));
      }
    } catch (err) {
      const failedModule = moduleForMessageCommand(interaction.commandName);
      await reportModuleFailure(
        interaction,
        failedModule,
        err,
        moduleDependencyForCommand(interaction.commandName, []),
      );
      logger.error({ err, command: interaction.commandName }, "Slash command error");
      await replyToSlash(interaction, moduleFallbackMessage(
        failedModule, getEffectiveLanguage(interaction.guildId, interaction.user.id), `/${interaction.commandName}`,
      )).catch(() => null);
    }
  });

  // ── Button interaction handler ───────────────────────────────────────────────

  client.on("interactionCreate", async (interaction) => {
    if (!interaction.isModalSubmit() || !interaction.customId.startsWith("ai_chart_input_submit:")) return;
    try {
      const outcome = await submitResearchChartInput(interaction);
      if (outcome.status === "ready" && outcome.result?.status === "ready") {
        await interaction.reply({
          content: outcome.copy,
          files: [new AttachmentBuilder(outcome.result.buffer, {
            name: outcome.result.fileName,
            description: outcome.result.altText,
          })],
          allowedMentions: { parse: [] },
        });
        if (interaction.channelId) {
          const chartMessage = await interaction.fetchReply().catch(() => null);
          if (chartMessage) {
            registerChart([chartMessage.id], outcome.result.dataContext, interaction.channelId, interaction.user.id);
          }
        }
        return;
      }
      await interaction.reply({
        content: outcome.copy,
        ...(interaction.guildId ? { ephemeral: true } : {}),
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      logger.warn({ err: error }, "Custom research chart input failed");
      await interaction.reply({
        content: getEffectiveLanguage(null, interaction.user.id) === "fr"
          ? "Je n’ai pas pu créer le graphique. Vérifie les valeurs et réessaie."
          : "I couldn't create that chart. Check the values and try again.",
        ...(interaction.guildId ? { ephemeral: true } : {}),
        allowedMentions: { parse: [] },
      }).catch(() => null);
    }
  });

  client.on("interactionCreate", async (interaction) => {
    if (!interaction.isButton()) return;

    if (interaction.customId.startsWith("ai_chart_input_open:")) {
      try {
        const result = await openResearchChartInputModal(interaction);
        if (result === "opened") return;
        const language = getEffectiveLanguage(interaction.guildId, interaction.user.id);
        const content = result === "expired"
          ? language === "fr" ? "Ce formulaire a expiré. Renvoie ta demande de graphique."
            : "This form expired. Send your chart request again."
          : result === "forbidden"
            ? language === "fr" ? "Seule la personne qui a demandé ce graphique peut le remplir."
              : "Only the person who requested this chart can fill it in."
            : language === "fr" ? "Ce formulaire n’est plus valide."
              : "This form is no longer valid.";
        await interaction.reply({
          content,
          ...(interaction.guildId ? { ephemeral: true } : {}),
          allowedMentions: { parse: [] },
        }).catch(() => null);
      } catch (error) {
        logger.warn({ err: error }, "Custom research chart form failed to open");
        await interaction.reply({
          content: "Je n’ai pas pu ouvrir le formulaire. / I couldn't open the form.",
          ...(interaction.guildId ? { ephemeral: true } : {}),
          allowedMentions: { parse: [] },
        }).catch(() => null);
      }
      return;
    }

    if (await handleBotReplyDeletionButton(interaction)) return;
    if (await handlePrivateAgendaDeletionButton(interaction)) return;

    if (interaction.customId.startsWith("ai_correction:")) {
      await handleCorrectionChoice(interaction);
      return;
    }

    if (interaction.customId.startsWith("private_agenda_undo:")) {
      const eventId = interaction.customId.slice("private_agenda_undo:".length);
      if (!/^[A-F0-9]{6}$/.test(eventId) || interaction.guildId) {
        await interaction.reply({
          content: "Ce bouton d’annulation fonctionne seulement dans le MP de son propriétaire. / This undo button only works in its owner’s direct message.",
          ephemeral: true,
        }).catch(() => null);
        return;
      }
      try {
        const language = getEffectiveLanguage(null, interaction.user.id);
        const result = await undoRecentPrivateAgendaEvent(interaction.user.id, eventId, language === "fr");
        if (result.kind === "undone") {
          await interaction.update({
            content: result.message,
            components: [],
            allowedMentions: { parse: [] },
          });
        } else {
          await interaction.reply({
            content: result.message,
            ephemeral: true,
            allowedMentions: { parse: [] },
          });
        }
      } catch (error) {
        logger.error({ error }, "Private agenda undo button failed");
        await interaction.reply({
          content: "Je n’ai pas pu annuler cet ajout. / I couldn't undo this addition.",
          ephemeral: true,
        }).catch(() => null);
      }
      return;
    }

    if (interaction.customId.startsWith("private_agenda_snooze:")) {
      const match = /^private_agenda_snooze:([A-F0-9]{6}):(10m|1h|1d)$/.exec(interaction.customId);
      if (!match || interaction.guildId) {
        await interaction.reply({
          content: "Private reminder controls only work in the owner’s direct messages.",
          ephemeral: true,
        }).catch(() => null);
        return;
      }
      const durationMs = match[2] === "10m" ? 10 * 60_000 : match[2] === "1h" ? 60 * 60_000 : 24 * 60 * 60_000;
      try {
        const language = getEffectiveLanguage(null, interaction.user.id);
        const result = await snoozePrivateAgendaReminder(interaction.user.id, match[1]!, durationMs, language === "fr");
        await interaction.update({
          content: result,
          components: [],
          allowedMentions: { parse: [] },
        });
      } catch (error) {
        logger.error({ error }, "Private agenda snooze button failed");
        await interaction.reply({
          content: "Je n’ai pas pu reporter ce rappel. / I couldn't snooze this reminder.",
          ephemeral: true,
        }).catch(() => null);
      }
      return;
    }

    if (interaction.customId.startsWith("private_agenda_cancel:")) {
      const eventId = interaction.customId.slice("private_agenda_cancel:".length);
      if (!/^[A-F0-9]{6}$/.test(eventId) || interaction.guildId) {
        await interaction.reply({
          content: "Ce bouton de rappel fonctionne seulement dans le MP de son propriétaire. / This reminder button only works in its owner’s direct message.",
          ephemeral: true,
        }).catch(() => null);
        return;
      }
      try {
        const language = getEffectiveLanguage(null, interaction.user.id);
        const result = await cancelPrivateAgendaReminder(interaction.user.id, eventId, language === "fr");
        await interaction.update({
          content: result,
          components: [],
          allowedMentions: { parse: [] },
        });
      } catch (error) {
        logger.error({ error }, "Private agenda reminder button failed");
        await interaction.reply({
          content: "Je n’ai pas pu annuler ce rappel. / I couldn't cancel this reminder.",
          ephemeral: true,
        }).catch(() => null);
      }
      return;
    }

    if (interaction.customId.startsWith("quest_reminder_disable:")) {
      try {
        await handleQuestReminderButton(interaction);
      } catch (err) {
        logger.error({ err }, "quest reminder button error");
        await interaction.reply({ content: "❌ Impossible de désactiver les rappels pour le moment.", ephemeral: true }).catch(() => null);
      }
      return;
    }

    if (interaction.customId.startsWith("quest_proposal:")) {
      try {
        await handleQuestProposalButton(interaction);
      } catch (err) {
        logger.error({ err }, "quest proposal button error");
        await interaction.reply({ content: "❌ Impossible de traiter cette proposition pour le moment.", ephemeral: true }).catch(() => null);
      }
      return;
    }

    if (interaction.customId.startsWith("ai_action:")) {
      // Old confirmation buttons must not replay obsolete requests.
      await interaction.reply({
        content: "Ces anciennes confirmations ne sont plus utilisées. Relance simplement ta demande. / These old confirmations are no longer used. Just send your request again.",
        ephemeral: true,
      }).catch(() => null);
      return;
    }

    if (interaction.customId.startsWith("translate:")) {
      try {
        await handleTranslationButton(interaction, openai);
      } catch (err) {
        logger.error({ name: err instanceof Error ? err.name : "unknown" }, "translation button failed");
        await interaction.reply({
          content: translationInteractionError(getEffectiveLanguage(interaction.guildId, interaction.user.id)),
          ephemeral: true,
        }).catch(() => null);
      }
      return;
    }

    if (interaction.customId.startsWith("ai_chart_measure:")) {
      const match = /^ai_chart_measure:([0-9a-f-]{36}):(\d+)$/.exec(interaction.customId);
      const language = getEffectiveLanguage(interaction.guildId, interaction.user.id);
      if (!match) {
        await interaction.reply({ content: researchChartMeasureCopy(language, "expired"), ephemeral: true });
        return;
      }
      try {
        await interaction.deferUpdate();
        const result = await completeResearchChartMeasureSelection(match[1]!, interaction.user.id, Number(match[2]));
        if (result.status === "forbidden") {
          await interaction.followUp({ content: researchChartMeasureCopy(language, "forbidden"), ephemeral: true });
          return;
        }
        if (result.status === "expired" || result.status === "invalid") {
          await interaction.followUp({ content: researchChartMeasureCopy(language, "expired"), ephemeral: true });
          return;
        }
        const previousAnswer = removeResearchChartMeasureQuestion(interaction.message.content);
        const outcomeText = result.status === "ready"
          ? researchChartMeasureCopy(language, "completed")
          : researchChartNotice(language, "render-failed");
        await interaction.message.edit({
          content: [previousAnswer, outcomeText].filter(Boolean).join("\n\n"),
          components: [],
          allowedMentions: { parse: [] },
          ...(result.status === "ready" ? {
            files: [new AttachmentBuilder(result.buffer, { name: result.fileName, description: result.altText })],
          } : {}),
        });
        if (result.status === "ready" && interaction.channelId) {
          registerChart([interaction.message.id], result.dataContext, interaction.channelId, interaction.user.id);
        }
      } catch (error) {
        logger.warn({ err: error }, "Research chart measure selection failed");
        if (interaction.deferred) {
          await interaction.followUp({ content: researchChartNotice(language, "render-failed"), ephemeral: true }).catch(() => null);
        } else {
          await interaction.reply({ content: researchChartNotice(language, "render-failed"), ephemeral: true }).catch(() => null);
        }
      }
      return;
    }

    if (interaction.customId.startsWith("ai_chart_cancel:")) {
      const selectionId = interaction.customId.slice("ai_chart_cancel:".length);
      const language = getEffectiveLanguage(interaction.guildId, interaction.user.id);
      try {
        await interaction.deferUpdate();
        const result = cancelResearchChartMeasureSelection(selectionId, interaction.user.id);
        if (result === "forbidden") {
          await interaction.followUp({ content: researchChartMeasureCopy(language, "forbidden"), ephemeral: true });
          return;
        }
        if (result === "expired") {
          await interaction.followUp({ content: researchChartMeasureCopy(language, "expired"), ephemeral: true });
          return;
        }
        const previousAnswer = removeResearchChartMeasureQuestion(interaction.message.content);
        await interaction.message.edit({
          content: [previousAnswer, researchChartMeasureCopy(language, "cancelled")].filter(Boolean).join("\n\n"),
          components: [],
          allowedMentions: { parse: [] },
        });
      } catch (error) {
        logger.warn({ err: error }, "Research chart measure selection cancellation failed");
        if (interaction.deferred) {
          await interaction.followUp({ content: researchChartMeasureCopy(language, "expired"), ephemeral: true }).catch(() => null);
        }
      }
      return;
    }

    // ── AI research sources ────────────────────────────────────────────────
    if (interaction.customId.startsWith("ai_sources:")) {
      const key = interaction.customId.slice("ai_sources:".length);
      const entry = getSearchSources(key);
      if (!entry) {
        await interaction.reply({
          content: "⏳ Ces sources ne sont plus disponibles. Relance la question pour effectuer une nouvelle recherche.",
          ephemeral: true,
        });
        return;
      }
      if (interaction.user.id !== entry.userId) {
        await interaction.reply({
          content: "🔒 Seule la personne qui a posé la question peut voir ces sources.",
          ephemeral: true,
        });
        return;
      }
      await interaction.reply({
        content: formatSearchSources(entry.results, getEffectiveLanguage(interaction.guildId, interaction.user.id)),
        ephemeral: true,
        flags: ["SuppressEmbeds"],
        allowedMentions: { parse: [] },
      });
      return;
    }

    // ── DJ Console buttons ───────────────────────────────────────────────────
    if (interaction.customId.startsWith("dj:")) {
      try {
        await handleDjButton(interaction);
      } catch (err) {
        logger.error({ err }, "dj button error");
        await interaction.reply({ content: "❌ Something went wrong.", ephemeral: true }).catch(() => null);
      }
      return;
    }

    // ── Soundboard buttons ───────────────────────────────────────────────────
    if (interaction.customId.startsWith("sb:")) {
      try {
        await handleSoundboardButton(interaction);
      } catch (err) {
        logger.error({ err }, "soundboard button error");
        await interaction.reply({ content: "❌ Something went wrong.", ephemeral: true }).catch(() => null);
      }
      return;
    }

    // ── AI consent buttons ───────────────────────────────────────────────────
    if (interaction.customId.startsWith("ai_consent:")) {
      try { await handleConsentButton(interaction); } catch (err) { logger.error({ err }, "ai_consent button error"); }
      return;
    }

    if (interaction.customId.startsWith("ai_gemini_consent:")) {
      try { await handleGeminiRoutingConsentButton(interaction); } catch (err) { logger.error({ err }, "ai_gemini_consent button error"); }
      return;
    }

    if (interaction.customId.startsWith("ai_gemini_direct_consent:")) {
      try { await handleGeminiDirectConsentButton(interaction); } catch (err) { logger.error({ err }, "ai_gemini_direct_consent button error"); }
      return;
    }

    if (interaction.customId.startsWith("ai_memory_consent:")) {
      try { await handleMemoryConsentButton(interaction); } catch (err) { logger.error({ err }, "ai_memory_consent button error"); }
      return;
    }

    // ── Tier list buttons ────────────────────────────────────────────────────
    if (interaction.customId.startsWith("tl:")) {
      try { await handleTierlistButton(interaction); } catch (err) {
        logger.error({ err }, "tierlist button error");
        await interaction.reply({ content: "❌ Something went wrong.", ephemeral: true }).catch(() => null);
      }
      return;
    }

    // ── Blind test buttons ───────────────────────────────────────────────────
    if (interaction.customId.startsWith("bt:")) {
      try { await handleBlindtestButton(interaction); } catch (err) {
        logger.error({ err }, "blindtest button error");
        await interaction.reply({ content: "❌ Something went wrong.", ephemeral: true }).catch(() => null);
      }
      return;
    }

    // ── Million Game buttons ─────────────────────────────────────────────────
    if (interaction.customId.startsWith("mg:")) {
      try { await handleMgButton(interaction); } catch (err) {
        logger.error({ err }, "milliongame button error");
        await interaction.reply({ content: "❌ Something went wrong.", ephemeral: true }).catch(() => null);
      }
      return;
    }

    // ── Shell Game buttons ────────────────────────────────────────────────────
    if (interaction.customId.startsWith("sg:")) {
      try { await handleShellGameButton(interaction); } catch (err) {
        logger.error({ err }, "shellgame button error");
        await interaction.reply({ content: "❌ Something went wrong.", ephemeral: true }).catch(() => null);
      }
      return;
    }

    if (interaction.customId.startsWith("casino:blackjack:")) {
      try { await handleCasinoButton(interaction); } catch (err) {
        logger.error({ err }, "casino button error");
        const errorReply = { content: "La partie n’a pas pu être mise à jour. Réessaie ou consulte `/casino solde`.", ephemeral: true };
        if (interaction.deferred || interaction.replied) {
          await interaction.followUp(errorReply).catch(() => null);
        } else {
          await interaction.reply(errorReply).catch(() => null);
        }
      }
      return;
    }

    // ── Now Playing buttons ─────────────────────────────────────────────────
    if (interaction.customId.startsWith("np:")) {
      const action = interaction.customId.split(":")[1];
      const guildId = interaction.guildId;
      if (!guildId) { await interaction.reply({ content: "❌ Guild not found.", ephemeral: true }); return; }

      try {
        if (action === "pause" || action === "resume") {
          const result = pauseToggle(guildId);
          if (result === "not_playing") {
            await interaction.reply({ content: "❌ Nothing is playing right now.", ephemeral: true });
            return;
          }
          const currentEmbed = interaction.message.embeds[0];
          const updatedEmbed = currentEmbed ? EmbedBuilder.from(currentEmbed) : new EmbedBuilder();
          const isRadioPause = !!(radioStates.get(guildId)?.stationKey);
          await interaction.update({ embeds: [updatedEmbed], components: isRadioPause ? buildRadioNpButtonRows(result === "paused") : buildNpButtonRows(result === "paused") });
          return;
        }

        if (action === "skip") {
          const skipState = radioStates.get(guildId);
          if (skipState?.stationKey) {
            const nextKey = nextRadioStation(guildId);
            if (!nextKey) { await interaction.reply({ content: "❌ No next station found.", ephemeral: true }); return; }
            await interaction.deferUpdate();
            await execSwitchRadioStation(guildId, nextKey, interaction.message as Message);
            return;
          }
          const skipped = skipCurrentTrack(guildId);
          if (!skipped) {
            await interaction.reply({ content: "❌ Nothing is currently playing.", ephemeral: true });
            return;
          }
          await interaction.reply({ content: `⏭️ Skipped **${skipped}**.`, ephemeral: true });
          return;
        }

        if (action === "like") {
          const state = radioStates.get(guildId);
          const isRadio = !!(state?.stationKey);
          const title = isRadio ? (RADIO_STATIONS[state!.stationKey!]?.name ?? state!.stationKey!) : state?.youtubeTitle;
          const url = isRadio ? `radio:${state!.stationKey}` : state?.youtubeUrl;
          if (!title || !url) {
            await interaction.reply({ content: "❌ Nothing is currently playing.", ephemeral: true });
            return;
          }
          if (isLiked(interaction.user.id, url)) {
            await removeLike(interaction.user.id, url);
            await interaction.reply({ content: `💔 Removed **${title}** from your likes.`, ephemeral: true });
          } else {
            await addLike(interaction.user.id, { title, url });
            await interaction.reply({ content: `❤️ Added **${title}** to your likes!\nUse \`!likes\` to see your list.`, ephemeral: true });
          }
          return;
        }

        if (action === "dislike") {
          const state = radioStates.get(guildId);
          const isRadio = !!(state?.stationKey);
          if (isRadio) {
            const stationUrl = `radio:${state!.stationKey}`;
            if (isLiked(interaction.user.id, stationUrl)) await removeLike(interaction.user.id, stationUrl);
            const nextKey = nextRadioStation(guildId);
            if (!nextKey) { await interaction.reply({ content: "👎 Disliked.", ephemeral: true }); return; }
            await interaction.deferUpdate();
            await execSwitchRadioStation(guildId, nextKey, interaction.message as Message);
          } else {
            const title = state?.youtubeTitle;
            const url = state?.youtubeUrl;
            if (!title || !url) { await interaction.reply({ content: "❌ Nothing is currently playing.", ephemeral: true }); return; }
            if (isLiked(interaction.user.id, url)) await removeLike(interaction.user.id, url);
            await interaction.reply({ content: `👎 Disliked **${title}**.`, ephemeral: true });
          }
          return;
        }

        if (action === "stop") {
          const stopped = stopForGuild(guildId);
          if (!stopped) {
            await interaction.reply({ content: "❌ Nothing is playing.", ephemeral: true });
            return;
          }
          await interaction.reply({ content: "⏹️ Stopped and disconnected.", ephemeral: true });
          return;
        }

        if (action === "queue") {
          const embed = getQueueEmbed(guildId);
          if (!embed) {
            await interaction.reply({ content: "📭 La queue est vide.", ephemeral: true });
            return;
          }
          await interaction.reply({ embeds: [embed], ephemeral: true });
          return;
        }
      } catch (err) {
        logger.error({ err }, "np button error");
        await interaction.reply({ content: "❌ Something went wrong.", ephemeral: true }).catch(() => null);
      }
      return;
    }

    // ── Guess The Logo — Play Again buttons ──────────────────────────────────
    if (interaction.customId.startsWith("logo_again_")) {
      const diff = interaction.customId.replace("logo_again_", "") as "easy" | "medium" | "hard";
      if (!["easy", "medium", "hard"].includes(diff)) return;
      if (!interaction.channel) {
        await interaction.reply({ content: "❌ Channel not found.", ephemeral: true });
        return;
      }
      await interaction.reply({ content: `🔄 New **${diff === "easy" ? "🟢 Easy" : diff === "medium" ? "🟡 Medium" : "🔴 Hard"}** game started!`, ephemeral: true });
      startLogoGameFromButton(interaction.channel, interaction.channelId, diff).catch((err) =>
        logger.error({ err }, "logo_again button error")
      );
      return;
    }

    // ── Search result picker buttons ─────────────────────────────────────────
    if (interaction.customId.startsWith("yt:")) {
      const parts = interaction.customId.split(":");
      const subtype = parts[1] ?? "";
      const actor = { userId: interaction.user.id, guildId: interaction.guildId, channelId: interaction.channelId, messageId: interaction.message.id };
      const searchId = subtype === "nav" || subtype === "pick" ? parts[3] ?? "" : parts[2] ?? "";
      if (!canUsePendingSearch(searchId, actor)) {
        await interaction.reply({ content: "Cette recherche a expiré ou appartient à une autre personne.", ephemeral: true });
        return;
      }

      // Navigation: yt:nav:prev:msgId / yt:nav:next:msgId
      if (subtype === "nav") {
        const dir = (parts[2] ?? "next") as "prev" | "next";
        const msgId = parts[3] ?? "";
        await interaction.deferUpdate();
        await navigateSearch(msgId, dir, actor);
        return;
      }

      // Pick: yt:pick:N:msgId (new) or yt:N:msgId (old/compat)
      const localIdx = subtype === "pick" ? parseInt(parts[2] ?? "0", 10) : parseInt(subtype, 10);
      const msgId = subtype === "pick" ? (parts[3] ?? "") : (parts[2] ?? "");

      const pending = consumePendingSearch(msgId, localIdx, actor);
      if (!pending) {
        await interaction.reply({ content: "❌ Search expired. Use `!y` again.", ephemeral: true });
        return;
      }
      await interaction.deferUpdate();
      if (pending.authorize && !await pending.authorize()) {
        await interaction.editReply({ content: "La lecture n’est plus autorisée.", embeds: [], components: [] });
        return;
      }

      // Check voice channel from interaction (most up-to-date, handles bot leaving/rejoining)
      const pickMember = interaction.member instanceof GuildMember
        ? interaction.member
        : interaction.guild
          ? await interaction.guild.members.fetch(interaction.user.id).catch(() => null)
          : null;
      const pickVoiceChannel = (pickMember as GuildMember | null)?.voice?.channel;
      if (!pickVoiceChannel) {
        await interaction.editReply({ content: "Rejoins un salon vocal puis relance la recherche.", embeds: [], components: [] });
        return;
      }

      await interaction.editReply({ content: `Chargement de **${pending.pick.title}**… Lecture pas encore confirmée.`, embeds: [], components: [] });
      try {
        await playYoutube(pending.message, pending.pick.url, { title: pending.pick.title, duration: pending.pick.duration, thumbnail: pending.pick.thumbnail }, pending.authorize);
        // Artist cache learning: if query was 2 words and title is "Artist - Song", save the artist
        const queryWords = pending.originalQuery.trim().split(/\s+/).filter(w => w.length > 1);
        if (queryWords.length === 2) {
          const titleLower = pending.pick.title.toLowerCase();
          const dashIdx = titleLower.indexOf(" - ");
          if (dashIdx !== -1) {
            const artistPart = titleLower.slice(0, dashIdx);
            const word1 = (queryWords[0] ?? "").toLowerCase();
            if (artistPart.includes(word1)) {
              saveArtist(queryWords[0]!).catch(() => null);
            }
          }
        }
      } catch (err) {
        logger.error({ err }, "yt:pick play error");
        await interaction.followUp({ content: "❌ Failed to play. Try `!y` again.", ephemeral: true }).catch(() => null);
      }
      return;
    }

    if (!interaction.customId.startsWith("voice_ready")) return;

    try {
      const member = interaction.member instanceof GuildMember
        ? interaction.member
        : interaction.guild
          ? await interaction.guild.members.fetch(interaction.user.id).catch(() => null)
          : null;

      const voiceChannel = (member as GuildMember | null)?.voice?.channel;
      if (!voiceChannel) {
        await interaction.reply({ content: "❌ Join a voice channel first, then click **✅ I'm ready!**", ephemeral: true });
        return;
      }

      // Extract pending command key from customId: "voice_ready:<key>:<idx>"
      const parts = interaction.customId.split(":");
      const pendingKey = parts[1]; // undefined for legacy "voice_ready" format

      if (pendingKey && !pendingKey.startsWith("noop_")) {
        const fn = consumePendingVoiceCmd(pendingKey, interaction.user.id);
        if (fn) {
          await interaction.reply({ content: `✅ Got it! You're in **${voiceChannel.name}** — running your command now…`, ephemeral: true });
          await fn().catch(err => logger.error({ err }, "voice_ready auto-retry error"));
          return;
        }
      }

      await interaction.reply({ content: `✅ You're in **${voiceChannel.name}** — now retry your command!`, ephemeral: true });
    } catch (err) {
      logger.error({ err }, "voice_ready button error");
      await interaction.reply({ content: "❌ Something went wrong.", ephemeral: true }).catch(() => null);
    }
  });
}
