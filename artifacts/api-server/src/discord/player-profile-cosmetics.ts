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
import { casinoWallet } from "./casino-store.js";
import {
  findProfileCosmeticItem,
  getProfileCosmeticItem,
  MAX_CHALLENGE_REWARD_BOOSTS,
  profileCosmeticDescription,
  profileCosmeticName,
  profileCosmeticTitle,
  PROFILE_COSMETIC_CATALOG,
  type ProfileCosmeticItem,
  type ProfileCosmeticSlot,
} from "./profile-cosmetics-catalog.js";
import { logger } from "../lib/logger.js";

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
    throw err;
  }
}

function price(value: number, french: boolean): string {
  return `${value.toLocaleString(french ? "fr-FR" : "en-US")} ${french ? "pièces" : "coins"}`;
}

function localized(french: boolean, fr: string, en: string): string {
  return french ? fr : en;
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
  banner: 0x8b5cf6,
  theme: 0x14b8a6,
  title: 0x6366f1,
  badge: 0xec4899,
  "challenge-boost": 0xf59e0b,
};

function categoryFor(kind: ProfileCosmeticItem["kind"]) {
  return PROFILE_SHOP_CATEGORIES.find(category => category.kind === kind)!;
}

function productBenefit(item: ProfileCosmeticItem, french: boolean): { gain: string; appears: string } {
  const name = escapeMarkdown(profileCosmeticTitle(item, french));
  switch (item.kind) {
    case "banner":
      return french
        ? { gain: "Une vraie bannière GIF animée.", appears: "En haut de ta fiche `!profile`, après l’avoir équipée." }
        : { gain: "A real animated GIF banner.", appears: "At the top of your `!profile` card once equipped." };
    case "theme":
      return french
        ? { gain: "Une couleur d’accent exclusive.", appears: "Change la couleur de ta fiche `!profile`." }
        : { gain: "An exclusive accent color.", appears: "Changes the color of your `!profile` card." };
    case "title":
      return french
        ? { gain: `Le titre **${name}**.`, appears: "Sous ton nom sur ta fiche `!profile`." }
        : { gain: `The **${name}** title.`, appears: "Beneath your name on your `!profile` card." };
    case "badge":
      return french
        ? { gain: `Le badge ${item.emoji} **${name}**.`, appears: "À côté de ton nom sur ta fiche `!profile`." }
        : { gain: `The ${item.emoji} **${name}** badge.`, appears: "Beside your name on your `!profile` card." };
    case "challenge-boost":
      return french
        ? { gain: "Un jeton qui double les pièces d’un défi quotidien ou hebdomadaire terminé.", appears: "À choisir en réclamant un défi avec `/casino reclamer bonus:true`. Ne change jamais les chances des jeux." }
        : { gain: "One token that doubles the coins from a completed daily or weekly challenge.", appears: "Choose it when claiming with `/casino reclamer bonus:true`. It never changes game odds." };
  }
}

export function buildProfileCosmeticShopEmbed(
  french: boolean,
  snapshot: ProfileCosmeticSnapshot = { ownedItemIds: [], equipped: {}, challengeRewardBoosts: 0 },
  selectedItemId = "banner-nebula",
): EmbedBuilder {
  const item = getProfileCosmeticItem(selectedItemId) ?? PROFILE_COSMETIC_CATALOG[0]!;
  const category = categoryFor(item.kind);
  const benefit = productBenefit(item, french);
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
    .setDescription(
      `**${category.emoji} ${french ? category.nameFr : category.nameEn}**\n` +
      `${profileCosmeticDescription(item, french)}\n\n` +
      `**${localized(french, "Ce que tu obtiens", "What you get")}**\n${benefit.gain}`,
    )
    .addFields(
      { name: localized(french, "📍 Où ça s’affiche", "📍 Where it appears"), value: benefit.appears, inline: false },
      { name: localized(french, "🪙 Prix", "🪙 Price"), value: `**${price(item.price, french)}**`, inline: true },
      { name: localized(french, "État", "Status"), value: status, inline: true },
    )
    .setImage(item.bannerFile ? `attachment://profile-shop-preview-${item.id}.gif` : null)
    .setFooter({
      text: localized(
        french,
        "Choisis une catégorie puis un objet. Les pièces restent virtuelles; les rôles sont dans /casino boutique.",
        "Choose a category and item. Coins are virtual; server roles are in /casino boutique.",
      ),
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
      const benefit = productBenefit(item, french);
      return {
        label: menuText(`${item.emoji} ${profileCosmeticName(item, french)}`),
        value: item.id,
        description: menuText(`${price(item.price, french)} · ${benefit.gain.replace(/\*\*/g, "")}`),
        default: item.id === selected.id,
      };
    }));
  const owned = profileCosmeticOwned(selected, snapshot);
  const equipped = selected.kind !== "challenge-boost" && snapshot.equipped[selected.kind] === selected.id;
  const buyButton = new ButtonBuilder()
    .setCustomId("profile-shop-buy")
    .setLabel(owned
      ? selected.kind === "challenge-boost"
        ? localized(french, "Stock complet", "Inventory full")
        : localized(french, "Déjà acquis", "Already owned")
      : localized(french, `Acheter · ${price(selected.price, true)}`, `Buy · ${price(selected.price, false)}`))
    .setStyle(owned ? ButtonStyle.Secondary : ButtonStyle.Primary)
    .setDisabled(owned);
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

  return [
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(categoryMenu),
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(itemMenu),
    new ActionRowBuilder<ButtonBuilder>().addComponents(buyButton, equipButton, inventoryButton),
  ];
}

async function buildProfileCosmeticShopPayload(
  userId: string,
  french: boolean,
  categoryKind: ProfileCosmeticItem["kind"],
  selectedItemId: string,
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
    components: buildProfileCosmeticShopComponents(french, snapshot, categoryKind, item.id),
    files: attachment ? [attachment] : [],
  };
}

function attachProfileCosmeticShopCollector(
  shopMessage: Message,
  userId: string,
  french: boolean,
): void {
  let categoryKind: ProfileCosmeticItem["kind"] = "banner";
  let selectedItemId = "banner-nebula";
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
          selectedItemId = PROFILE_COSMETIC_CATALOG.find(item => item.kind === categoryKind)!.id;
        } else if (component.customId === "profile-shop-item") {
          const nextItem = PROFILE_COSMETIC_CATALOG.find(item =>
            item.id === component.values[0] && item.kind === categoryKind,
          );
          if (!nextItem) {
            await component.reply({ content: localized(french, "Objet invalide pour ce rayon.", "That item is not in this category."), ephemeral: true });
            return;
          }
          selectedItemId = nextItem.id;
        } else {
          return;
        }
        await component.update(await buildProfileCosmeticShopPayload(userId, french, categoryKind, selectedItemId));
        return;
      }

      if (!component.isButton()) return;
      if (component.customId === "profile-shop-buy") {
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
      await component.editReply(await buildProfileCosmeticShopPayload(userId, french, categoryKind, selectedItemId));
    } catch (err) {
      logger.error({ err, userId, itemId: selectedItemId }, "Profile shop interaction failed");
      const failure = {
        content: localized(french, "Impossible de traiter cette action maintenant. Réessaie plus tard.", "Could not process this action. Try again later."),
        ephemeral: true,
      };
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
    ? owned.map(item => `${equippedIds.has(item.id) ? "✅" : "▫️"} ${item.emoji} **${escapeMarkdown(profileCosmeticName(item, french))}** · \`${item.id}\`${equippedIds.has(item.id) ? (french ? " · équipé" : " · equipped") : ""}`).join("\n")
    : localized(french, "Aucun objet pour l’instant. Consulte `!profile shop`.", "No items yet. Browse `!profile shop`.");
  const equipped = [
    style.banner ? `${localized(french, "Bannière", "Banner")}: ${profileCosmeticName(style.banner, french)}` : null,
    style.theme ? `${localized(french, "Thème", "Theme")}: ${profileCosmeticName(style.theme, french)}` : null,
    style.title ? `${localized(french, "Titre", "Title")}: ${profileCosmeticName(style.title, french)}` : null,
    style.badge ? `${localized(french, "Badge", "Badge")}: ${profileCosmeticName(style.badge, french)}` : null,
  ].filter(Boolean).join("\n") || localized(french, "Aucun objet équipé.", "Nothing equipped.");
  return new EmbedBuilder()
    .setColor(0x5865f2)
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
    });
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
  if (item.kind === "challenge-boost") {
    const result = await casinoWallet.buyChallengeRewardBoost(userId, operationId, item.price);
    if (result.status === "full") {
      return { status: "boost_full", item, balance: result.balance, boostsAvailable: result.boostsAvailable };
    }
    if (result.status === "insufficient") return { status: "insufficient", item, balance: result.balance };
    return {
      status: "purchased",
      item,
      applied: result.applied,
      balance: result.balance,
      boostsAvailable: result.boostsAvailable,
    };
  }
  const result = await casinoWallet.buyProfileCosmetic(userId, item.id, item.price, operationId);
  return { ...result, item };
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

export async function handleProfilePrefixSubcommand(message: Message, args: string[]): Promise<boolean> {
  const action = args[0]?.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (!action || !["shop", "boutique", "inventory", "inventaire", "buy", "acheter", "equip", "equiper", "unequip", "desequiper"].includes(action)) {
    return false;
  }
  const french = getEffectiveLanguage(message.guildId, message.author.id) === "fr";
  if (action === "shop" || action === "boutique") {
    const shopMessage = await message.reply(await buildProfileCosmeticShopPayload(
      message.author.id,
      french,
      "banner",
      "banner-nebula",
    ));
    attachProfileCosmeticShopCollector(shopMessage, message.author.id, french);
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

export async function handleProfileCosmeticSlashCommand(interaction: ChatInputCommandInteraction): Promise<void> {
  const french = getEffectiveLanguage(interaction.guildId, interaction.user.id) === "fr";
  const action = interaction.options.getSubcommand();
  if (action === "shop") {
    const shopMessage = await interaction.editReply(await buildProfileCosmeticShopPayload(
      interaction.user.id,
      french,
      "banner",
      "banner-nebula",
    ));
    attachProfileCosmeticShopCollector(shopMessage, interaction.user.id, french);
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
