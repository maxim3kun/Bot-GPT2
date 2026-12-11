import type {
  ChatInputCommandInteraction,
  Message,
} from "discord.js";
import { getEffectiveLanguage } from "./effective-language.js";
import { casinoWallet } from "./casino-store.js";
import { reportModuleFailure } from "./module-technician.js";
import { getPrefix } from "./prefix-store.js";
import { getUserProfileVisibility, isDbReady, patchUserData } from "../lib/db.js";
import { localized, profileShopFailureMessage } from "./player-profile-cosmetics-shared.js";
import type { ProfilePreviewDataLoader } from "./player-profile-cosmetics-style.js";
import { buildProfileCosmeticShopPayload } from "./player-profile-cosmetics-shop.js";
import { attachProfileCosmeticShopCollector } from "./player-profile-cosmetics-shop-collector.js";
import { buildProfileCosmeticInventoryEmbed } from "./player-profile-cosmetics-inventory.js";
import {
  buyItem,
  equipItem,
  purchaseMessage,
  unequipSlot,
} from "./player-profile-cosmetics-purchase.js";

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
