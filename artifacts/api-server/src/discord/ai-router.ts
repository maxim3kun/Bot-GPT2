import type { Message } from "discord.js";
import type { UserLang } from "./user-lang-store.js";
import { isAiEcologyRequest } from "./ai-ecology-policy.js";
import { isFactualCorrection } from "./ai-correction-policy.js";
import { travelResearchKind } from "./ai-travel-research.js";
import { liveServiceKind } from "./ai-live-services.js";
import { classifyMultiIntentQuestion } from "./ai-multi-intent.js";
import { isExplicitResearchChartRequest, isUnlicensedMarketDataRequest } from "../lib/research-chart-intent.js";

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

export function isExplicitlyUncertainAnswer(answer: string): boolean {
  const normalized = normalize(answer);
  if (/\b(?:peux[- ]tu preciser|peux[- ]tu clarifier|que veux[- ]tu dire|which do you mean|could you clarify)\b/.test(normalized)) {
    return false;
  }
  return /\b(?:je ne sais pas|je ne connais pas|je n[' ]ai pas (?:assez d[' ]information|d[' ]information|les informations|acces aux? informations?|acces a internet)|je ne dispose pas d[' ]informations?|les elements disponibles ne suffisent pas|pas assez d[' ]elements pour (?:confirmer|verifier)|je ne peux pas (?:confirmer|verifier|repondre avec certitude|donner (?:une reponse fiable|d[' ]information fiable|une information fiable))|je ne suis pas en mesure de (?:confirmer|verifier|repondre)|impossible de (?:confirmer|verifier|determiner)|i do not know|i don[' ]t know|i cannot (?:confirm|verify|answer confidently)|i can[' ]t (?:confirm|verify)|i don[' ]t have (?:enough )?(?:information|reliable evidence)|the available evidence is insufficient|there is not enough evidence)\b/.test(normalized);
}

export function needsFallbackWebResearch(answer: string, intent: AiIntent): boolean {
  return (intent === "factual" || intent === "general") && isExplicitlyUncertainAnswer(answer);
}

export function isBotOpinionQuestion(text: string): boolean {
  const normalized = normalize(text);
  const asksOpinion = /\b(?:tu en penses quoi|qu['’]en penses[- ]tu|que penses[- ]tu|ton avis|comment tu trouves|qu['’]est[- ]ce que tu penses|qu['’]est[- ]ce que tu en penses|what do you think|your opinion|how do you find)\b/.test(normalized);
  const refersToBot = /\b(?:maximegpt|bot(?: discord)?|assistant|cette ia|ce bot)\b/.test(normalized);
  const namesAnotherBot = /\b(?:autre|another|other|different)\b.{0,24}\b(?:bot|assistant)\b/.test(normalized);
  return asksOpinion && refersToBot && !namesAnotherBot;
}

/** Narrow opt-in to tool selection; ordinary questions keep the existing routes. */
export function isAiCommandRequest(text: string): boolean {
  const normalized = normalize(text).replace(/[?!.,]+$/g, "").trim();
  return /^(?:(?:stp|s'il te plait|s’il te plait|please)\s+)?(?:(?:peux[- ]tu|pourrais[- ]tu|est[- ]ce que tu peux|can you|could you)\s+)?(?:me\s+)?(?:afficher?|montrer?|ouvre|ouvrir|lancer?|demarrer?|jouer?|mets|mettre|fais|faire|show|open|start|launch|play|run)\b/.test(normalized)
    && /\b(?:aide|help|demineur|minesweeper|puissance\s*4|connect\s*4|radio|diagnostic|diagnostics|modules|tech)\b/.test(normalized)
    || /^(?:diagnostic(?: des modules)?|module diagnostics|tech status)$/.test(normalized);
}

const RESEARCH_TERMS = [
  "actualité", "actualites", "actualité", "aujourd'hui", "aujourd’hui", "maintenant",
  "dernier", "dernière", "dernieres", "récent", "recente", "en ce moment",
  "current", "today", "latest", "recent", "right now", "news", "breaking",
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

const TIME_TERMS = [
  "quelle heure", "quel heure", "heure à", "heure a", "heure en", "time in",
  "what time", "heure actuelle", "heure locale", "fuseau horaire", "timezone",
];

const WEATHER_TERMS = [
  "météo", "meteo", "quel temps", "temps qu'il fait", "temps qu il fait",
  "prévision", "prevision", "weather", "forecast",
];

const ACTION_TERMS = [
  "supprime", "supprimer", "efface", "effacer", "ban", "bannis", "bannir",
  "kick", "exclure", "timeout", "mute", "réagis", "reagis", "envoie dans",
  "change le préfixe", "change le prefixe", "modifie le serveur",
];

const CREATIVE_TERMS = [
  "écris", "ecris", "rédige", "redige", "invente", "imagine", "compose",
  "poème", "poeme", "histoire", "blague", "paroles", "logo", "crée", "cree",
];

function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function isRecipeRequest(text: string): boolean {
  return /\b(?:recipe|recette|recetas?|rezepte?|ricette?|receitas?|рецепт(?:ы|а)?|przepisy?|yemek\s+tarifi|tarifler|tarifleri|レシピ)\b/i
    .test(normalize(text));
}

function includesAny(text: string, terms: string[]): boolean {
  return terms.some((term) => text.includes(normalize(term)));
}

function includesWholeActionTerm(text: string): boolean {
  return ACTION_TERMS.some((term) => {
    const escaped = normalize(term)
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\s+/g, "\\s+");
    return new RegExp(`(?:^|[^\\p{L}\\p{N}_])${escaped}(?=$|[^\\p{L}\\p{N}_])`, "u").test(text);
  });
}

function isNamedEntityLookup(text: string): boolean {
  const match = text.match(/\b(?:qu['’]est[- ]ce que|c['’]est quoi|qui est|que signifie|que veut dire|what is|who is|who was|tell me about)\s+(?:(?:le|la|les|un|une|the|a|an)\s+)?([\p{L}][\p{L}\p{M}\d'’.-]*)/iu);
  const firstLetter = match?.[1]?.[0];
  return Boolean(firstLetter && firstLetter === firstLetter.toLocaleUpperCase() && firstLetter !== firstLetter.toLocaleLowerCase());
}

function cleanResearchPhrase(text: string): string {
  return text
    .replace(/^[^:]{1,80}:\s*/, "")
    .replace(/<@!?\d+>/g, "")
    .replace(/^(?:non|no|en fait|actually|je voulais dire|je veux dire|je parle de|i meant|i mean)\s+/i, "")
    .replace(/^(?:dis[- ]?moi|explique[- ]?moi|tell me)\s+/i, "")
    .replace(/^(?:qu['’]est[- ]ce que|c['’]est quoi|what is|who is|who was)\s+/i, "")
    .replace(/\b(?:regarde|cherche|vérifie|verifie|look up|search)\s+(?:sur internet|sur le web|en ligne|online|on the internet)\b/gi, "")
    .replace(/\b(?:sur internet|sur le web|en ligne|online|on the internet)\b/gi, "")
    .replace(/\s+(?:et|and|mais|but)\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function buildResearchQuery(currentText: string, previousText = ""): string {
  const current = currentText.trim();
  const isCorrection = /^(?:non\b|no\b|en fait\b|actually\b|je voulais dire\b|je veux dire\b|je parle de\b|i meant\b|i mean\b)/i
    .test(current);
  const normalized = normalize(current);
  const hasFollowUpCue = /^(?:(?:oui|yes|ok(?:ay)?)[, ]+)?(?:mais|et|alors|pourtant|but|and|so)\b/.test(normalized) ||
    /^(?:what about|how about|qu['’]en est-il|et pour|et concernant)\b/.test(normalized);
  const refersToPreviousSubject = /\b(?:les deux|des deux|tous les deux|toutes les deux|eux|elles|leur|leurs|celui-ci|celle-ci|ceux-ci|celles-ci|ça|cela|ces|ces chiffres|both|them|they|those|these|it|that|their)\b/.test(normalized);
  const isContextualFollowUp = hasFollowUpCue && refersToPreviousSubject;
  if (!previousText || (!isCorrection && !isContextualFollowUp)) return current.slice(0, 300);

  const previous = cleanResearchPhrase(previousText).slice(-150);
  const clarification = cleanResearchPhrase(current)
    .replace(/^(?:(?:oui|yes|ok(?:ay)?)[, ]+)?(?:mais|et|alors|pourtant|but|and|so)\s+/i, "")
    .slice(0, 140);
  return `${previous} ${clarification}`.trim().slice(0, 300);
}

export function isLatestNewsRequest(text: string): boolean {
  const normalized = normalize(text);
  return /\b(?:dernier(?:e|es)?\s+actualites?|actualites?\s+(?:du jour|recentes?|en direct)|infos?\s+du jour|latest news|news today|current news|breaking news)\b/.test(normalized);
}

export function isCurrentGameOverviewRequest(text: string): boolean {
  const normalized = normalize(text);
  const isGtaSix = /\b(?:gta\s*(?:6|vi)|grand theft auto\s*(?:6|vi))\b/.test(normalized);
  const asksForInformation =
    /\b(?:parle(?:r|z)?(?:[- ]moi)?(?: un peu)? (?:de|du|des|sur)|dis(?:[- ]moi)?|explique(?:r)?(?:[- ]moi)?|presente(?:r)?(?:[- ]moi)?|resume(?:r)?(?:[- ]moi)?|infos? sur|informations? sur|date de sortie|sortie|plateformes?|quand sort|quand est|qu['’]est[- ]ce qu['’]on sait (?:sur|de)|ce qu['’]on sait (?:sur|de))\b/.test(normalized) ||
    /\b(?:tell me about|what do we know about|information? on|release date|platforms?|when is it coming out)\b/.test(normalized);
  return isGtaSix && asksForInformation;
}

export function isGtaRatingRequest(text: string): boolean {
  const normalized = normalize(text);
  const isGtaSix = /\b(?:gta\s*(?:6|vi)|grand theft auto\s*(?:6|vi))\b/.test(normalized);
  const asksForRating = /\b(?:note|notes|avis|critique|critiques|evaluation|evaluations|score|rating|ratings|review|reviews|metacritic|opencritic)\b/.test(normalized);
  return isGtaSix && asksForRating;
}

function isHypotheticalChoice(text: string): boolean {
  const normalized = normalize(text);
  return /\b(?:si (?:tu|vous|je|on) devais choisir|if (?:you|i) had to choose|would you rather)\b/.test(normalized);
}

function isConspiracyEvidenceQuestion(text: string): boolean {
  const normalized = normalize(text);
  const mentionsConspiracy = /\b(?:complotistes?|theories? du complot|conspiracy theorists?|conspiracy theories)\b/.test(normalized);
  const asksForClaims = /\b(?:sur quoi se basent|se fondent|quels? arguments?|quelles? raisons?|pourquoi .* (?:affirment|pretendent|croient)|what (?:claims|arguments|reasons)|what do .* (?:claim|believe)|based on what)\b/.test(normalized);
  return mentionsConspiracy && asksForClaims;
}

export function isWritingHelpRequest(text: string): boolean {
  const normalized = normalize(text);
  return /\b(?:comment (?:je pourrais|pourrais[- ]je|peux[- ]tu|puis[- ]je) (?:mieux )?(?:dire|formuler|ecrire)|comment (?:mieux )?(?:dire|formuler|ecrire)|aide[- ]moi a (?:mieux )?(?:dire|formuler|ecrire)|how (?:can|should) i (?:say|phrase|word)|help me (?:phrase|rewrite)|rewrite (?:this|it)|improve (?:this|the) (?:wording|message)|(?:reformule|reformuler|reecris|reecrire|ameliore|ameliorer|corrige|corriger|clarifie|clarifier) .{0,60}\\b(?:texte|message|phrase|formulation|formuler|redaction)\\b|(?:reformule|reecris) (?:ca|ceci|cela|le|la|les|mon|ma|mes|ce|cette|ces))\b/.test(normalized);
}

export function isAmbiguousWritingResearchRequest(text: string): boolean {
  if (!isWritingHelpRequest(text) || isExplicitResearchChartRequest(text) ||
    isUnlicensedMarketDataRequest(text) || isFactualCorrection(text)) return false;
  const normalized = normalize(text);
  const explicitWordingQuestion =
    /\b(?:comment (?:je pourrais|pourrais[- ]je|peux[- ]tu|puis[- ]je) (?:mieux )?(?:dire|formuler|ecrire)|how (?:can|should) i (?:say|phrase|word))\b/
      .test(normalized);
  if (explicitWordingQuestion) return false;
  const independentResearchAction =
    "(?:cherche|recherche|verifie|trouve|donne(?:[- ]moi)?|confirme|search|find|check|verify|look up|give me)";
  return new RegExp(`\\b(?:et(?: aussi)?|and(?: also)?|also)\\s+${independentResearchAction}\\b`).test(normalized) ||
    new RegExp(`(?:^|[.!?\\n])\\s*${independentResearchAction}\\b`).test(normalized);
}

export function classifyAiMessage(text: string): AiRoute {
  const normalized = normalize(text);
  if (isFactualCorrection(text)) return { intent: "research", needsResearch: true, needsConfirmation: false };
  if (isUnlicensedMarketDataRequest(text)) return { intent: "research", needsResearch: false, needsConfirmation: false };
  if (isExplicitResearchChartRequest(text)) return { intent: "research", needsResearch: true, needsConfirmation: false };
  if (isConspiracyEvidenceQuestion(text)) return { intent: "research", needsResearch: true, needsConfirmation: false };
  if (isGtaRatingRequest(text)) return { intent: "research", needsResearch: true, needsConfirmation: false };
  if (isWritingHelpRequest(text)) return { intent: "creative", needsResearch: false, needsConfirmation: false };

  const multiIntent = classifyMultiIntentQuestion(text);
  if (multiIntent) {
    return { intent: multiIntent.timeQuery ? "time" : "research", needsResearch: true, needsConfirmation: false };
  }

  const greetingText = normalized.replace(/<@!?\d+>/g, " ").replace(/\b(?:et|and)\b/g, " ").replace(/\s+/g, " ").trim();
  if (
    /^(bonjour|bonsoir|salut|coucou|hello|hi|hey|yo|hola|hallo|ciao)(?:\s+(?:bot|ia|toi|a toi|l['’]?equipe|equipe|team|tout le monde|a tous|a toutes|les amis|everyone|everybody|folks|guys|zusammen|alle|a todos|a todas|pessoal|a tutti|tutti|みなさん|всем|wszystkim|herkese))*[!?. ]*$/.test(greetingText) ||
    /^(bonjour|bonsoir|salut|coucou|hello|hi|hey|yo|hola|hallo|ciao)?\s*(comment (?:va|vas)[- ]tu|comment tu vas|comment allez[- ]vous|comment ca va|ca va|how are you|how's it going)[!?. ]*$/.test(normalized)
  ) {
    return { intent: "greeting", needsResearch: false, needsConfirmation: false };
  }

  if (
    /^(quel est|c'est quoi|c est quoi|comment s'appelle|comment s appelle|what is)\s+(ton|ta|votre|your)\s+(nom|name)/.test(normalized) ||
    /^(ton|ta|votre|your)\s+(nom|name)\b/.test(normalized)
  ) {
    return { intent: "identity", needsResearch: false, needsConfirmation: false };
  }

  if (
    /\b(?:tu preferes|vous preferez|tu aimes mieux|vous aimez mieux|do you prefer|would you rather|which do you prefer|are you more into)\b/.test(normalized) &&
    /\b(?:femme|femmes|fille|filles|homme|hommes|garcon|garcons|woman|women|girl|girls|man|men|boy|boys)\b/.test(normalized)
  ) {
    return { intent: "creator_preference", needsResearch: false, needsConfirmation: false };
  }

  if (
    /\b(?:qui (?:t['’ ]a|vous a) (?:cree|developpe|concu)|qui a (?:cree|developpe|concu) (?:ce bot|cette ia|maximegpt)|qui est (?:ton|votre) createur|(?:ton|votre) createur|who (?:created|made|developed) you|who is your creator)\b/.test(normalized) ||
    /\b(?:qui est derriere toi|qui t a concu|who built you)\b/.test(normalized)
  ) {
    return { intent: "creator", needsResearch: false, needsConfirmation: false };
  }

  if (
    /\b(?:tes|vos) (?:fonctions|fonctionnalites|capacites|possibilites)\b/.test(normalized) ||
    /\b(?:que|quoi) (?:peux|sais) tu faire\b/.test(normalized) ||
    /\b(?:tu peux faire quoi|tu sais faire quoi|a quoi tu sers)\b/.test(normalized) ||
    /\b(?:what can you do|what are your (?:functions|features|capabilities)|tell me your (?:functions|features|capabilities))\b/.test(normalized)
  ) {
    return { intent: "capabilities", needsResearch: false, needsConfirmation: false };
  }

  if (includesAny(normalized, TIME_TERMS)) {
    // A request such as "quelle heure et la météo à Paris" must not return
    // after answering only the first clause. Let the AI synthesize both parts
    // with web evidence while the time is supplied as deterministic context.
    return { intent: "time", needsResearch: includesAny(normalized, WEATHER_TERMS), needsConfirmation: false };
  }

  if (includesWholeActionTerm(normalized)) {
    return {
      intent: "discord_action",
      needsResearch: false,
      needsConfirmation: true,
    };
  }

  if (travelResearchKind(text)) {
    return { intent: "research", needsResearch: true, needsConfirmation: false };
  }

  if (isHypotheticalChoice(text) && !includesAny(normalized, RESEARCH_TERMS)) {
    return { intent: "factual", needsResearch: false, needsConfirmation: false };
  }

  if (liveServiceKind(text)) {
    return { intent: "research", needsResearch: true, needsConfirmation: false };
  }

  if (includesAny(normalized, RESEARCH_TERMS) || isAiEcologyRequest(text)) {
    return { intent: "research", needsResearch: true, needsConfirmation: false };
  }

  if (isCurrentGameOverviewRequest(text)) {
    return { intent: "research", needsResearch: true, needsConfirmation: false };
  }

  if (isNamedEntityLookup(text)) {
    return { intent: "research", needsResearch: true, needsConfirmation: false };
  }

  if (includesAny(normalized, CREATIVE_TERMS)) {
    return { intent: "creative", needsResearch: false, needsConfirmation: false };
  }

  if (/\b(mon|ma|mes|moi|je suis|j'ai|j’ai|my|me|i am|i'm)\b/.test(normalized)) {
    return { intent: "personal", needsResearch: false, needsConfirmation: false };
  }

  if (/^(qui|que|quoi|comment|pourquoi|quand|où|ou|who|what|how|why|when|where)\b/.test(normalized) || normalized.endsWith("?")) {
    // Stable, everyday questions can be answered by the model directly. Web
    // research is reserved for time-sensitive requests above or an explicit
    // request to check the Internet, so a question like "comment tu vas ?"
    // stays instant and does not produce irrelevant source links.
    return { intent: "factual", needsResearch: false, needsConfirmation: false };
  }

  return { intent: "general", needsResearch: false, needsConfirmation: false };
}

export function isCollectiveGreeting(text: string, otherMentionCount = 0): boolean {
  if (otherMentionCount > 0) return true;
  const normalized = normalize(text).replace(/<@!?\d+>/g, " ").replace(/\s+/g, " ").trim();
  return /\b(?:l['’]?equipe|equipe|team|tout le monde|a tous|a toutes|les amis|everyone|everybody|folks|guys|zusammen|alle|a todos|a todas|pessoal|a tutti|tutti|всем|wszystkim|herkese)\b/.test(normalized)
    || /(?:みなさん|皆さん)/.test(normalized);
}

const CITY_TIMEZONES: Record<string, string> = {
  "paris": "Europe/Paris",
  "france": "Europe/Paris",
  "londres": "Europe/London",
  "london": "Europe/London",
  "new york": "America/New_York",
  "new-york": "America/New_York",
  "montreal": "America/Toronto",
  "montréal": "America/Toronto",
  "toronto": "America/Toronto",
  "los angeles": "America/Los_Angeles",
  "san francisco": "America/Los_Angeles",
  "mexico": "America/Mexico_City",
  "mexico city": "America/Mexico_City",
  "sao paulo": "America/Sao_Paulo",
  "são paulo": "America/Sao_Paulo",
  "bresil": "America/Sao_Paulo",
  "brasil": "America/Sao_Paulo",
  "brazil": "America/Sao_Paulo",
  "buenos aires": "America/Argentina/Buenos_Aires",
  "reykjavik": "Atlantic/Reykjavik",
  "lisbonne": "Europe/Lisbon",
  "lisbon": "Europe/Lisbon",
  "berlin": "Europe/Berlin",
  "rome": "Europe/Rome",
  "madrid": "Europe/Madrid",
  "athenes": "Europe/Athens",
  "athens": "Europe/Athens",
  "moscou": "Europe/Moscow",
  "moscow": "Europe/Moscow",
  "dubai": "Asia/Dubai",
  "delhi": "Asia/Kolkata",
  "mumbai": "Asia/Kolkata",
  "bangkok": "Asia/Bangkok",
  "singapour": "Asia/Singapore",
  "singapore": "Asia/Singapore",
  "tokyo": "Asia/Tokyo",
  "japon": "Asia/Tokyo",
  "japan": "Asia/Tokyo",
  "séoul": "Asia/Seoul",
  "seoul": "Asia/Seoul",
  "coree du sud": "Asia/Seoul",
  "south korea": "Asia/Seoul",
  "pekin": "Asia/Shanghai",
  "beijing": "Asia/Shanghai",
  "chine": "Asia/Shanghai",
  "china": "Asia/Shanghai",
  "sydney": "Australia/Sydney",
  "australie": "Australia/Sydney",
  "australia": "Australia/Sydney",
  "auckland": "Pacific/Auckland",
  "nouvelle zelande": "Pacific/Auckland",
  "new zealand": "Pacific/Auckland",
};

function frenchPlacePreposition(place: string): string {
  const normalized = normalize(place);
  if (["france", "chine", "australie", "coree du sud", "nouvelle zelande"].includes(normalized)) {
    return "en";
  }
  if (["japon", "mexique"].includes(normalized)) return "au";
  return "à";
}

export function resolveTimeZone(place: string): string | null {
  const normalizedPlace = normalize(place);
  return CITY_TIMEZONES[place] ?? CITY_TIMEZONES[normalizedPlace] ?? (
    /^[a-z]+\/[a-z_]+(?:\/[a-z_]+)?$/i.test(place.trim()) ? place.trim() : null
  );
}

export function isWeatherRequest(text: string): boolean {
  return includesAny(normalize(text), WEATHER_TERMS);
}

export function requestedTimePlace(text: string): string | null {
  const normalized = normalize(text);
  const match = normalized.match(/(?:heure|time)(?: actuelle| locale)?(?:\s+est[- ]il|\s+is it|\s+is)?\s+(?:a|en|in)\s+(.+?)(?=\s+(?:et|and)\s+|[?.!,]|$)/);
  if (match?.[1]?.trim()) return match[1].trim();

  // Prefer the longest name first so "new york" is not partially matched
  // as "york", and normalize aliases such as Montréal/Montréal.
  for (const place of Object.keys(CITY_TIMEZONES).sort((a, b) => b.length - a.length)) {
    if (normalize(place) && normalized.includes(normalize(place))) return place;
  }
  return null;
}

export function currentTimeAnswer(
  text: string,
  fallbackPlace?: string | null,
  language: UserLang = "en",
): string {
  const prompts: Record<UserLang, { askPlace: string; unknownPlace: (place: string) => string; result: (time: string, place: string) => string }> = {
    en: { askPlace: "Which city or country? Reply with its name once and I'll remember it for next time.", unknownPlace: (place) => `I don't know the time zone for **${place}**.`, result: (time, place) => `It's **${time}** in **${place}**.` },
    fr: { askPlace: "Dans quelle ville ou quel pays ? Réponds avec son nom et je le retiendrai pour la prochaine fois.", unknownPlace: (place) => `Je ne connais pas le fuseau horaire de **${place}**.`, result: (time, place) => `Il est **${time}** ${frenchPlacePreposition(place)} **${place}**.` },
    es: { askPlace: "¿En qué ciudad o país?", unknownPlace: (place) => `No conozco la zona horaria de **${place}**.`, result: (time, place) => `Son las **${time}** en **${place}**.` },
    de: { askPlace: "In welcher Stadt oder welchem Land?", unknownPlace: (place) => `Ich kenne die Zeitzone von **${place}** nicht.`, result: (time, place) => `In **${place}** ist es **${time}** Uhr.` },
    pt: { askPlace: "Em qual cidade ou país?", unknownPlace: (place) => `Não conheço o fuso horário de **${place}**.`, result: (time, place) => `São **${time}** em **${place}**.` },
    it: { askPlace: "In quale città o paese?", unknownPlace: (place) => `Non conosco il fuso orario di **${place}**.`, result: (time, place) => `Sono le **${time}** a **${place}**.` },
    ja: { askPlace: "どの都市または国ですか？", unknownPlace: (place) => `**${place}** のタイムゾーンがわかりません。`, result: (time, place) => `**${place}** は **${time}** です。` },
    nl: { askPlace: "Welke stad of welk land?", unknownPlace: (place) => `Ik ken de tijdzone van **${place}** niet.`, result: (time, place) => `Het is **${time}** in **${place}**.` },
    ru: { askPlace: "В каком городе или стране?", unknownPlace: (place) => `Я не знаю часовой пояс **${place}**.`, result: (time, place) => `В **${place}** сейчас **${time}**.` },
    pl: { askPlace: "W jakim mieście lub kraju?", unknownPlace: (place) => `Nie znam strefy czasowej **${place}**.`, result: (time, place) => `W **${place}** jest **${time}**.` },
    tr: { askPlace: "Hangi şehir veya ülke?", unknownPlace: (place) => `**${place}** saat dilimini bilmiyorum.`, result: (time, place) => `**${place}** saat **${time}**.` },
  };
  const localeNames: Record<UserLang, string> = {
    en: "en-GB", fr: "fr-FR", es: "es-ES", de: "de-DE", pt: "pt-PT",
    it: "it-IT", ja: "ja-JP", nl: "nl-NL", ru: "ru-RU", pl: "pl-PL", tr: "tr-TR",
  };
  const place = requestedTimePlace(text) ?? fallbackPlace;
  if (!place) return prompts[language].askPlace;

  const timezone = resolveTimeZone(place);
  if (!timezone) return prompts[language].unknownPlace(place);

  const now = new Date();
  const formatted = new Intl.DateTimeFormat(localeNames[language], {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
  }).format(now);

  if (["bresil", "brasil", "brazil"].includes(normalize(place))) {
    const brazilAnswers: Record<UserLang, (time: string) => string> = {
      en: (time) => `In Brasília, it is **${time}**. This is the reference time for most of Brazil; the country has several time zones.`,
      fr: (time) => `À Brasília, il est **${time}**. C’est l’heure de référence de la majeure partie du Brésil; le pays compte plusieurs fuseaux horaires.`,
      es: (time) => `En Brasilia son las **${time}**. Es la hora de referencia de la mayor parte de Brasil; el país tiene varios husos horarios.`,
      de: (time) => `In Brasília ist es **${time}**. Das ist die Referenzzeit für den größten Teil Brasiliens; das Land hat mehrere Zeitzonen.`,
      pt: (time) => `Em Brasília são **${time}**. Este é o horário de referência da maior parte do Brasil; o país tem vários fusos horários.`,
      it: (time) => `A Brasilia sono le **${time}**. È l’ora di riferimento per la maggior parte del Brasile; il paese ha più fusi orari.`,
      ja: (time) => `ブラジリアは **${time}** です。ブラジルの大部分の基準時ですが、国内には複数のタイムゾーンがあります。`,
      nl: (time) => `In Brasília is het **${time}**. Dit is de referentietijd voor het grootste deel van Brazilië; het land heeft meerdere tijdzones.`,
      ru: (time) => `В Бразилиа **${time}**. Это время для большей части Бразилии; в стране несколько часовых поясов.`,
      pl: (time) => `W Brasílii jest **${time}**. To czas dla większości Brazylii; kraj ma kilka stref czasowych.`,
      tr: (time) => `Brasília’da saat **${time}**. Bu, Brezilya’nın büyük bölümü için referans saatidir; ülkede birden fazla saat dilimi vardır.`,
    };
    return brazilAnswers[language](formatted);
  }

  const displayPlace = place
    .split(" ")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
  return prompts[language].result(formatted, displayPlace);
}

export function directGreeting(message: Message, language: UserLang = "en"): string {
  const botId = message.client.user?.id;
  const otherMentionCount = [...message.mentions.users.keys()]
    .filter(userId => userId !== message.author.id && userId !== botId).length;
  if (isCollectiveGreeting(message.content, otherMentionCount)) {
    const groupGreetings: Record<UserLang, string> = {
      en: "Hello everyone! How can I help you all?",
      fr: "Bonjour l’équipe ! Comment puis-je vous aider ?",
      es: "¡Hola a todos! ¿En qué puedo ayudarles?",
      de: "Hallo zusammen! Wie kann ich euch helfen?",
      pt: "Olá, pessoal! Como posso ajudar vocês?",
      it: "Ciao a tutti! Come posso aiutarvi?",
      ja: "みなさん、こんにちは！何かお手伝いできますか？",
      nl: "Hallo allemaal! Hoe kan ik jullie helpen?",
      ru: "Всем привет! Чем могу помочь?",
      pl: "Cześć wszystkim! W czym mogę pomóc?",
      tr: "Herkese merhaba! Nasıl yardımcı olabilirim?",
    };
    return groupGreetings[language];
  }
  const greetings: Record<UserLang, (name: string) => string> = {
    en: (name) => `Hello ${name}! How can I help?`,
    fr: (name) => `Coucou ${name} ! Comment vas-tu ?`,
    es: (name) => `¡Hola ${name}! ¿Cómo puedo ayudarte?`,
    de: (name) => `Hallo ${name}! Wie kann ich dir helfen?`,
    pt: (name) => `Olá, ${name}! Como posso ajudar?`,
    it: (name) => `Ciao ${name}! Come posso aiutarti?`,
    ja: (name) => `${name}さん、こんにちは！何かお手伝いできますか？`,
    nl: (name) => `Hallo ${name}! Hoe kan ik je helpen?`,
    ru: (name) => `Привет, ${name}! Чем могу помочь?`,
    pl: (name) => `Cześć ${name}! Jak mogę pomóc?`,
    tr: (name) => `Merhaba ${name}! Nasıl yardımcı olabilirim?`,
  };
  return greetings[language](message.author.toString());
}

export function directIdentityAnswer(language: UserLang = "en"): string {
  const answers: Record<UserLang, string> = {
    en: "My name is **MaximeGPT** 🤖",
    fr: "Je m’appelle **MaximeGPT** 🤖",
    es: "Me llamo **MaximeGPT** 🤖",
    de: "Ich heiße **MaximeGPT** 🤖",
    pt: "Meu nome é **MaximeGPT** 🤖",
    it: "Mi chiamo **MaximeGPT** 🤖",
    ja: "私の名前は **MaximeGPT** です 🤖",
    nl: "Ik heet **MaximeGPT** 🤖",
    ru: "Меня зовут **MaximeGPT** 🤖",
    pl: "Mam na imię **MaximeGPT** 🤖",
    tr: "Benim adım **MaximeGPT** 🤖",
  };
  return answers[language];
}

export function directCreatorAnswer(language: UserLang = "en", isConfiguredOwner = false): string {
  if (isConfiguredOwner) {
    const ownerAnswers: Record<UserLang, string> = {
      en: "Yes, Maxime — you created me and still develop me as Maxim3kun.",
      fr: "Oui, Maxime, c’est toi : tu m’as créé et tu continues à me développer sous le pseudo Maxim3kun.",
      es: "Sí, Maxime, eres tú: me creaste y sigues desarrollándome como Maxim3kun.",
      de: "Ja, Maxime, du hast mich als Maxim3kun geschaffen und entwickelst mich weiter.",
      pt: "Sim, Maxime, foi você quem me criou e continua a me desenvolver como Maxim3kun.",
      it: "Sì, Maxime, sei tu: mi hai creato e continui a svilupparmi come Maxim3kun.",
      ja: "そう、Maxime、あなたがMaxim3kunとして私を作り、今も開発しているよ。",
      nl: "Ja, Maxime, jij hebt me als Maxim3kun gemaakt en ontwikkelt me nog steeds.",
      ru: "Да, Maxime, это ты создал меня под именем Maxim3kun и продолжаешь развивать.",
      pl: "Tak, Maxime, to ty stworzyłeś mnie jako Maxim3kun i nadal mnie rozwijasz.",
      tr: "Evet Maxime, Maxim3kun olarak beni sen oluşturdun ve geliştirmeye devam ediyorsun.",
    };
    return ownerAnswers[language];
  }
  const answers: Record<UserLang, string> = {
    en: "I was created and developed by **Maxime**, also known as **Maxim3kun**. I’m the MaximeGPT Discord bot.",
    fr: "J’ai été créé et développé par **Maxime**, connu sous le pseudo **Maxim3kun**. Je suis le bot Discord MaximeGPT.",
    es: "Fui creado y desarrollado por **Maxime**, conocido como **Maxim3kun**. Soy el bot de Discord MaximeGPT.",
    de: "Ich wurde von **Maxime**, auch bekannt als **Maxim3kun**, erstellt und entwickelt. Ich bin der MaximeGPT-Discord-Bot.",
    pt: "Fui criado e desenvolvido por **Maxime**, conhecido como **Maxim3kun**. Sou o bot do Discord MaximeGPT.",
    it: "Sono stato creato e sviluppato da **Maxime**, conosciuto come **Maxim3kun**. Sono il bot Discord MaximeGPT.",
    ja: "**Maxime**（**Maxim3kun**）が開発したDiscordボット、MaximeGPTです。",
    nl: "Ik ben gemaakt en ontwikkeld door **Maxime**, ook bekend als **Maxim3kun**. Ik ben de MaximeGPT-Discordbot.",
    ru: "Меня создал и разработал **Maxime**, также известный как **Maxim3kun**. Я Discord-бот MaximeGPT.",
    pl: "Stworzył mnie i rozwija **Maxime**, znany także jako **Maxim3kun**. Jestem botem Discord MaximeGPT.",
    tr: "Beni **Maxime**, diğer adıyla **Maxim3kun**, oluşturup geliştirdi. Ben MaximeGPT Discord botuyum.",
  };
  return answers[language];
}

export function creatorClaimAcknowledgementReply(
  text: string,
  language: UserLang,
  isConfiguredOwner: boolean,
): string | null {
  const normalized = normalize(text);
  const isClaim = /\bje suis ton createur\b|\bje suis ton developpeur\b|\bi am your creator\b|\bi am your developer\b/.test(normalized);
  if (!isConfiguredOwner || !isClaim || /[?؟]/u.test(text)) return null;
  const replies: Record<UserLang, string> = {
    en: "Oh right, boss 😄",
    fr: "Ah oui, patron 😄",
    es: "Ah, claro, jefe 😄",
    de: "Stimmt, Chef 😄",
    pt: "Ah, é verdade, chefe 😄",
    it: "Ah già, capo 😄",
    ja: "そうだった、ボス 😄",
    nl: "O ja, baas 😄",
    ru: "Точно, шеф 😄",
    pl: "Racja, szefie 😄",
    tr: "Doğru ya, patron 😄",
  };
  return replies[language];
}

export const CREATOR_PREFERENCE_GUIDANCE =
  "Maxime has explicitly stated that he prefers women. Mention this only when directly asked about his preference, and answer in one short sentence without extra reasons or commentary. Never introduce it in unrelated conversations or use it to decide social outcomes.";

export function directCreatorPreferenceAnswer(language: UserLang = "en"): string {
  const answers: Record<UserLang, string> = {
    en: "I prefer women; it’s just a personal preference.",
    fr: "Plutôt les femmes ; c’est juste une préférence personnelle.",
    es: "Prefiero a las mujeres; es solo una preferencia personal.",
    de: "Ich bevorzuge Frauen; das ist nur eine persönliche Vorliebe.",
    pt: "Prefiro mulheres; é apenas uma preferência pessoal.",
    it: "Preferisco le donne; è solo una preferenza personale.",
    ja: "女性のほうが好きですが、あくまで個人的な好みです。",
    nl: "Ik heb een voorkeur voor vrouwen; het is gewoon persoonlijk.",
    ru: "Мне больше нравятся женщины — это лишь личное предпочтение.",
    pl: "Wolę kobiety, ale to tylko osobista preferencja.",
    tr: "Kadınları tercih ediyorum; bu sadece kişisel bir tercih.",
  };
  return answers[language];
}

export function directCapabilitiesAnswer(language: UserLang = "en"): string {
  const answers: Record<UserLang, string> = {
    en: "I’m **MaximeGPT**, created by **Maxime (Maxim3kun)**. I can chat and search the web with sources, check live bus, metro, tram and train departures in France where open real-time feeds are available, run quizzes and mini-games, help with quests, handle voice chat, and play radio or YouTube audio. I can also generate music when Suno is configured. Server admins can configure the prefix, language, welcome messages, and scheduled posts. I can’t assign roles or ban, kick, or mute members on request. Some features require permissions or extra setup. Type `help` with your server’s configured prefix (default: `!help`) for the command list.",
    fr: "Je suis **MaximeGPT**, créé par **Maxime (Maxim3kun)**. Je peux discuter et rechercher sur le Web avec des sources, donner les prochains passages en temps réel des bus, métros, tramways et trains en France lorsque le réseau publie un flux ouvert, lancer des quiz et mini-jeux, aider avec les quêtes, participer aux échanges vocaux et lire la radio ou l’audio YouTube. Je peux aussi générer de la musique si Suno est configuré. Les admins peuvent régler le préfixe, la langue, les messages de bienvenue et les messages programmés. Je ne peux pas attribuer de rôles ni bannir, expulser ou muter des membres à la demande. Certaines fonctions nécessitent des permissions ou une configuration. Tape `help` après le préfixe de ton serveur (par défaut : `!help`) pour voir les commandes.",
    es: "Soy **MaximeGPT**, creado por **Maxime (Maxim3kun)**. Puedo conversar y buscar en la web con fuentes, consultar salidas en tiempo real de autobuses, metro, tranvía y trenes en Francia cuando la red ofrece un flujo abierto, iniciar concursos y minijuegos, ayudar con misiones, participar en voz y reproducir radio o audio de YouTube. También puedo generar música si el Suno está configurado. Los administradores pueden configurar el prefijo, el idioma, los mensajes de bienvenida y los mensajes programados. No puedo asignar roles ni expulsar, banear o silenciar miembros por petición. Algunas funciones requieren permisos o configuración. Escribe `help` con el prefijo configurado en tu servidor (por defecto: `!help`) para ver los comandos.",
    de: "Ich bin **MaximeGPT**, erstellt von **Maxime (Maxim3kun)**. Ich kann chatten, mit Quellen im Web suchen, Echtzeit-Abfahrten von Bus, U-Bahn, Straßenbahn und Zug in Frankreich abrufen, sofern offene Live-Daten verfügbar sind, Quizze und Minispiele starten, bei Quests helfen, Sprachfunktionen nutzen sowie Radio oder YouTube-Audio abspielen. Mit eingerichtetem Suno kann ich auch Musik generieren. Admins können Präfix, Sprache, Begrüßungen und geplante Nachrichten konfigurieren. Ich kann auf Anfrage keine Rollen vergeben oder Mitglieder bannen, kicken oder stummschalten. Einige Funktionen benötigen Berechtigungen oder zusätzliche Einrichtung. Gib `help` mit dem Serverpräfix ein (Standard: `!help`), um die Befehle zu sehen.",
    pt: "Sou o **MaximeGPT**, criado por **Maxime (Maxim3kun)**. Posso conversar e pesquisar na Web com fontes, consultar partidas em tempo real de ônibus, metrô, bonde e trem na França quando a rede oferece um feed aberto, iniciar quizzes e minijogos, ajudar com missões, participar de conversas por voz e reproduzir rádio ou áudio do YouTube. Também posso gerar música se o Suno estiver configurado. Administradores podem configurar prefixo, idioma, mensagens de boas-vindas e mensagens agendadas. Não posso atribuir cargos nem banir, expulsar ou silenciar membros a pedido. Alguns recursos exigem permissões ou configuração. Use `help` com o prefixo configurado no servidor (padrão: `!help`) para ver os comandos.",
    it: "Sono **MaximeGPT**, creato da **Maxime (Maxim3kun)**. Posso chattare e cercare sul Web con fonti, consultare le prossime partenze in tempo reale di autobus, metro, tram e treni in Francia quando la rete pubblica un feed aperto, avviare quiz e minigiochi, aiutare con le missioni, partecipare alla chat vocale e riprodurre radio o audio YouTube. Posso anche generare musica se Suno è configurato. Gli amministratori possono configurare prefisso, lingua, messaggi di benvenuto e messaggi programmati. Non posso assegnare ruoli né bannare, espellere o silenziare membri su richiesta. Alcune funzioni richiedono autorizzazioni o configurazione. Digita `help` con il prefisso configurato nel server (predefinito: `!help`) per vedere i comandi.",
    ja: "**Maxime（Maxim3kun）**が作成したMaximeGPTです。会話、出典付きWeb検索、フランス国内でオープンなリアルタイムデータが提供されているバス・地下鉄・トラム・鉄道の発車時刻の確認、クイズやミニゲーム、クエスト支援、音声チャット、ラジオやYouTube音声の再生ができます。Sunoの設定があれば音楽も生成できます。管理者はプレフィックス、言語、歓迎メッセージ、予約投稿を設定できます。依頼に応じてロールを付与したり、メンバーをBAN・キック・ミュートしたりはできません。一部機能には権限や追加設定が必要です。コマンド一覧はサーバー設定のプレフィックスと`help`（初期値は`!help`）で確認できます。",
    nl: "Ik ben **MaximeGPT**, gemaakt door **Maxime (Maxim3kun)**. Ik kan chatten, met bronnen op het web zoeken, live vertrektijden van bus, metro, tram en trein in Frankrijk opvragen wanneer de vervoerder een open realtimefeed aanbiedt, quizzen en minigames starten, helpen met quests, spraakchat ondersteunen en radio of YouTube-audio afspelen. Met Suno ingesteld kan ik ook muziek genereren. Beheerders kunnen prefix, taal, welkomstberichten en geplande berichten instellen. Ik kan op verzoek geen rollen toewijzen of leden bannen, kicken of dempen. Sommige functies vereisen rechten of extra instellingen. Typ `help` met de ingestelde serverprefix (standaard: `!help`) voor de opdrachten.",
    ru: "Я **MaximeGPT**, созданный **Maxime (Maxim3kun)**. Я могу общаться, искать информацию в интернете с источниками, проверять время отправления автобусов, метро, трамваев и поездов во Франции в реальном времени, если перевозчик публикует открытый поток данных, запускать викторины и мини-игры, помогать с заданиями, работать с голосовым чатом и воспроизводить радио или аудио YouTube. При настройке Suno я также могу создавать музыку. Администраторы могут настраивать префикс, язык, приветствия и запланированные сообщения. Я не могу по запросу назначать роли, банить, исключать или отключать звук участникам. Для некоторых функций нужны права или дополнительная настройка. Введите `help` с префиксом сервера (по умолчанию: `!help`), чтобы посмотреть список команд.",
    pl: "Jestem **MaximeGPT**, stworzonym przez **Maxime (Maxim3kun)**. Mogę rozmawiać, wyszukiwać w sieci ze źródłami i sprawdzać odjazdy autobusów, metra, tramwajów oraz pociągów we Francji w czasie rzeczywistym, jeśli przewoźnik udostępnia otwarty strumień danych, uruchamiać quizy i minigry, pomagać w zadaniach, obsługiwać rozmowy głosowe oraz odtwarzać radio lub dźwięk z YouTube. Po skonfigurowaniu Suno mogę też generować muzykę. Administratorzy mogą ustawiać prefiks, język, powitania i zaplanowane wiadomości. Nie mogę na żądanie nadawać ról ani banować, wyrzucać lub wyciszać członków. Niektóre funkcje wymagają uprawnień lub konfiguracji. Wpisz `help` z prefiksem serwera (domyślnie: `!help`), aby zobaczyć polecenia.",
    tr: "**MaximeGPT**, **Maxime (Maxim3kun)** tarafından oluşturuldu. Sohbet edebilir, kaynaklı web araması yapabilir ve taşıyıcının açık canlı veri akışı sunduğu Fransa ağlarında otobüs, metro, tramvay ve tren kalkışlarını gerçek zamanlı kontrol edebilirim. Ayrıca quiz ve mini oyunlar başlatabilir, görevlerde yardımcı olabilir, sesli sohbeti kullanabilir ve radyo ya da YouTube sesi oynatabilirim. Suno yapılandırılmışsa müzik de oluşturabilirim. Yöneticiler öneki, dili, karşılama mesajlarını ve zamanlanmış iletileri ayarlayabilir. İstek üzerine rol veremem; üyeleri banlayamam, atamam veya susturamam. Bazı özellikler izin ya da ek yapılandırma gerektirir. Komut listesini görmek için sunucu önekin ve `help` yaz (varsayılan: `!help`).",
  };
  const controlledActions = language === "fr"
    ? "\n\nTu peux me demander les horaires de transport en France ou au Québec, lancer un démineur, Puissance 4 solo, GeoGuessr, trivia, devine le nombre ou les logos, rechercher un titre YouTube ou une radio connue, et contrôler la lecture. Une demande précise suffit, avec ton accord IA et tes permissions habituelles. Les itinéraires passent par le calculateur officiel; le diagnostic reste réservé aux administrateurs."
    : language === "en"
      ? "\n\nAsk for transport timetables in France or Québec, minesweeper, solo Connect Four, GeoGuessr, trivia, number or logo guessing, YouTube search, a known radio or playback controls. One explicit request is sufficient with existing AI consent and permissions. Itineraries use the official planner; diagnostics remain administrator-only."
      : "";
  return answers[language] + controlledActions;
}
