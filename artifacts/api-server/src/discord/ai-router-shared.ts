export type AiIntent =
  | "greeting"
  | "identity"
  | "creator"
  | "creator_preference"
  | "capabilities"
  | "time"
  | "research"
  | "discord_action"
  | "creative"
  | "personal"
  | "factual"
  | "general";

export interface AiRoute {
  intent: AiIntent;
  needsResearch: boolean;
  needsConfirmation: boolean;
}

export const RESEARCH_TERMS = [
  "actualité", "actualites", "actualité", "actualites du jour", "actualités du jour",
  "dernier", "dernière", "dernieres", "récent", "recente", "en ce moment",
  "latest news", "recent news", "current news", "news today", "breaking news",
  "prix actuel", "cours actuel", "score", "résultat", "resultat", "météo", "meteo",
  "quel temps", "temps qu'il fait", "temps qu il fait", "prévision", "prevision",
  "weather", "forecast", "disponible", "disponibilité", "disponibilite",
  "version actuelle", "mise à jour", "mise a jour", "source", "cherche sur internet",
  "recherche sur internet", "regarde sur internet", "regarder sur internet",
  "sur internet", "sur le web", "vérifie en ligne", "verifie en ligne",
  "estimation", "statistique", "statistics", "chiffres", "nombre de morts", "combien de morts",
  "nombre de victimes", "combien de victimes", "plus de morts", "bilan humain", "décès", "victimes civiles",
  "death toll", "death count", "number of deaths", "how many people died",
  "casualties", "fatalities", "reported deaths", "empreinte carbone", "émission carbone",
  "émissions carbone", "carbon footprint", "carbon emissions", "co2",
  "consommation énergétique", "consommation d'énergie", "energy consumption",
];

export const TIME_TERMS = [
  "quelle heure", "quel heure", "heure à", "heure a", "heure en", "time in",
  "what time", "heure actuelle", "heure locale", "fuseau horaire", "timezone",
];

export const WEATHER_TERMS = [
  "météo", "meteo", "quel temps", "temps qu'il fait", "temps qu il fait",
  "prévision", "prevision", "weather", "forecast",
];

export const ACTION_TERMS = [
  "supprime", "supprimer", "efface", "effacer", "ban", "bannis", "bannir",
  "kick", "exclure", "timeout", "mute", "réagis", "reagis", "envoie dans",
  "change le préfixe", "change le prefixe", "modifie le serveur",
];

export const CREATIVE_TERMS = [
  "écris", "ecris", "rédige", "redige", "invente", "imagine", "compose",
  "poème", "poeme", "histoire", "blague", "paroles", "logo", "crée", "cree",
];

export function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function includesAny(text: string, terms: string[]): boolean {
  return terms.some((term) => text.includes(normalize(term)));
}
