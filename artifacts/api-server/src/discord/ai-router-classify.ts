import { isAiEcologyRequest } from "./ai-ecology-policy.js";
import { isFactualCorrection } from "./ai-correction-policy.js";
import { travelResearchKind } from "./ai-travel-research.js";
import { liveServiceKind } from "./ai-live-services.js";
import { classifyMultiIntentQuestion } from "./ai-multi-intent.js";
import { isExplicitResearchChartRequest, isUnlicensedMarketDataRequest } from "../lib/research-chart-intent.js";
import {
  ACTION_TERMS,
  CREATIVE_TERMS,
  RESEARCH_TERMS,
  TIME_TERMS,
  WEATHER_TERMS,
  includesAny,
  normalize,
  type AiRoute,
} from "./ai-router-shared.js";
import { isCurrentGameOverviewRequest, isGtaRatingRequest } from "./ai-router-research.js";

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

export function isRecipeRequest(text: string): boolean {
  return /\b(?:recipe|recette|recetas?|rezepte?|ricette?|receitas?|рецепт(?:ы|а)?|przepisy?|yemek\s+tarifi|tarifler|tarifleri|レシピ)\b/i
    .test(normalize(text));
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

function isHypotheticalChoice(text: string): boolean {
  const normalized = normalize(text);
  return /\b(?:si (?:tu|vous|je|on) devais|dilemme|tu sauverais|qui (?:tu )?sauverais|sauver (?:moi|qui)|oblig\w* de choisir|choix force|if (?:you|i) had to (?:choose|save)|would you rather|who would you (?:save|choose|pick)|forced to choose)\b/.test(normalized);
}

/** Opinions, preferences and hypothetical dilemmas are answered directly,
 * never sent to web research or a factual-verification fallback. */
export function isOpinionOrDilemmaQuestion(text: string): boolean {
  const normalized = normalize(text);
  if (isHypotheticalChoice(text)) return true;
  return /\b(?:tu prefer\w*|vous prefer\w*|tu aimes mieux|vous aimez mieux|ton avis|votre avis|tu en penses quoi|qu['’ ]en penses[- ]tu|que penses[- ]tu|qu['’ ]est[- ]ce que tu (?:en )?penses|comment tu trouves|ton prefere|ta preferee|do you prefer|which do you prefer|what do you think|your opinion|do you like)\b/.test(normalized);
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

  const explicitResearchAsk = /\b(?:cherche|recherche|verifie|regarde) (?:sur internet|sur le web|en ligne)|\b(?:search|look up|check) (?:online|on the internet|the web)\b/.test(normalized);
  const creatorPreferenceAsk = /\b(?:tu preferes|vous preferez|tu aimes mieux|vous aimez mieux|do you prefer|would you rather|which do you prefer|are you more into)\b/.test(normalized) &&
    /\b(?:femme|femmes|fille|filles|homme|hommes|garcon|garcons|woman|women|girl|girls|man|men|boy|boys)\b/.test(normalized);
  if (isOpinionOrDilemmaQuestion(text) && !explicitResearchAsk && !creatorPreferenceAsk) {
    return { intent: "general", needsResearch: false, needsConfirmation: false };
  }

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
    /\b(?:qui (?:t['’ ]a|vous a) (?:cree|developpe|concu)|qui a (?:cree|developpe|concu) (?:ce bot|cette ia|maximegpt)|qui est (?:ton|votre) (?:createur|developpeur)|c['’ ]est qui (?:ton|votre) (?:createur|developpeur)|(?:ton|votre) (?:createur|developpeur),? c['’ ]est qui|est[- ]ce que je suis (?:ton|votre) (?:createur|developpeur)|who (?:created|made|developed) you|who is your (?:creator|developer))\b/.test(normalized) ||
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
