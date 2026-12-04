import { liveServiceKind } from "./ai-live-services.js";
import { isSupportedFootballQuery } from "./ai-public-sports-jobs.js";
import { weatherTurn } from "./weather-intent.js";

export interface MultiIntentPlan {
  weatherQuery?: string;
  timeQuery?: string;
  footballQuery?: string;
  transportQuery?: string;
  researchQueries?: string[];
  questions?: Array<{ kind: string; query: string }>;
}

const normalize = (text: string) => text
  .normalize("NFD")
  .replace(/\p{Diacritic}/gu, "")
  .toLowerCase()
  .replace(/[’']/g, " ")
  .replace(/\s+/g, " ")
  .trim();

function clauses(text: string): string[] {
  return text
    .replace(/<@!?\d+>/g, " ")
    .split(/[,;?\n]+|\s+\b(?:et|and|puis|ensuite|then|also)\b\s+/i)
    .map((part) => part.trim())
    .filter(Boolean);
}

function cleanClause(text: string): string {
  return text
    .replace(/^(?:(?:merci|please|stp|svp)\s+)+/i, "")
    .replace(/^(?:(?:puis|ensuite|then|also|et|and)\s+)+/i, "")
    .replace(/^(?:(?:peux[- ]tu|pourrais[- ]tu|est[- ]ce que tu peux|can you|could you)\s+)?(?:me\s+)?/i, "")
    .replace(/^(?:dis[- ]moi|dit(?:es)?[- ]moi|donne[- ]moi|montre[- ]moi|indique[- ]moi|explique[- ]moi|cherche[- ]moi|me dire|me donner|me montrer|me faire|tell me|show me|give me|find me|rank)\s+/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function isClockQuestion(text: string): boolean {
  const value = normalize(text);
  return /\b(?:quelle heure|heure actuelle|heure locale|what time|time in)\b/.test(value) ||
    /\bheure\s+(?:qu il est|est il|a|au|en|in)\b/.test(value) ||
    /\bwhat time is it\b/.test(value);
}

function isGeneralResearchQuestion(text: string): boolean {
  return /\b(?:plus populaires?|most popular|popular|classement|classer|ranking|rankings?|top(?: \d+)?|meilleurs?|meilleures?|best|statistiques?|statistics|chiffres|compare|comparaison|prix|price|latest|recent|actualites?)\b/.test(normalize(text));
}

/** Low-cost local routing for requests that need more than one live-data module. */
export function classifyMultiIntentQuestion(text: string): MultiIntentPlan | null {
  const parts = clauses(text);
  const cleanParts = parts.map(cleanClause);
  const weatherIndex = cleanParts.findIndex((part) => weatherTurn(part) !== null);
  const timeIndex = cleanParts.findIndex((part) => liveServiceKind(part) !== "football" && isClockQuestion(part));
  const weatherQuery = weatherIndex >= 0 ? cleanParts[weatherIndex] : undefined;
  const timeQuery = timeIndex >= 0 ? cleanParts[timeIndex] : undefined;
  const footballParts = cleanParts.filter((part, index) =>
    index !== weatherIndex && index !== timeIndex && liveServiceKind(part) === "football");
  const hasSpecificFootballQuestion = /\b(?:score|scores|resultat|resultats|results?|match|matches|prochain(?:e)?s? match(?:s)?|next match|fixtures?|calendrier|classement|standings?|league table|when (?:does|will)|what time (?:does|will)|quand (?:joue|jouera)|a quelle heure (?:joue|jouera))\b/.test(normalize(text));
  const hasFootballIntent = liveServiceKind(text) === "football" &&
    (isSupportedFootballQuery(text) || hasSpecificFootballQuestion);
  const footballQuery = hasFootballIntent
    ? (footballParts.join(" ").trim() ||
      cleanParts.filter((_, index) => index !== weatherIndex && index !== timeIndex).join(" ").trim() ||
      text.trim())
    : undefined;
  const remainingParts = cleanParts.filter((part, index) =>
    part && index !== weatherIndex && index !== timeIndex && liveServiceKind(part) !== "football");
  const generalQuery = remainingParts.join(" ").replace(/\s+/g, " ").trim();
  const researchQueries = generalQuery && isGeneralResearchQuestion(generalQuery)
    ? [generalQuery.slice(0, 300)]
    : undefined;
  const footballIndex = hasFootballIntent
    ? cleanParts.findIndex((part) => liveServiceKind(part) === "football")
    : -1;
  const researchIndex = researchQueries
    ? cleanParts.findIndex((part, index) =>
        index !== weatherIndex && index !== timeIndex && liveServiceKind(part) !== "football" &&
        isGeneralResearchQuestion(part))
    : -1;
  const questions = [
    weatherQuery ? { index: weatherIndex, kind: "weather", query: weatherQuery } : null,
    timeQuery ? { index: timeIndex, kind: "time", query: timeQuery } : null,
    footballQuery ? { index: footballIndex, kind: "football", query: footballQuery } : null,
    researchQueries?.[0] ? { index: researchIndex, kind: "research", query: researchQueries[0] } : null,
  ].filter((part): part is { index: number; kind: string; query: string } =>
    part !== null && part.index >= 0)
    .sort((left, right) => left.index - right.index)
    .map(({ kind, query }) => ({ kind, query }));
  const intentCount = Number(Boolean(weatherQuery)) + Number(Boolean(timeQuery)) +
    Number(Boolean(footballQuery)) + Number(Boolean(researchQueries?.length));

  if (intentCount < 2) return null;
  return {
    ...(weatherQuery ? { weatherQuery } : {}),
    ...(timeQuery ? { timeQuery } : {}),
    ...(footballQuery ? { footballQuery } : {}),
    ...(researchQueries ? { researchQueries } : {}),
    ...(questions.length ? { questions } : {}),
  };
}
