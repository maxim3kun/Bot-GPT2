import { normalize, type AiIntent } from "./ai-router-shared.js";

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
