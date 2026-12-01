import { liveServiceKind } from "./ai-live-services.js";
import { isSupportedFootballQuery } from "./ai-public-sports-jobs.js";
import { weatherTurn } from "./weather-intent.js";

export interface MultiIntentPlan {
  weatherQuery?: string;
  timeQuery?: string;
  footballQuery: string;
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
    .split(/[,;?\n]+|\s+\b(?:et|and)\b\s+/i)
    .map((part) => part.trim())
    .filter(Boolean);
}

function isClockQuestion(text: string): boolean {
  const value = normalize(text);
  return /\b(?:quelle heure|heure actuelle|heure locale|what time|time in)\b/.test(value) ||
    /\bheure\s+(?:est il|a|en|in)\b/.test(value);
}

/** Low-cost local routing for requests that need more than one live-data module. */
export function classifyMultiIntentQuestion(text: string): MultiIntentPlan | null {
  const parts = clauses(text);
  const weatherQuery = parts.find((part) => weatherTurn(part) !== null);
  const timeQuery = parts.find((part) => liveServiceKind(part) !== "football" && isClockQuestion(part));
  const footballParts = parts.filter((part) => part !== weatherQuery && part !== timeQuery);
  const hasSpecificFootballQuestion = /\b(?:score|scores|resultat|resultats|results?|match|matches|prochain(?:e)?s? match(?:s)?|next match|fixtures?|calendrier|classement|standings?|league table|when (?:does|will)|what time (?:does|will)|quand (?:joue|jouera)|a quelle heure (?:joue|jouera))\b/.test(normalize(text));
  const footballQuery = liveServiceKind(text) === "football" &&
    (isSupportedFootballQuery(text) || hasSpecificFootballQuestion)
    ? (footballParts.join(" ").trim() || text.trim())
    : undefined;

  if (!footballQuery || (!weatherQuery && !timeQuery)) return null;
  return {
    ...(weatherQuery ? { weatherQuery } : {}),
    ...(timeQuery ? { timeQuery } : {}),
    footballQuery,
  };
}
