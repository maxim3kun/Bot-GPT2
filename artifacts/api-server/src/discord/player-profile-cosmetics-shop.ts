import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  escapeMarkdown,
  StringSelectMenuBuilder,
} from "discord.js";
import { casinoWallet } from "./casino-store.js";
import { addBotSectionBrand, BOT_EMBED_COLORS, limitEmbedText } from "./bot-visual-style.js";
import {
  getProfileCosmeticItem,
  MAX_CHALLENGE_REWARD_BOOSTS,
  profileCosmeticDescription,
  profileCosmeticName,
  PROFILE_COSMETIC_CATALOG,
  type ProfileCosmeticItem,
} from "./profile-cosmetics-catalog.js";
import {
  categoryFor,
  localized,
  menuText,
  price,
  PROFILE_SHOP_CATEGORIES,
  PROFILE_SHOP_COLORS,
  profileCosmeticOwned,
} from "./player-profile-cosmetics-shared.js";
import {
  loadProfileBannerAttachment,
  type ProfileCosmeticSnapshot,
} from "./player-profile-cosmetics-style.js";

export function buildProfileCosmeticShopEmbed(
  french: boolean,
  snapshot: ProfileCosmeticSnapshot = { ownedItemIds: [], equipped: {}, challengeRewardBoosts: 0 },
  selectedItemId = "banner-nebula",
): EmbedBuilder {
  const item = getProfileCosmeticItem(selectedItemId) ?? PROFILE_COSMETIC_CATALOG[0]!;
  const category = categoryFor(item.kind);
  const owned = item.kind === "challenge-boost"
    ? snapshot.challengeRewardBoosts >= MAX_CHALLENGE_REWARD_BOOSTS
    : snapshot.ownedItemIds.includes(item.id);
  const equipped = item.kind !== "challenge-boost" && snapshot.equipped[item.kind] === item.id;
  const status = item.kind === "challenge-boost"
    ? snapshot.challengeRewardBoosts >= MAX_CHALLENGE_REWARD_BOOSTS
      ? localized(french, "✅ Stock complet", "✅ Inventory full")
      : snapshot.challengeRewardBoosts > 0
        ? localized(
          french,
          `🎟️ ${snapshot.challengeRewardBoosts}/${MAX_CHALLENGE_REWARD_BOOSTS} jeton(s) en inventaire`,
          `🎟️ ${snapshot.challengeRewardBoosts}/${MAX_CHALLENGE_REWARD_BOOSTS} token(s) in inventory`,
        )
        : localized(french, "✨ À débloquer", "✨ Available")
    : equipped
      ? localized(french, "✅ Équipé", "✅ Equipped")
      : owned
        ? localized(french, "✅ Déjà à toi", "✅ Owned")
        : localized(french, "✨ À débloquer", "✨ Available");

  return new EmbedBuilder()
    .setColor(item.color ?? PROFILE_SHOP_COLORS[item.kind])
    .setAuthor({
      name: localized(french, "MAXIMEGPT  ·  BOUTIQUE DE PROFIL", "MAXIMEGPT  ·  PROFILE STORE"),
    })
    .setTitle(`${item.emoji}  ${profileCosmeticName(item, french)}`)
    .setDescription(`**${category.emoji} ${french ? category.nameFr : category.nameEn}**\n${profileCosmeticDescription(item, french)}`)
    .addFields(
      { name: localized(french, "🪙 Prix", "🪙 Price"), value: `**${price(item.price, french)}**`, inline: true },
      { name: localized(french, "État", "Status"), value: status, inline: true },
    )
    .setImage(item.bannerFile ? `attachment://profile-shop-preview-${item.id}.gif` : null)
    .setFooter({
      text: localized(french, "Ajoute au panier, puis valide tes achats.", "Add items to your basket, then check out."),
    });
}

export function buildProfileCosmeticShopComponents(
  french: boolean,
  snapshot: ProfileCosmeticSnapshot,
  categoryKind: ProfileCosmeticItem["kind"],
  selectedItemId: string,
  cartItemIds: readonly string[] = [],
) {
  const items = PROFILE_COSMETIC_CATALOG.filter(item => item.kind === categoryKind);
  const selected = items.find(item => item.id === selectedItemId) ?? items[0]!;
  const categoryMenu = new StringSelectMenuBuilder()
    .setCustomId("profile-shop-category")
    .setPlaceholder(localized(french, "Choisir un rayon", "Choose a category"))
    .addOptions(PROFILE_SHOP_CATEGORIES.map(category => ({
      label: french ? category.nameFr : category.nameEn,
      value: category.kind,
      description: french ? category.hintFr : category.hintEn,
      emoji: category.emoji,
      default: category.kind === categoryKind,
    })));
  const itemMenu = new StringSelectMenuBuilder()
    .setCustomId("profile-shop-item")
    .setPlaceholder(localized(french, "Choisir un objet", "Choose an item"))
    .addOptions(items.map(item => {
      return {
        label: menuText(`${item.emoji} ${profileCosmeticName(item, french)}`),
        value: item.id,
        description: menuText(`${price(item.price, french)} · ${profileCosmeticDescription(item, french)}`),
        default: item.id === selected.id,
      };
    }));
  const owned = profileCosmeticOwned(selected, snapshot);
  const inCart = cartItemIds.includes(selected.id);
  const equipped = selected.kind !== "challenge-boost" && snapshot.equipped[selected.kind] === selected.id;
  const addButton = new ButtonBuilder()
    .setCustomId("profile-shop-add")
    .setLabel(inCart
      ? localized(french, "Dans le panier", "In basket")
      : owned
        ? selected.kind === "challenge-boost"
          ? localized(french, "Stock complet", "Inventory full")
          : localized(french, "Déjà acquis", "Already owned")
        : localized(french, "Ajouter au panier", "Add to basket"))
    .setStyle(inCart || owned ? ButtonStyle.Secondary : ButtonStyle.Primary)
    .setDisabled(owned || inCart);
  const equipButton = new ButtonBuilder()
    .setCustomId("profile-shop-equip")
    .setLabel(equipped
      ? localized(french, "Déjà équipé", "Equipped")
      : localized(french, "Équiper", "Equip"))
    .setStyle(ButtonStyle.Success)
    .setDisabled(!owned || selected.kind === "challenge-boost" || equipped);
  const inventoryButton = new ButtonBuilder()
    .setCustomId("profile-shop-inventory")
    .setLabel(localized(french, "Mon inventaire", "My inventory"))
    .setStyle(ButtonStyle.Secondary);
  const previewButton = new ButtonBuilder()
    .setCustomId("profile-shop-preview")
    .setLabel(localized(french, "Aperçu de la fiche", "Preview profile card"))
    .setStyle(ButtonStyle.Primary)
    .setDisabled(selected.kind === "challenge-boost");
  const cartCount = cartItemIds.length;
  const cartButton = new ButtonBuilder()
    .setCustomId("profile-shop-cart")
    .setLabel(localized(french, `Panier · ${cartCount}`, `Basket · ${cartCount}`))
    .setStyle(ButtonStyle.Secondary);

  return [
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(categoryMenu),
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(itemMenu),
    new ActionRowBuilder<ButtonBuilder>().addComponents(addButton, cartButton, equipButton, inventoryButton, previewButton),
  ];
}

export function buildProfileCosmeticCartPayload(french: boolean, cartItemIds: readonly string[]) {
  const items = cartItemIds
    .map(getProfileCosmeticItem)
    .filter((item): item is ProfileCosmeticItem => Boolean(item));
  const totalCost = items.reduce((sum, item) => sum + item.price, 0);
  const itemLines = items.length
    ? items.map(item =>
      `${item.emoji} **${escapeMarkdown(profileCosmeticName(item, french))}** · ${price(item.price, french)}`,
    ).join("\n")
    : localized(french, "Ton panier est vide. Retourne dans la boutique pour choisir des articles.", "Your basket is empty. Go back to the store to pick some items.");
  const embed = addBotSectionBrand(new EmbedBuilder()
    .setColor(BOT_EMBED_COLORS.shop)
    .setTitle(localized(french, "🛒 Ton panier", "🛒 Your basket"))
    .setDescription(limitEmbedText(itemLines, 3900))
    .addFields({
      name: localized(french, "Total", "Total"),
      value: `**${price(totalCost, french)}**`,
      inline: true,
    })
    .setFooter({
      text: localized(french, "Aucune pièce n’est débitée avant validation.", "Coins are only charged when you check out."),
    }), localized(french, "PANIER", "BASKET"), french);
  const rows = [];
  if (items.length) {
    const removeMenu = new StringSelectMenuBuilder()
      .setCustomId("profile-cart-remove")
      .setPlaceholder(localized(french, "Retirer un article", "Remove an item"))
      .addOptions(items.map(item => ({
        label: menuText(`${item.emoji} ${profileCosmeticName(item, french)}`),
        value: item.id,
        description: menuText(price(item.price, french)),
      })));
    rows.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(removeMenu));
  }
  rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId("profile-cart-continue")
      .setLabel(localized(french, "Continuer les achats", "Keep shopping"))
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("profile-cart-clear")
      .setLabel(localized(french, "Vider", "Clear"))
      .setStyle(ButtonStyle.Danger)
      .setDisabled(items.length === 0),
    new ButtonBuilder()
      .setCustomId("profile-cart-checkout")
      .setLabel(localized(french, "Valider le panier", "Check out"))
      .setStyle(ButtonStyle.Success)
      .setDisabled(items.length === 0),
  ));
  return { embeds: [embed], components: rows };
}

export async function buildProfileCosmeticShopPayload(
  userId: string,
  french: boolean,
  categoryKind: ProfileCosmeticItem["kind"],
  selectedItemId: string,
  cartItemIds: readonly string[] = [],
) {
  const snapshot = await casinoWallet.profileCosmetics(userId);
  const item = PROFILE_COSMETIC_CATALOG.find(candidate =>
    candidate.id === selectedItemId && candidate.kind === categoryKind,
  ) ?? PROFILE_COSMETIC_CATALOG.find(candidate => candidate.kind === categoryKind)!;
  const attachment = await loadProfileBannerAttachment(
    item,
    `profile-shop-preview-${item.id}.gif`,
  );
  return {
    embeds: [buildProfileCosmeticShopEmbed(french, snapshot, item.id)],
    components: buildProfileCosmeticShopComponents(french, snapshot, categoryKind, item.id, cartItemIds),
    files: attachment ? [attachment] : [],
  };
}
