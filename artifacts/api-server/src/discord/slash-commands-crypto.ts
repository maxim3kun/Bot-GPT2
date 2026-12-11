// Commande slash /crypto : simulation paper et soldes Binance en lecture seule.
import { SlashCommandBuilder } from "discord.js";

export const CRYPTO_SLASH_COMMANDS = [
  // ── Crypto paper simulator ────────────────────────────────────────────────
  new SlashCommandBuilder()
    .setName("crypto")
    .setDescription("Track a private €10 crypto paper investment — no real trades")
    .setDescriptionLocalizations({
      fr: "Suivre un placement crypto fictif privé de 10 €, sans transaction réelle",
      "es-ES": "Seguir una inversión ficticia privada de 10 €, sin operaciones reales",
    })
    .addSubcommand(sub =>
      sub.setName("demarrer")
        .setDescription("Start a private simulated €10 purchase")
        .setDescriptionLocalizations({
          fr: "Démarrer un achat fictif privé de 10 €",
          "es-ES": "Iniciar una compra ficticia privada de 10 €",
        })
        .addStringOption(opt =>
          opt.setName("actif")
            .setDescription("Cryptocurrency to simulate")
            .setDescriptionLocalizations({ fr: "Cryptomonnaie à simuler", "es-ES": "Criptomoneda a simular" })
            .setRequired(true)
            .addChoices(
              { name: "Bitcoin (BTC)", value: "btc" },
              { name: "Ethereum (ETH)", value: "eth" },
              { name: "Solana (SOL)", value: "sol" },
            ),
        ),
    )
    .addSubcommand(sub =>
      sub.setName("solde")
        .setDescription("View your current private simulation")
        .setDescriptionLocalizations({
          fr: "Afficher ton portefeuille simulé et son évolution",
          "es-ES": "Ver tu cartera simulada y su evolución",
        }),
    )
    .addSubcommand(sub =>
      sub.setName("reinitialiser")
        .setDescription("Delete your simulated portfolio")
        .setDescriptionLocalizations({
          fr: "Effacer ton portefeuille simulé",
          "es-ES": "Borrar tu cartera simulada",
        }),
    )
    .addSubcommand(sub =>
      sub.setName("strategie")
        .setDescription("Backtest an illustrative paper strategy on public Binance candles")
        .setDescriptionLocalizations({
          fr: "Tester une règle fictive sur les bougies Binance publiques",
          "es-ES": "Probar una regla ficticia con velas públicas de Binance",
        })
        .addStringOption(opt =>
          opt.setName("actif")
            .setDescription("EUR market to test")
            .setDescriptionLocalizations({ fr: "Marché en euros à tester", "es-ES": "Mercado en euros que probar" })
            .setRequired(true)
            .addChoices(
              { name: "Bitcoin (BTC/EUR)", value: "btc" },
              { name: "Ethereum (ETH/EUR)", value: "eth" },
              { name: "Solana (SOL/EUR)", value: "sol" },
            ),
        )
        .addNumberOption(opt =>
          opt.setName("frais_pct")
            .setDescription("Assumed fee per side in percent; default 0.1")
            .setDescriptionLocalizations({
              fr: "Frais supposés par côté en pourcentage; défaut 0,1",
              "es-ES": "Comisión supuesta por lado en porcentaje; predeterminado 0,1",
            })
            .setMinValue(0)
            .setMaxValue(5)
            .setRequired(false),
        )
        .addNumberOption(opt =>
          opt.setName("glissement_pct")
            .setDescription("Assumed price slippage per side in percent; default 0.15")
            .setDescriptionLocalizations({
              fr: "Glissement de prix supposé par côté en pourcentage; défaut 0,15",
              "es-ES": "Deslizamiento de precio supuesto por lado en porcentaje; predeterminado 0,15",
            })
            .setMinValue(0)
            .setMaxValue(5)
            .setRequired(false),
        ),
    )
    .addSubcommandGroup(group =>
      group.setName("pilote")
        .setDescription("Run a private 30-day automatic paper-trading test")
        .setDescriptionLocalizations({
          fr: "Lancer un test privé de paper trading automatique pendant 30 jours",
          "es-ES": "Iniciar una prueba privada de trading simulado automático durante 30 días",
        })
        .addSubcommand(sub =>
          sub.setName("demarrer")
            .setDescription("Start the private €10 automatic paper test")
            .setDescriptionLocalizations({
              fr: "Démarrer le test automatique fictif privé de 10 €",
              "es-ES": "Iniciar la prueba automática privada simulada de 10 €",
            }),
        )
        .addSubcommand(sub =>
          sub.setName("solde")
            .setDescription("View your private paper-trading status")
            .setDescriptionLocalizations({
              fr: "Afficher l’état privé de ton paper trading",
              "es-ES": "Ver el estado privado de tu trading simulado",
            }),
        )
        .addSubcommand(sub =>
          sub.setName("arreter")
            .setDescription("Stop your automatic paper test")
            .setDescriptionLocalizations({
              fr: "Arrêter ton test automatique fictif",
              "es-ES": "Detener tu prueba automática simulada",
            }),
        ),
    )
    .addSubcommandGroup(group =>
      group.setName("reel")
        .setDescription("Privately view your Binance spot balances; read-only")
        .setDescriptionLocalizations({
          fr: "Afficher en privé les soldes Binance, en lecture seule",
          "es-ES": "Ver en privado los saldos de Binance, en modo de solo lectura",
        })
        .addSubcommand(sub =>
          sub.setName("solde")
            .setDescription("Show your Binance spot balances privately")
            .setDescriptionLocalizations({
              fr: "Afficher tes soldes Binance spot en privé",
              "es-ES": "Mostrar tus saldos Spot de Binance en privado",
            }),
        ),
    )
    .toJSON(),
] as const;
