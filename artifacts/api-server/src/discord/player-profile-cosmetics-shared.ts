import { CasinoStorageUnavailableError } from "./casino-store.js";
import { BOT_EMBED_COLORS } from "./bot-visual-style.js";
import {
  MAX_CHALLENGE_REWARD_BOOSTS,
  type ProfileCosmeticItem,
} from "./profile-cosmetics-catalog.js";
import {
  ProfileCosmeticAssetUnavailableError,
  type ProfileCosmeticSnapshot,
} from "./player-profile-cosmetics-style.js";

export function price(value: number, french: boolean): string {
  if (value === 0) return localized(french, "Gratuit", "Free");
  return `${value.toLocaleString(french ? "fr-FR" : "en-US")} ${french ? "pièces" : "coins"}`;
}

export function localized(french: boolean, fr: string, en: string): string {
  return french ? fr : en;
}

export function profileShopFailureMessage(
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

export const PROFILE_SHOP_CATEGORIES: readonly {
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

export const PROFILE_SHOP_COLORS: Record<ProfileCosmeticItem["kind"], number> = {
  banner: BOT_EMBED_COLORS.profile,
  theme: BOT_EMBED_COLORS.shop,
  title: 0x6366f1,
  badge: 0xec4899,
  "challenge-boost": BOT_EMBED_COLORS.warning,
};

export function categoryFor(kind: ProfileCosmeticItem["kind"]) {
  return PROFILE_SHOP_CATEGORIES.find(category => category.kind === kind)!;
}

export function profileCosmeticOwned(item: ProfileCosmeticItem, snapshot: ProfileCosmeticSnapshot): boolean {
  return item.kind === "challenge-boost"
    ? snapshot.challengeRewardBoosts >= MAX_CHALLENGE_REWARD_BOOSTS
    : snapshot.ownedItemIds.includes(item.id);
}

export function menuText(value: string): string {
  return value.length <= 100 ? value : `${value.slice(0, 97)}…`;
}
