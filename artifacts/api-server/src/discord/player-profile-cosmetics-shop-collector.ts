import type { Message } from "discord.js";
import {
  casinoWallet,
  type ProfileCosmeticCheckoutResult,
} from "./casino-store.js";
import {
  getProfileCosmeticItem,
  PROFILE_COSMETIC_CATALOG,
  type ProfileCosmeticItem,
} from "./profile-cosmetics-catalog.js";
import { logger } from "../lib/logger.js";
import { reportModuleFailure } from "./module-technician.js";
import { buildPlayerProfilePreviewEmbed } from "./player-profile.js";
import {
  localized,
  PROFILE_SHOP_CATEGORIES,
  profileCosmeticOwned,
  profileShopFailureMessage,
} from "./player-profile-cosmetics-shared.js";
import {
  loadProfileBannerAttachment,
  resolveProfilePreviewStyle,
  type ProfilePreviewDataLoader,
} from "./player-profile-cosmetics-style.js";
import {
  buildProfileCosmeticCartPayload,
  buildProfileCosmeticShopPayload,
} from "./player-profile-cosmetics-shop.js";
import { buildProfileCosmeticInventoryEmbed } from "./player-profile-cosmetics-inventory.js";
import {
  buyItem,
  equipItem,
  profileCosmeticCheckoutMessage,
  purchaseMessage,
} from "./player-profile-cosmetics-purchase.js";

export function attachProfileCosmeticShopCollector(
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
