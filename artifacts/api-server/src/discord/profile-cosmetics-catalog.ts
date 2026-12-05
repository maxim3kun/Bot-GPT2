export type ProfileCosmeticSlot = "banner" | "theme" | "title" | "badge";
export type ProfileCosmeticKind = ProfileCosmeticSlot | "challenge-boost";

export interface ProfileCosmeticItem {
  id: string;
  kind: ProfileCosmeticKind;
  name: string;
  nameEn: string;
  description: string;
  descriptionEn: string;
  price: number;
  emoji: string;
  bannerFile?: string;
  color?: number;
  titleText?: string;
  titleTextEn?: string;
}

export const PROFILE_COSMETIC_CATALOG: readonly ProfileCosmeticItem[] = [
  {
    id: "banner-nebula",
    kind: "banner",
    name: "Nébuleuse",
    nameEn: "Nebula",
    description: "Bannière GIF violette et cyan, avec des étoiles en mouvement.",
    descriptionEn: "Violet and cyan animated GIF banner with drifting stars.",
    price: 1_200,
    emoji: "🌌",
    bannerFile: "nebula.gif",
  },
  {
    id: "banner-aurora",
    kind: "banner",
    name: "Aurore",
    nameEn: "Aurora",
    description: "Bannière GIF turquoise aux vagues lumineuses.",
    descriptionEn: "Teal animated GIF banner with flowing lights.",
    price: 1_200,
    emoji: "🌠",
    bannerFile: "aurora.gif",
  },
  {
    id: "banner-solar",
    kind: "banner",
    name: "Solaire",
    nameEn: "Solar",
    description: "Bannière GIF rose-or avec des éclats doux.",
    descriptionEn: "Rose-gold animated GIF banner with soft flares.",
    price: 1_500,
    emoji: "☀️",
    bannerFile: "solar.gif",
  },
  {
    id: "theme-cyber",
    kind: "theme",
    name: "Cyber néon",
    nameEn: "Cyber Neon",
    description: "Accent bleu électrique pour ta fiche.",
    descriptionEn: "Electric-blue accent for your player card.",
    price: 500,
    emoji: "💠",
    color: 0x60a5fa,
  },
  {
    id: "theme-rose",
    kind: "theme",
    name: "Rose cosmique",
    nameEn: "Cosmic Rose",
    description: "Accent rose lumineux pour ta fiche.",
    descriptionEn: "Bright rose accent for your player card.",
    price: 500,
    emoji: "🌸",
    color: 0xf472b6,
  },
  {
    id: "theme-emerald",
    kind: "theme",
    name: "Émeraude",
    nameEn: "Emerald",
    description: "Accent vert profond pour ta fiche.",
    descriptionEn: "Deep emerald accent for your player card.",
    price: 500,
    emoji: "💚",
    color: 0x34d399,
  },
  {
    id: "title-starlight",
    kind: "title",
    name: "Étoile montante",
    nameEn: "Rising Star",
    description: "Un titre à afficher sous ton nom.",
    descriptionEn: "A title displayed beneath your name.",
    price: 350,
    emoji: "✨",
    titleText: "Étoile montante",
    titleTextEn: "Rising Star",
  },
  {
    id: "title-chaos",
    kind: "title",
    name: "Agent du chaos",
    nameEn: "Agent of Chaos",
    description: "Un titre à afficher sous ton nom.",
    descriptionEn: "A title displayed beneath your name.",
    price: 500,
    emoji: "🌀",
    titleText: "Agent du chaos",
    titleTextEn: "Agent of Chaos",
  },
  {
    id: "title-legend",
    kind: "title",
    name: "Légende du serveur",
    nameEn: "Server Legend",
    description: "Un titre prestigieux à afficher sous ton nom.",
    descriptionEn: "A prestigious title displayed beneath your name.",
    price: 900,
    emoji: "👑",
    titleText: "Légende du serveur",
    titleTextEn: "Server Legend",
  },
  {
    id: "badge-comet",
    kind: "badge",
    name: "Comète",
    nameEn: "Comet",
    description: "Badge comète à afficher sur ta fiche.",
    descriptionEn: "A comet badge to display on your player card.",
    price: 300,
    emoji: "☄️",
  },
  {
    id: "badge-crown",
    kind: "badge",
    name: "Couronne",
    nameEn: "Crown",
    description: "Badge royal affiché sur ta fiche.",
    descriptionEn: "A royal badge displayed on your player card.",
    price: 600,
    emoji: "👑",
  },
  {
    id: "badge-diamond",
    kind: "badge",
    name: "Diamant",
    nameEn: "Diamond",
    description: "Badge brillant affiché sur ta fiche.",
    descriptionEn: "A shining badge displayed on your player card.",
    price: 800,
    emoji: "💎",
  },
  {
    id: "boost-challenge-x2",
    kind: "challenge-boost",
    name: "Jeton défi ×2",
    nameEn: "Challenge ×2 Token",
    description: "Double une récompense de défi quotidienne ou hebdomadaire terminée. Ne change pas le hasard des jeux.",
    descriptionEn: "Double one completed daily or weekly challenge reward. Does not change game odds.",
    price: 100,
    emoji: "🎟️",
  },
] as const;

export const MAX_CHALLENGE_REWARD_BOOSTS = 3;

export function getProfileCosmeticItem(id: string): ProfileCosmeticItem | undefined {
  return PROFILE_COSMETIC_CATALOG.find(item => item.id === id);
}

export function profileCosmeticName(item: ProfileCosmeticItem, french: boolean): string {
  return french ? item.name : item.nameEn;
}

export function profileCosmeticDescription(item: ProfileCosmeticItem, french: boolean): string {
  return french ? item.description : item.descriptionEn;
}

export function profileCosmeticTitle(item: ProfileCosmeticItem, french: boolean): string {
  return french ? item.titleText ?? item.name : item.titleTextEn ?? item.nameEn;
}

function normalizeQuery(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

export function findProfileCosmeticItem(query: string): ProfileCosmeticItem | undefined {
  const normalized = normalizeQuery(query);
  return PROFILE_COSMETIC_CATALOG.find(item =>
    normalizeQuery(item.id) === normalized
      || normalizeQuery(item.name) === normalized
      || normalizeQuery(item.nameEn) === normalized);
}
