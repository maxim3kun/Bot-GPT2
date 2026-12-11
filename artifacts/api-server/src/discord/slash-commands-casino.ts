// Commandes slash casino et shell game : pièces, défis, boutique de rôles, surnom.
import { SlashCommandBuilder } from "discord.js";
import { MAX_CASINO_SHOP_PRICE } from "./game-economy-logic.js";

export const CASINO_SLASH_COMMANDS = [
  // ── Shell Game ────────────────────────────────────────────────────────────
  new SlashCommandBuilder()
    .setName("casino")
    .setDescription("Play coin games and check your game wallet")
    .setDescriptionLocalizations({
      fr: "Jouer aux jeux avec pièces et consulter ton portefeuille",
      "es-ES": "Jugar a juegos con monedas y consultar tu cartera",
    })
    .addSubcommand(sub =>
      sub.setName("solde")
        .setDescription("Privately check your global game coin balance")
        .setDescriptionLocalizations({ fr: "Consulter en privé ton solde global de pièces" }),
    )
    .addSubcommand(sub =>
      sub.setName("quotidien")
        .setDescription("Claim 200 free game coins every 24 hours")
        .setDescriptionLocalizations({ fr: "Réclamer 200 pièces gratuites toutes les 24 heures" }),
    )
    .addSubcommand(sub =>
      sub.setName("defis")
        .setDescription("Privately view your daily and weekly game challenges")
        .setDescriptionLocalizations({ fr: "Consulter en privé tes défis de jeu quotidiens et hebdomadaires" }),
    )
    .addSubcommand(sub =>
      sub.setName("reclamer")
        .setDescription("Claim a completed game challenge reward")
        .setDescriptionLocalizations({ fr: "Réclamer la récompense d’un défi de jeu terminé" })
        .addStringOption(opt =>
          opt.setName("periode")
            .setDescription("Choose the challenge period")
            .setDescriptionLocalizations({ fr: "Choisir la période du défi" })
            .setRequired(true)
            .addChoices(
              { name: "Daily", name_localizations: { fr: "Quotidien" }, value: "daily" },
              { name: "Weekly", name_localizations: { fr: "Hebdomadaire" }, value: "weekly" },
            ),
        )
        .addBooleanOption(opt =>
          opt.setName("bonus")
            .setDescription("Use a ×2 token on this reward (optional)")
            .setDescriptionLocalizations({ fr: "Utiliser un jeton ×2 pour cette récompense (facultatif)" }),
        ),
    )
    .addSubcommand(sub =>
      sub.setName("tip")
        .setDescription("Give the bot a virtual game coin tip")
        .setDescriptionLocalizations({ fr: "Donner un tip virtuel au bot avec tes pièces de jeu" })
        .addIntegerOption(opt =>
          opt.setName("montant")
            .setDescription("Amount from 1 to 5,000 coins")
            .setDescriptionLocalizations({ fr: "Montant entre 1 et 5 000 pièces" })
            .setMinValue(1)
            .setMaxValue(5_000)
            .setRequired(true),
        ),
    )
    .addSubcommand(sub =>
      sub.setName("classement")
        .setDescription("Show game results from this server only")
        .setDescriptionLocalizations({ fr: "Afficher le classement des parties de ce serveur" }),
    )
    .addSubcommand(sub =>
      sub.setName("roulette")
        .setDescription("Bet game coins on a European roulette spin")
        .setDescriptionLocalizations({ fr: "Miser des pièces sur un tour de roulette européenne" })
        .addIntegerOption(opt =>
          opt.setName("mise").setDescription("Wager from 1 to 5,000 coins")
            .setDescriptionLocalizations({ fr: "Mise de 1 à 5 000 pièces" })
            .setMinValue(1).setMaxValue(5000).setRequired(true),
        )
        .addStringOption(opt =>
          opt.setName("pari").setDescription("Choose the outcome to bet on")
            .setDescriptionLocalizations({ fr: "Choisir le résultat sur lequel miser" })
            .setRequired(true).addChoices(
            { name: "Red", name_localizations: { fr: "Rouge" }, value: "red" },
            { name: "Black", name_localizations: { fr: "Noir" }, value: "black" },
            { name: "Odd", name_localizations: { fr: "Impair" }, value: "odd" },
            { name: "Even", name_localizations: { fr: "Pair" }, value: "even" },
            { name: "Exact number", name_localizations: { fr: "Numéro exact" }, value: "number" },
          ),
        )
        .addIntegerOption(opt =>
          opt.setName("numero").setDescription("Required only for an exact-number bet")
            .setDescriptionLocalizations({ fr: "Requis uniquement pour un pari sur un numéro exact" })
            .setMinValue(0).setMaxValue(36).setRequired(false),
        ),
    )
    .addSubcommand(sub =>
      sub.setName("blackjack")
        .setDescription("Play blackjack with hit and stand buttons")
        .setDescriptionLocalizations({ fr: "Jouer au blackjack avec les boutons Tirer et Rester" })
        .addIntegerOption(opt =>
          opt.setName("mise").setDescription("Wager from 1 to 5,000 coins")
            .setDescriptionLocalizations({ fr: "Mise de 1 à 5 000 pièces" })
            .setMinValue(1).setMaxValue(5000).setRequired(true),
        ),
    )
    .addSubcommandGroup(group =>
      group.setName("boutique")
        .setDescription("Browse or configure cosmetic role rewards")
        .setDescriptionLocalizations({ fr: "Acheter ou configurer les rôles cosmétiques" })
        .addSubcommand(sub =>
          sub.setName("liste")
            .setDescription("List the cosmetic roles for sale")
            .setDescriptionLocalizations({ fr: "Afficher les rôles cosmétiques disponibles" }),
        )
        .addSubcommand(sub =>
          sub.setName("acheter")
            .setDescription("Buy a cosmetic role with virtual coins")
            .setDescriptionLocalizations({ fr: "Acheter un rôle cosmétique avec tes pièces" })
            .addRoleOption(opt =>
              opt.setName("role").setDescription("Role to buy").setDescriptionLocalizations({ fr: "Rôle à acheter" }).setRequired(true),
            ),
        )
        .addSubcommand(sub =>
          sub.setName("ajouter")
            .setDescription("Admin: add a permission-free role to the shop")
            .setDescriptionLocalizations({ fr: "Admin : ajouter un rôle sans permission à la boutique" })
            .addRoleOption(opt =>
              opt.setName("role").setDescription("Cosmetic role").setDescriptionLocalizations({ fr: "Rôle cosmétique" }).setRequired(true),
            )
            .addIntegerOption(opt =>
              opt.setName("prix")
                .setDescription(`Price from 1 to ${MAX_CASINO_SHOP_PRICE} coins`)
                .setDescriptionLocalizations({ fr: `Prix de 1 à ${MAX_CASINO_SHOP_PRICE.toLocaleString("fr-FR")} pièces` })
                .setMinValue(1)
                .setMaxValue(MAX_CASINO_SHOP_PRICE)
                .setRequired(true),
            ),
        )
        .addSubcommand(sub =>
          sub.setName("retirer")
            .setDescription("Admin: remove a role from the shop")
            .setDescriptionLocalizations({ fr: "Admin : retirer un rôle de la boutique" })
            .addRoleOption(opt =>
              opt.setName("role").setDescription("Role to remove").setDescriptionLocalizations({ fr: "Rôle à retirer" }),
            )
            .addStringOption(opt =>
              opt.setName("role_id")
                .setDescription("Role ID, useful if the role was deleted")
                .setDescriptionLocalizations({ fr: "ID du rôle, utile si le rôle a été supprimé" })
                .setMinLength(17)
                .setMaxLength(20),
            ),
        ),
    )
    .addSubcommandGroup(group =>
      group.setName("surnom")
        .setDescription("Enable or buy a server-specific bot nickname")
        .setDescriptionLocalizations({ fr: "Activer ou acheter un surnom du bot propre au serveur" })
        .addSubcommand(sub =>
          sub.setName("activer")
            .setDescription("Admin: enable paid nickname changes on this server")
            .setDescriptionLocalizations({ fr: "Admin : activer les changements de surnom payants ici" }),
        )
        .addSubcommand(sub =>
          sub.setName("desactiver")
            .setDescription("Admin: disable paid nickname changes on this server")
            .setDescriptionLocalizations({ fr: "Admin : désactiver les changements de surnom payants ici" }),
        )
        .addSubcommand(sub =>
          sub.setName("acheter")
            .setDescription("Preview and buy a nickname for this server")
            .setDescriptionLocalizations({ fr: "Voir le prix puis acheter un surnom pour ce serveur" })
            .addStringOption(opt =>
              opt.setName("surnom")
                .setDescription("Proposed nickname, up to 32 characters")
                .setDescriptionLocalizations({ fr: "Surnom proposé, 32 caractères maximum" })
                .setMinLength(1)
                .setMaxLength(32)
                .setRequired(true),
            ),
        ),
    )
    .toJSON(),

  new SlashCommandBuilder()
    .setName("shellgame")
    .setDescription("Play the Shell Game — follow the ball and find the right cup!")
    .setDescriptionLocalizations({ fr: "Jouer au bonneteau : suis la balle et trouve le bon gobelet !" })
    .addStringOption(opt =>
      opt.setName("difficulty")
        .setDescription("Game difficulty")
        .setDescriptionLocalizations({ fr: "Difficulté de la partie" })
        .addChoices(
          { name: "🟢 Easy (3 cups)", name_localizations: { fr: "🟢 Facile (3 gobelets)" }, value: "easy" },
          { name: "🟡 Medium (4 cups)", name_localizations: { fr: "🟡 Moyen (4 gobelets)" }, value: "medium" },
          { name: "🔴 Hard (5 cups)", name_localizations: { fr: "🔴 Difficile (5 gobelets)" }, value: "hard" },
        ),
    )
    .addStringOption(opt =>
      opt.setName("action")
        .setDescription("Action to perform")
        .setDescriptionLocalizations({ fr: "Action à effectuer" })
        .addChoices(
          { name: "Play", name_localizations: { fr: "Jouer" }, value: "play" },
          { name: "Stats", name_localizations: { fr: "Statistiques" }, value: "stats" },
        ),
    )
    .addIntegerOption(opt =>
      opt.setName("mise")
        .setDescription("Optional wager from 0 to 5,000 game coins")
        .setDescriptionLocalizations({ fr: "Mise facultative de 0 à 5 000 pièces" })
        .setMinValue(0)
        .setMaxValue(5000)
        .setRequired(false),
    )
    .toJSON(),
] as const;
