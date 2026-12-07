import path from "node:path";
import { readFile } from "node:fs/promises";
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  escapeMarkdown,
  StringSelectMenuBuilder,
  type ChatInputCommandInteraction,
  type Message,
} from "discord.js";
import { getEffectiveLanguage } from "./effective-language.js";
import {
  casinoWallet,
  CasinoStorageUnavailableError,
  type ProfileCosmeticCheckoutResult,
} from "./casino-store.js";
import { addBotSectionBrand, BOT_EMBED_COLORS, limitEmbedText } from "./bot-visual-style.js";
import {
  findProfileCosmeticItem,
  getProfileCosmeticItem,
  MAX_CHALLENGE_REWARD_BOOSTS,
  profileCosmeticDescription,
  profileCosmeticName,
  PROFILE_COSMETIC_CATALOG,
  type ProfileCosmeticItem,
  type ProfileCosmeticSlot,
} from "./profile-cosmetics-catalog.js";
import { logger } from "../lib/logger.js";
import { reportModuleFailure } from "./module-technician.js";

import { getPrefix } from "./prefix-store.js";
import { getUserProfileVisibility, isDbReady, patchUserData } from "../lib/db.js";
import { buildPlayerProfilePreviewEmbed, type PlayerProfileCardData } from "./player-profile.js";

export interface ProfileCosmeticSnapshot {
  ownedItemIds: string[];
  equipped: Partial<Record<ProfileCosmeticSlot, string>>;
  challengeRewardBoosts: number;
}

export interface ResolvedProfileStyle {
  banner: ProfileCosmeticItem | null;
  theme: ProfileCosmeticItem | null;
  title: ProfileCosmeticItem | null;
  badge: ProfileCosmeticItem | null;
}

export type ProfilePreviewDataLoader = () => Promise<PlayerProfileCardData>;

export class ProfileCosmeticAssetUnavailableError extends Error {
  constructor(readonly itemId: string, cause: unknown) {
    super("A profile cosmetic banner asset could not be loaded.", { cause });
    this.name = "ProfileCosmeticAssetUnavailableError";
  }
}

export function resolveProfileStyle(snapshot: ProfileCosmeticSnapshot): ResolvedProfileStyle {
  const owned = new Set(snapshot.ownedItemIds);
  const resolve = (slot: ProfileCosmeticSlot): ProfileCosmeticItem | null => {
    const id = snapshot.equipped[slot];
    const item = id ? getProfileCosmeticItem(id) : undefined;
    return item && item.kind === slot && owned.has(item.id) ? item : null;
  };
  return {
    banner: resolve("banner"),
    theme: resolve("theme"),
    title: resolve("title"),
    badge: resolve("badge"),
  };
}

export function resolveProfilePreviewStyle(
  snapshot: ProfileCosmeticSnapshot,
  selectedItemId: string,
): ResolvedProfileStyle {
  const selected = getProfileCosmeticItem(selectedItemId);
  if (!selected || selected.kind === "challenge-boost") return resolveProfileStyle(snapshot);
  return resolveProfileStyle({
    ...snapshot,
    ownedItemIds: [...new Set([...snapshot.ownedItemIds, selected.id])],
    equipped: { ...snapshot.equipped, [selected.kind]: selected.id },
  });
}

export async function loadProfileBannerAttachment(
  item: ProfileCosmeticItem | null,
  attachmentName = "profile-banner.gif",
): Promise<AttachmentBuilder | null> {
  if (!item?.bannerFile) return null;
  const runtimeDir = (globalThis as typeof globalThis & { __dirname?: string }).__dirname;
  const publicDir = runtimeDir ? path.resolve(runtimeDir, "../public") : path.resolve(process.cwd(), "public");
  const filePath = path.resolve(publicDir, "profile-cosmetics", item.bannerFile);
  try {
    const buffer = await readFile(filePath);
    if (buffer.toString("ascii", 0, 3) !== "GIF") throw new Error("Profile banner is not a GIF.");
    return new AttachmentBuilder(buffer, { name: attachmentName });
  } catch (err) {
    logger.error({ err, filePath, itemId: item.id }, "Could not load an equipped player profile banner");
    throw new ProfileCosmeticAssetUnavailableError(item.id, err);
  }
}

function price(value: number, french: boolean): string {
  if (value === 0) return localized(french, "Gratuit", "Free");
  return `${value.toLocaleString(french ? "fr-FR" : "en-US")} ${french ? "pièces" : "coins"}`;
}

function localized(french: boolean, fr: string, en: string): string {
  return french ? fr : en;
}

function profileShopFailureMessage(
  error: unknown,
  french: boolean,
  stage: "opening" | "interaction" | "checkout",
): string {
  const discordCode = typeof error === "object" && error !== null && "code" in error
    ? (error as { code?: unknown }).code
    : undefined;
  if (stage === "opening" && discordCode === 50013) {
    return localized(
      french,
      "Je n’ai pas pu afficher la boutique dans ce salon. Vérifie que je peux envoyer des messages, intégrer des liens et joindre des fichiers.",
      "I couldn’t show the shop in this channel. Check that I can send messages, embed links, and attach files.",
    );
  }
  if (error instanceof CasinoStorageUnavailableError) {
    return stage === "checkout"
      ? localized(
        french,
        "Le stockage des pièces est indisponible : je n’ai pas pu confirmer l’achat. Vérifie ton inventaire avant de réessayer.",
        "Coin storage is unavailable, so I couldn’t confirm the purchase. Check your inventory before trying again.",
      )
      : localized(
        french,
        "Je ne peux pas lire ton portefeuille pour le moment. Aucune pièce n’a été débitée à l’ouverture de la boutique.",
        "I can’t read your wallet right now. Opening the shop did not charge any coins.",
      );
  }
  if (error instanceof ProfileCosmeticAssetUnavailableError) {
    return localized(
      french,
      "Le GIF d’aperçu est indisponible. Aucun achat n’a été lancé par cette action.",
      "The banner preview is unavailable. This action did not start a purchase.",
    );
  }
  if (stage === "opening") {
    return localized(
      french,
      "La boutique n’a pas pu s’ouvrir. Aucun achat n’a été lancé; l’erreur a été enregistrée pour diagnostic.",
      "The shop could not open. No purchase was started; the error was recorded for diagnostics.",
    );
  }
  return stage === "checkout"
    ? localized(
      french,
      "Le paiement n’a pas pu être confirmé. Vérifie ton inventaire avant de réessayer.",
      "The purchase could not be confirmed. Check your inventory before trying again.",
    )
    : localized(
      french,
      "Cette action de la boutique n’a pas pu aboutir. Vérifie son résultat avant de réessayer.",
      "This shop action could not be completed. Check its result before trying again.",
    );
}

const PROFILE_SHOP_CATEGORIES: readonly {
  kind: ProfileCosmeticItem["kind"];
  emoji: string;
  nameFr: string;
  nameEn: string;
  hintFr: string;
  hintEn: string;
}[] = [
  { kind: "banner", emoji: "🎞️", nameFr: "Bannières", nameEn: "Banners", hintFr: "GIF animés pour ta fiche", hintEn: "Animated GIFs for your profile" },
  { kind: "theme", emoji: "🎨", nameFr: "Thèmes", nameEn: "Themes", hintFr: "Couleur de ta fiche", hintEn: "Your profile accent color" },
  { kind: "title", emoji: "🏷️", nameFr: "Titres", nameEn: "Titles", hintFr: "Titre sous ton nom", hintEn: "A title under your name" },
  { kind: "badge", emoji: "💎", nameFr: "Badges", nameEn: "Badges", hintFr: "Badge décoratif", hintEn: "A decorative badge" },
  { kind: "challenge-boost", emoji: "🎮", nameFr: "Bonus de défi", nameEn: "Challenge boosts", hintFr: "Récompense de défi ×2", hintEn: "Double a challenge reward" },
];

const PROFILE_SHOP_COLORS: Record<ProfileCosmeticItem["kind"], number> = {
  banner: BOT_EMBED_COLORS.profile,
  theme: BOT_EMBED_COLORS.shop,
  title: 0x6366f1,
  badge: 0xec4899,
  "challenge-boost": BOT_EMBED_COLORS.warning,
};

function categoryFor(kind: ProfileCosmeticItem["kind"]) {
  return PROFILE_SHOP_CATEGORIES.find(category => category.kind === kind)!;
}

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

function profileCosmeticOwned(item: ProfileCosmeticItem, snapshot: ProfileCosmeticSnapshot): boolean {
  return item.kind === "challenge-boost"
    ? snapshot.challengeRewardBoosts >= MAX_CHALLENGE_REWARD_BOOSTS
    : snapshot.ownedItemIds.includes(item.id);
}

function menuText(value: string): string {
  return value.length <= 100 ? value : `${value.slice(0, 97)}…`;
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

async function buildProfileCosmeticShopPayload(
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

function attachProfileCosmeticShopCollector(
  shopMessage: Message,
  userId: string,
  french: boolean,
  loadPreviewData?: ProfilePreviewDataLoader,
): void {
  let categoryKind: ProfileCosmeticItem["kind"] = "banner";
  let selectedItemId = "banner-nebula";
  const cartItemIds = new Set<string>();
  let cartRevision = 0;
  const cartOperationId = () => `profile-cart:${shopMessage.id}:${cartRevision}`;
  const collector = shopMessage.createMessageComponentCollector({ time: 10 * 60_000 });

  collector.on("collect", async component => {
    if (component.user.id !== userId) {
      await component.reply({
        content: localized(french, "Ouvre ta propre boutique avec `!profile shop`.", "Open your own shop with `!profile shop`."),
        ephemeral: true,
      }).catch(() => null);
      return;
    }

    try {
      if (component.isStringSelectMenu()) {
        if (component.customId === "profile-shop-category") {
          const nextCategory = PROFILE_SHOP_CATEGORIES.find(category => category.kind === component.values[0]);
          if (!nextCategory) {
            await component.reply({ content: localized(french, "Rayon invalide.", "Invalid category."), ephemeral: true });
            return;
          }
          categoryKind = nextCategory.kind;
          selectedItemId = (
            PROFILE_COSMETIC_CATALOG.find(item => item.kind === categoryKind && item.price === 0)
            ?? PROFILE_COSMETIC_CATALOG.find(item => item.kind === categoryKind)!
          ).id;
        } else if (component.customId === "profile-shop-item") {
          const nextItem = PROFILE_COSMETIC_CATALOG.find(item =>
            item.id === component.values[0] && item.kind === categoryKind,
          );
          if (!nextItem) {
            await component.reply({ content: localized(french, "Objet invalide pour ce rayon.", "That item is not in this category."), ephemeral: true });
            return;
          }
          selectedItemId = nextItem.id;
        } else if (component.customId === "profile-cart-remove") {
          if (cartItemIds.delete(component.values[0]!)) cartRevision++;
          await component.update(buildProfileCosmeticCartPayload(french, [...cartItemIds]));
          return;
        } else {
          return;
        }
        await component.update(await buildProfileCosmeticShopPayload(
          userId,
          french,
          categoryKind,
          selectedItemId,
          [...cartItemIds],
        ));
        return;
      }

      if (!component.isButton()) return;
      if (component.customId === "profile-shop-preview") {
        if (!loadPreviewData) {
          await component.reply({
            content: localized(french, "L’aperçu complet n’est pas disponible pour cette boutique.", "The full preview is unavailable for this shop."),
            ephemeral: true,
          });
          return;
        }
        const [snapshot, profileData] = await Promise.all([
          casinoWallet.profileCosmetics(userId),
          loadPreviewData(),
        ]);
        const style = resolveProfilePreviewStyle(snapshot, selectedItemId);
        const bannerAttachment = await loadProfileBannerAttachment(style.banner);
        await component.reply({
          embeds: [buildPlayerProfilePreviewEmbed(profileData, style)],
          ...(bannerAttachment ? { files: [bannerAttachment] } : {}),
          ephemeral: true,
          allowedMentions: { parse: [] },
        });
        return;
      } else if (component.customId === "profile-shop-add") {
        const selected = getProfileCosmeticItem(selectedItemId);
        const snapshot = await casinoWallet.profileCosmetics(userId);
        if (!selected || profileCosmeticOwned(selected, snapshot)) {
          await component.reply({
            content: localized(french, "Tu possèdes déjà cet article ou le stock de jetons est plein.", "You already own this item or the token inventory is full."),
            ephemeral: true,
          });
          return;
        }
        if (cartItemIds.has(selected.id)) {
          await component.reply({
            content: localized(french, "Cet article est déjà dans ton panier.", "This item is already in your basket."),
            ephemeral: true,
          });
          return;
        }
        cartItemIds.add(selected.id);
        cartRevision++;
        await component.update(await buildProfileCosmeticShopPayload(
          userId,
          french,
          categoryKind,
          selectedItemId,
          [...cartItemIds],
        ));
        return;
      } else if (component.customId === "profile-shop-cart") {
        await component.update(buildProfileCosmeticCartPayload(french, [...cartItemIds]));
        return;
      } else if (component.customId === "profile-cart-continue") {
        await component.update(await buildProfileCosmeticShopPayload(
          userId,
          french,
          categoryKind,
          selectedItemId,
          [...cartItemIds],
        ));
        return;
      } else if (component.customId === "profile-cart-clear") {
        if (cartItemIds.size) cartRevision++;
        cartItemIds.clear();
        await component.update(buildProfileCosmeticCartPayload(french, []));
        return;
      } else if (component.customId === "profile-cart-checkout") {
        const items = [...cartItemIds]
          .map(getProfileCosmeticItem)
          .filter((item): item is ProfileCosmeticItem => Boolean(item));
        if (!items.length) {
          await component.reply({
            content: localized(french, "Ton panier est vide.", "Your basket is empty."),
            ephemeral: true,
          });
          return;
        }
        await component.deferUpdate();
        let result: ProfileCosmeticCheckoutResult;
        try {
          result = await casinoWallet.checkoutProfileCosmetics(
            userId,
            items.map(item => ({ itemId: item.id, price: item.price })),
            cartOperationId(),
          );
        } catch (err) {
          await reportModuleFailure(component, "games", err);
          await component.followUp({
            content: profileShopFailureMessage(err, french, "checkout"),
            ephemeral: true,
          }).catch(() => null);
          return;
        }
        const receipt = profileCosmeticCheckoutMessage(result, items, french);
        if (result.status === "purchased") {
          cartItemIds.clear();
          cartRevision++;
        }
        await component.followUp({ content: receipt, ephemeral: true });
        try {
          await component.editReply(result.status === "purchased"
            ? await buildProfileCosmeticShopPayload(userId, french, categoryKind, selectedItemId, [...cartItemIds])
            : buildProfileCosmeticCartPayload(french, [...cartItemIds]));
        } catch (err) {
          await reportModuleFailure(component, "games", err);
          await component.followUp({
            content: localized(
              french,
              "Achat confirmé, mais l’affichage de la boutique n’a pas pu être actualisé. Consulte `!profile inventory`.",
              "Purchase confirmed, but the shop display could not refresh. Check `!profile inventory`.",
            ),
            ephemeral: true,
          }).catch(() => null);
        }
        return;
      } else if (component.customId === "profile-shop-buy") {
        await component.deferUpdate();
        const result = await buyItem(userId, selectedItemId, `profile-shop-buy:${component.id}`);
        await component.followUp({ content: purchaseMessage(result, french), ephemeral: true });
      } else if (component.customId === "profile-shop-equip") {
        await component.deferUpdate();
        const result = await equipItem(userId, selectedItemId);
        const response = result === "equipped"
          ? localized(french, "✅ Équipé sur ta fiche `!profile`.", "✅ Equipped on your `!profile` card.")
          : result === "not_owned"
            ? localized(french, "Tu dois d’abord acheter cet objet.", "You need to buy this item first.")
            : localized(french, "Cet objet ne peut pas être équipé.", "This item cannot be equipped.");
        await component.followUp({ content: response, ephemeral: true });
      } else if (component.customId === "profile-shop-inventory") {
        const snapshot = await casinoWallet.profileCosmetics(userId);
        await component.reply({
          embeds: [buildProfileCosmeticInventoryEmbed(snapshot, french)],
          ephemeral: true,
        });
        return;
      } else {
        return;
      }
      await component.editReply(await buildProfileCosmeticShopPayload(
        userId,
        french,
        categoryKind,
        selectedItemId,
        [...cartItemIds],
      ));
    } catch (err) {
      logger.error({ err, userId, itemId: selectedItemId }, "Profile shop interaction failed");
      await reportModuleFailure(component, "games", err);
      const failure = { content: profileShopFailureMessage(err, french, "interaction"), ephemeral: true };
      if (component.deferred) await component.followUp(failure).catch(() => null);
      else if (!component.replied) await component.reply(failure).catch(() => null);
    }
  });

  collector.on("end", () => {
    void shopMessage.edit({ components: [] }).catch(() => null);
  });
}

export function buildProfileCosmeticInventoryEmbed(snapshot: ProfileCosmeticSnapshot, french: boolean): EmbedBuilder {
  const owned = snapshot.ownedItemIds
    .map(getProfileCosmeticItem)
    .filter((item): item is ProfileCosmeticItem => Boolean(item));
  const style = resolveProfileStyle(snapshot);
  const equippedIds = new Set(Object.values(snapshot.equipped));
  const itemNames = owned.length
    ? limitEmbedText(owned.map(item => `${equippedIds.has(item.id) ? "✅" : "▫️"} ${item.emoji} **${escapeMarkdown(profileCosmeticName(item, french))}** · \`${item.id}\`${equippedIds.has(item.id) ? (french ? " · équipé" : " · equipped") : ""}`).join("\n"), 1000)
    : localized(french, "Aucun objet pour l’instant. Consulte `!profile shop`.", "No items yet. Browse `!profile shop`.");
  const equipped = [
    style.banner ? `${localized(french, "Bannière", "Banner")}: ${profileCosmeticName(style.banner, french)}` : null,
    style.theme ? `${localized(french, "Thème", "Theme")}: ${profileCosmeticName(style.theme, french)}` : null,
    style.title ? `${localized(french, "Titre", "Title")}: ${profileCosmeticName(style.title, french)}` : null,
    style.badge ? `${localized(french, "Badge", "Badge")}: ${profileCosmeticName(style.badge, french)}` : null,
  ].filter(Boolean).join("\n") || localized(french, "Aucun objet équipé.", "Nothing equipped.");
  return addBotSectionBrand(new EmbedBuilder()
    .setColor(BOT_EMBED_COLORS.profile)
    .setTitle(localized(french, "🎒 Ton inventaire de profil", "🎒 Your profile inventory"))
    .addFields(
      { name: localized(french, "Objets possédés", "Owned items"), value: itemNames },
      { name: localized(french, "Équipement actuel", "Current loadout"), value: equipped },
      {
        name: localized(french, "Jetons défi ×2", "Challenge ×2 tokens"),
        value: `${snapshot.challengeRewardBoosts}`,
        inline: true,
      },
    )
    .setFooter({
      text: localized(french, "Le jeton ×2 se choisit au moment de réclamer un défi.", "Choose whether to use a ×2 token when claiming a challenge."),
    }), localized(french, "INVENTAIRE", "INVENTORY"), french);
}

type PurchaseResult =
  | { status: "purchased"; item: ProfileCosmeticItem; applied: boolean; balance: number; boostsAvailable?: number }
  | { status: "already_owned"; item: ProfileCosmeticItem; balance: number }
  | { status: "insufficient"; item: ProfileCosmeticItem; balance: number }
  | { status: "boost_full"; item: ProfileCosmeticItem; balance: number; boostsAvailable: number }
  | { status: "not_found" };

async function buyItem(userId: string, query: string, operationId: string): Promise<PurchaseResult> {
  const item = findProfileCosmeticItem(query);
  if (!item) return { status: "not_found" };
  const result = await casinoWallet.checkoutProfileCosmetics(
    userId,
    [{ itemId: item.id, price: item.price }],
    operationId,
  );
  if (result.status === "boost_full") {
    return { status: "boost_full", item, balance: result.balance, boostsAvailable: result.boostsAvailable };
  }
  if (result.status === "insufficient") return { status: "insufficient", item, balance: result.balance };
  if (result.status === "already_owned") return { status: "already_owned", item, balance: result.balance };
  return {
    status: "purchased",
    item,
    applied: result.applied,
    balance: result.balance,
    boostsAvailable: item.kind === "challenge-boost" ? result.boostsAvailable : undefined,
  };
}

function profileCosmeticCheckoutMessage(
  result: ProfileCosmeticCheckoutResult,
  items: readonly ProfileCosmeticItem[],
  french: boolean,
): string {
  if (result.status === "insufficient") {
    return localized(
      french,
      `Il faut ${price(result.totalCost, true)} pour ce panier. Aucun article n’a été acheté.`,
      `This basket costs ${price(result.totalCost, false)}. Nothing was purchased.`,
    );
  }
  if (result.status === "already_owned") {
    const names = result.itemIds
      .map(getProfileCosmeticItem)
      .filter((item): item is ProfileCosmeticItem => Boolean(item))
      .map(item => profileCosmeticName(item, french));
    return localized(
      french,
      `Tu possèdes déjà ${names.map(name => `**${name}**`).join(", ")}. Aucun débit : retire-le du panier.`,
      `You already own ${names.map(name => `**${name}**`).join(", ")}. No charge was made; remove it from your basket.`,
    );
  }
  if (result.status === "boost_full") {
    return localized(
      french,
      `Ton inventaire contient déjà ${result.boostsAvailable} jetons défi ×2. Aucun débit n’a été fait.`,
      `Your inventory already has ${result.boostsAvailable} challenge ×2 tokens. Nothing was charged.`,
    );
  }
  const purchasedItems = items.map(item => `${item.emoji} ${profileCosmeticName(item, french)}`).join(", ");
  return localized(
    french,
    `✅ Panier validé : ${purchasedItems} · ${price(result.totalCost, true)}.`,
    `✅ Basket checked out: ${purchasedItems} · ${price(result.totalCost, false)}.`,
  );
}

function purchaseMessage(result: PurchaseResult, french: boolean): string {
  if (result.status === "not_found") {
    return localized(french, "Objet introuvable. Utilise un ID affiché dans `!profile shop`.", "Item not found. Use an ID shown in `!profile shop`.");
  }
  if (result.status === "already_owned") {
    const name = profileCosmeticName(result.item, french);
    return localized(french, `Tu possèdes déjà **${name}**. Aucune pièce n’a été débitée.`, `You already own **${name}**. No coins were charged.`);
  }
  if (result.status === "insufficient") {
    const name = profileCosmeticName(result.item, french);
    return localized(french, `Il faut ${price(result.item.price, true)} pour **${name}**. Ton solde reste privé.`, `**${name}** costs ${price(result.item.price, false)}. Your balance stays private.`);
  }
  if (result.status === "boost_full") {
    return localized(french, `Tu as déjà le maximum de ${result.boostsAvailable} jetons défi ×2.`, `You already have the maximum of ${result.boostsAvailable} challenge ×2 tokens.`);
  }
  const confirmation = result.applied
    ? localized(french, "Achat confirmé", "Purchase confirmed")
    : localized(french, "Achat déjà confirmé", "Purchase already confirmed");
  const note = result.item.kind === "challenge-boost"
    ? localized(french, ` · ${result.boostsAvailable} jeton(s) disponible(s)`, ` · ${result.boostsAvailable} token(s) available`)
    : localized(french, " · équipe-le avec le bouton de la boutique ou `/profile equip`", " · equip it with the shop button or `/profile equip`");
  return `✅ ${confirmation}: ${result.item.emoji} **${profileCosmeticName(result.item, french)}** · ${price(result.item.price, french)}${note}.`;
}

async function equipItem(userId: string, query: string): Promise<string> {
  const item = findProfileCosmeticItem(query);
  if (!item) return "not_found";
  if (item.kind === "challenge-boost") return "not_equipable";
  const equipped = await casinoWallet.equipProfileCosmetic(userId, item.kind, item.id);
  return equipped ? "equipped" : "not_owned";
}

async function unequipSlot(userId: string, query: string): Promise<ProfileCosmeticSlot | "invalid"> {
  const normalized = query.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const slot: ProfileCosmeticSlot | null =
    ["banner", "banniere", "bannières", "bannieres"].includes(normalized) ? "banner"
      : ["theme", "thème", "themes", "theme"].includes(normalized) ? "theme"
        : ["title", "titre", "titres"].includes(normalized) ? "title"
          : ["badge", "badges"].includes(normalized) ? "badge"
            : null;
  if (!slot) return "invalid";
  await casinoWallet.equipProfileCosmetic(userId, slot, null);
  return slot;
}

async function replyPrefix(message: Message, content: string): Promise<void> {
  await message.reply({ content, allowedMentions: { parse: [] } });
}

export async function handleProfilePrefixSubcommand(
  message: Message,
  args: string[],
  loadPreviewData?: ProfilePreviewDataLoader,
): Promise<boolean> {
  const action = args[0]?.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (!action || !["shop", "boutique", "inventory", "inventaire", "buy", "acheter", "equip", "equiper", "unequip", "desequiper", "privacy", "confidentialite", "stats", "statistiques"].includes(action)) {
    return false;
  }
  const french = getEffectiveLanguage(message.guildId, message.author.id) === "fr";
  if (["privacy", "confidentialite", "stats", "statistiques"].includes(action)) {
    if (!isDbReady()) {
      await replyPrefix(message, localized(
        french,
        "Je ne peux pas enregistrer ce réglage pour le moment. Réessaie quand le stockage sera disponible.",
        "I can’t save this setting right now. Try again when storage is available.",
      ));
      return true;
    }
    const visibility = await getUserProfileVisibility(message.author.id).catch(() => null);
    if (!visibility) {
      await replyPrefix(message, localized(
        french,
        "Je ne peux pas lire tes réglages de fiche pour le moment. Réessaie plus tard.",
        "I can’t read your profile settings right now. Try again later.",
      ));
      return true;
    }
    const section = args[1]?.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    const value = args[2]?.toLowerCase();
    const sectionKey = ["quests", "quest", "quetes", "quête", "questes"].includes(section ?? "")
      ? "quests"
      : ["games", "game", "jeux", "jeu"].includes(section ?? "")
        ? "games"
        : null;
    const enabled = ["on", "show", "visible", "oui", "yes"].includes(value ?? "")
      ? true
      : ["off", "hide", "hidden", "masque", "masquer", "non", "no"].includes(value ?? "")
        ? false
        : null;
    if (sectionKey && enabled !== null) {
      const saved = await patchUserData(message.author.id, {
        profileVisibility: sectionKey === "quests" ? { quests: enabled } : { games: enabled },
      });
      await replyPrefix(message, saved
        ? localized(
          french,
          `${sectionKey === "quests" ? "Quêtes" : "Jeux"} : ${enabled ? "visibles" : "masquées"} sur ta fiche publique.`,
          `${sectionKey === "quests" ? "Quests" : "Games"}: ${enabled ? "shown" : "hidden"} on your public card.`,
        )
        : localized(
          french,
          "Le réglage n’a pas pu être enregistré. Réessaie plus tard.",
          "The setting could not be saved. Try again later.",
        ));
      return true;
    }
    const usage = localized(
      french,
      `Stats de ta fiche (visibles par défaut) : quêtes ${visibility.quests ? "visibles" : "masquées"}, jeux ${visibility.games ? "visibles" : "masqués"}.\nUsage : \`${getPrefix(message.guildId)}profile privacy quests|games on|off\`.`,
      `Your card stats (shown by default): quests ${visibility.quests ? "shown" : "hidden"}, games ${visibility.games ? "shown" : "hidden"}.\nUsage: \`${getPrefix(message.guildId)}profile privacy quests|games on|off\`.`,
    );
    await replyPrefix(message, usage);
    return true;
  }
  if (action === "shop" || action === "boutique") {
    let shopMessage: Message;
    try {
      const payload = await buildProfileCosmeticShopPayload(
        message.author.id,
        french,
        "banner",
        "banner-nebula",
      );
      shopMessage = await message.reply(payload);
    } catch (err) {
      await reportModuleFailure(message, "games", err);
      await replyPrefix(message, profileShopFailureMessage(err, french, "opening")).catch(() => null);
      return true;
    }
    attachProfileCosmeticShopCollector(shopMessage, message.author.id, french, loadPreviewData);
    return true;
  }
  if (action === "inventory" || action === "inventaire") {
    await message.reply({ embeds: [buildProfileCosmeticInventoryEmbed(await casinoWallet.profileCosmetics(message.author.id), french)] });
    return true;
  }
  if (action === "buy" || action === "acheter") {
    const query = args.slice(1).join(" ").trim();
    if (!query) {
      await replyPrefix(message, localized(french, "Usage : `!profile buy <nom>` — par exemple `!profile buy Nébuleuse`.", "Usage: `!profile buy <name>` — for example `!profile buy Nebula`."));
      return true;
    }
    const result = await buyItem(message.author.id, query, `profile-buy:${message.id}`);
    await replyPrefix(message, purchaseMessage(result, french));
    return true;
  }
  if (action === "equip" || action === "equiper") {
    const query = args.slice(1).join(" ").trim();
    if (!query) {
      await replyPrefix(message, localized(french, "Usage : `!profile equip <nom>` — par exemple `!profile equip Nébuleuse`.", "Usage: `!profile equip <name>` — for example `!profile equip Nebula`."));
      return true;
    }
    const result = await equipItem(message.author.id, query);
    const response = result === "equipped"
      ? localized(french, "Objet équipé sur ta fiche.", "Item equipped on your profile.")
      : result === "not_owned"
        ? localized(french, "Tu dois posséder cet objet avant de l’équiper.", "You must own this item before equipping it.")
        : result === "not_equipable"
          ? localized(french, "Ce jeton s’utilise au moment de réclamer un défi, pas sur la fiche.", "Use this token when claiming a challenge; it cannot be equipped.")
          : localized(french, "Objet introuvable. Consulte `!profile shop`.", "Item not found. See `!profile shop`.");
    await replyPrefix(message, response);
    return true;
  }
  const slot = await unequipSlot(message.author.id, args.slice(1).join(" ").trim());
  await replyPrefix(message, slot === "invalid"
    ? localized(french, "Indique `banner`, `theme`, `title` ou `badge`.", "Choose `banner`, `theme`, `title` or `badge`.")
    : localized(french, "Objet retiré de ta fiche.", "Item removed from your profile."));
  return true;
}

export async function handleProfileCosmeticSlashCommand(
  interaction: ChatInputCommandInteraction,
  loadPreviewData?: ProfilePreviewDataLoader,
): Promise<void> {
  const french = getEffectiveLanguage(interaction.guildId, interaction.user.id) === "fr";
  const action = interaction.options.getSubcommand();
  if (action === "shop") {
    const shopMessage = await interaction.editReply(await buildProfileCosmeticShopPayload(
      interaction.user.id,
      french,
      "banner",
      "banner-nebula",
    ));
    attachProfileCosmeticShopCollector(shopMessage, interaction.user.id, french, loadPreviewData);
    return;
  }
  if (action === "inventory") {
    await interaction.editReply({ embeds: [buildProfileCosmeticInventoryEmbed(await casinoWallet.profileCosmetics(interaction.user.id), french)] });
    return;
  }
  if (action === "buy") {
    const id = interaction.options.getString("item", true);
    await interaction.editReply(purchaseMessage(await buyItem(interaction.user.id, id, `profile-buy:${interaction.id}`), french));
    return;
  }
  if (action === "equip") {
    const id = interaction.options.getString("item", true);
    const result = await equipItem(interaction.user.id, id);
    await interaction.editReply(result === "equipped"
      ? localized(french, "Objet équipé sur ta fiche.", "Item equipped on your profile.")
      : result === "not_owned"
        ? localized(french, "Tu dois posséder cet objet avant de l’équiper.", "You must own this item before equipping it.")
        : localized(french, "Objet introuvable ou non équipable.", "Item not found or not equippable."));
    return;
  }
  if (action === "unequip") {
    const slot = await unequipSlot(interaction.user.id, interaction.options.getString("slot", true));
    await interaction.editReply(slot === "invalid"
      ? localized(french, "Emplacement invalide.", "Invalid profile slot.")
      : localized(french, "Objet retiré de ta fiche.", "Item removed from your profile."));
    return;
  }
  await interaction.editReply(localized(french, "Commande de profil inconnue.", "Unknown profile command."));
}
