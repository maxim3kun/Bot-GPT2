// Commande slash /profile : boutique et cosmétiques de profil.
import { SlashCommandBuilder } from "discord.js";
import { PROFILE_COSMETIC_CATALOG } from "./profile-cosmetics-catalog.js";

function profileCosmeticChoices(includeBoosts: boolean) {
  return PROFILE_COSMETIC_CATALOG
    .filter(item => includeBoosts || item.kind !== "challenge-boost")
    .map(item => {
      const priceEn = item.price === 0 ? "Free" : `${item.price.toLocaleString("en-US")} coins`;
      const priceFr = item.price === 0 ? "Gratuit" : `${item.price.toLocaleString("fr-FR")} pièces`;
      return {
        name: `${item.emoji} ${item.nameEn} · ${priceEn}`,
        name_localizations: {
          fr: `${item.emoji} ${item.name} · ${priceFr}`,
        },
        value: item.id,
      };
    });
}

export const PROFILE_SLASH_COMMANDS = [
  // ── Profile cosmetics ──────────────────────────────────────────────────────
  new SlashCommandBuilder()
    .setName("profile")
    .setDescription("Customize your player profile with game coins")
    .setDescriptionLocalizations({
      fr: "Personnaliser ta fiche de joueur avec tes pièces",
      "es-ES": "Personaliza tu perfil con monedas de juego",
    })
    .addSubcommand(sub =>
      sub.setName("shop")
        .setDescription("Browse animated banners, themes, badges and titles")
        .setDescriptionLocalizations({ fr: "Parcourir les bannières animées, thèmes, badges et titres" }),
    )
    .addSubcommand(sub =>
      sub.setName("inventory")
        .setDescription("Privately view your profile items and challenge boosts")
        .setDescriptionLocalizations({ fr: "Voir en privé tes objets de profil et jetons de défi" }),
    )
    .addSubcommand(sub =>
      sub.setName("buy")
        .setDescription("Buy a profile item with global game coins")
        .setDescriptionLocalizations({ fr: "Acheter un objet de profil avec tes pièces globales" })
        .addStringOption(opt =>
          opt.setName("item")
            .setDescription("Choose an item from the profile shop")
            .setDescriptionLocalizations({ fr: "Choisir un objet de la boutique de profil" })
            .setRequired(true)
            .addChoices(...profileCosmeticChoices(true)),
        ),
    )
    .addSubcommand(sub =>
      sub.setName("equip")
        .setDescription("Equip an owned banner, theme, title or badge")
        .setDescriptionLocalizations({ fr: "Équiper une bannière, un thème, un titre ou un badge possédé" })
        .addStringOption(opt =>
          opt.setName("item")
            .setDescription("Choose an owned cosmetic")
            .setDescriptionLocalizations({ fr: "Choisir un objet cosmétique possédé" })
            .setRequired(true)
            .addChoices(...profileCosmeticChoices(false)),
        ),
    )
    .addSubcommand(sub =>
      sub.setName("unequip")
        .setDescription("Remove one cosmetic from your profile")
        .setDescriptionLocalizations({ fr: "Retirer un objet cosmétique de ta fiche" })
        .addStringOption(opt =>
          opt.setName("slot")
            .setDescription("Choose the profile slot")
            .setDescriptionLocalizations({ fr: "Choisir l’emplacement du profil" })
            .setRequired(true)
            .addChoices(
              { name: "Animated banner", name_localizations: { fr: "Bannière animée" }, value: "banner" },
              { name: "Theme", name_localizations: { fr: "Thème" }, value: "theme" },
              { name: "Title", name_localizations: { fr: "Titre" }, value: "title" },
              { name: "Badge", name_localizations: { fr: "Badge" }, value: "badge" },
            ),
        ),
    )
    .toJSON(),
] as const;
