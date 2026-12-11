import { EmbedBuilder, escapeMarkdown } from "discord.js";
import { addBotSectionBrand, BOT_EMBED_COLORS, limitEmbedText } from "./bot-visual-style.js";
import {
  getProfileCosmeticItem,
  profileCosmeticName,
  type ProfileCosmeticItem,
} from "./profile-cosmetics-catalog.js";
import { localized } from "./player-profile-cosmetics-shared.js";
import {
  resolveProfileStyle,
  type ProfileCosmeticSnapshot,
} from "./player-profile-cosmetics-style.js";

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
