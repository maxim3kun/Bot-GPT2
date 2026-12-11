import {
  casinoWallet,
  type ProfileCosmeticCheckoutResult,
} from "./casino-store.js";
import {
  findProfileCosmeticItem,
  getProfileCosmeticItem,
  profileCosmeticName,
  type ProfileCosmeticItem,
  type ProfileCosmeticSlot,
} from "./profile-cosmetics-catalog.js";
import { localized, price } from "./player-profile-cosmetics-shared.js";

export type PurchaseResult =
  | { status: "purchased"; item: ProfileCosmeticItem; applied: boolean; balance: number; boostsAvailable?: number }
  | { status: "already_owned"; item: ProfileCosmeticItem; balance: number }
  | { status: "insufficient"; item: ProfileCosmeticItem; balance: number }
  | { status: "boost_full"; item: ProfileCosmeticItem; balance: number; boostsAvailable: number }
  | { status: "not_found" };

export async function buyItem(userId: string, query: string, operationId: string): Promise<PurchaseResult> {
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

export function profileCosmeticCheckoutMessage(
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

export function purchaseMessage(result: PurchaseResult, french: boolean): string {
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

export async function equipItem(userId: string, query: string): Promise<string> {
  const item = findProfileCosmeticItem(query);
  if (!item) return "not_found";
  if (item.kind === "challenge-boost") return "not_equipable";
  const equipped = await casinoWallet.equipProfileCosmetic(userId, item.kind, item.id);
  return equipped ? "equipped" : "not_owned";
}

export async function unequipSlot(userId: string, query: string): Promise<ProfileCosmeticSlot | "invalid"> {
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
