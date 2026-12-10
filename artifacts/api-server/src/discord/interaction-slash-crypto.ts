import { EmbedBuilder } from "discord.js";
import { buildCryptoPaperEmbed, cryptoPaperSimulator, getKrakenQuote, isCryptoAsset } from "./crypto-simulator.js";
import { buildCrossoverBacktestEmbed, CRYPTO_STRATEGY, getBinanceHourlyCandles, runSmaCrossoverBacktest } from "./crypto-strategy.js";
import { buildCryptoPaperAutopilotEmbed, cryptoPaperAutopilot } from "./crypto-paper-autopilot.js";
import { binanceLiveConnection } from "./binance-live-connection.js";
import type { SlashCommandContext } from "./interaction-context.js";

// The /crypto slash command: Binance read-only balance, paper-trading
// autopilot, paper portfolio and strategy backtest.
// Extracted from the slash command switch without behaviour changes;

export async function handleSlashCryptoCommand(ctx: SlashCommandContext): Promise<boolean> {
  const { interaction, responseLang } = ctx;
  switch (interaction.commandName) {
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
    default:
      return false;
  }
  return true;
}
