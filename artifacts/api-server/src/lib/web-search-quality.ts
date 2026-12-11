import { domainOf, normalizedQuery, type WebSearchResult } from "./web-search-shared.js";
import type { ResearchPlan } from "./web-search-plan.js";

export function sourceQualityScore(result: WebSearchResult, plan: ResearchPlan): number {
  const hostname = domainOf(result);
  if (!hostname) return 0;
  let score = 0;

  // Domain trust is a starting point, not the complete judgment.
  const matchesDomain = (domain: string) => hostname === domain || hostname.endsWith(`.${domain}`);
  const government = /(?:^|\.)(?:gov|gouv|gob|go|govt)\.[a-z]{2,}$/.test(hostname) ||
    hostname.endsWith(".gov") || hostname.endsWith(".gouv.fr") || matchesDomain("service-public.fr") ||
    hostname === "gc.ca" || hostname.endsWith(".gc.ca");
  const academic = hostname.endsWith(".edu") || hostname.endsWith(".ac.uk") || hostname.endsWith(".edu.au");
  const official = ["who.int", "europa.eu", "un.org", "cdc.gov", "nih.gov", "developer.mozilla.org",
    "nodejs.org", "docs.python.org", "discord.com", "learn.microsoft.com", "insee.fr", "worldbank.org"].some(matchesDomain);
  const specialist = hostname.endsWith(".org") || /\b(?:health|medical|science|journal|kitchen|recipe|tech)\b/.test(hostname);
  const lowTrust = /\b(?:forum|pinterest|facebook|instagram|tiktok|quora)\b/.test(hostname);

  if (government) score += 10;
  else if (academic) score += 8;
  else if (official) score += 7;
  else if (specialist) score += 3;
  if (lowTrust) score -= 3;

  if (plan.topic === "health" && (government || matchesDomain("who.int") || academic)) score += 5;
  if (plan.topic === "legal" && government) score += 5;
  if (plan.topic === "travel" && government) score += 5;
  if (plan.topic === "game" && (matchesDomain("rockstargames.com") || matchesDomain("take2games.com"))) score += 10;
  if (plan.topic === "flight" && /\b(?:airport|airline|flightaware|flightradar24|flightstats)\b/.test(hostname)) score += 5;
  if (plan.topic === "jobs" && [
    "francetravail.fr", "eures.europa.eu", "jobbank.gc.ca", "findajob.dwp.gov.uk", "arbeitsagentur.de",
  ].some(matchesDomain)) score += 7;
  if (plan.topic === "football" && [
    "uefa.com", "fifa.com", "premierleague.com", "ligue1.com", "bundesliga.com", "laliga.com", "legaseriea.it",
  ].some(matchesDomain)) score += 7;
  if (plan.topic === "technology" && (official || hostname.includes("github.com"))) score += 5;
  if (plan.topic === "science" && academic) score += 4;
  if (plan.topic === "football" && result.publishedAt) score += 3;
  if (plan.topic === "current" && result.publishedAt) score += 3;

  if (result.publishedAt) {
    const ageDays = (Date.now() - new Date(result.publishedAt).getTime()) / 86_400_000;
    if (plan.topic === "current") {
      if (ageDays <= 7) score += 6;
      else if (ageDays <= 30) score += 3;
      else if (ageDays > 365) score -= 4;
    } else if (ageDays > 365 * 5) {
      score -= 1;
    }
  } else if (plan.topic === "current") {
    score -= 2;
  }

  const contentLength = result.content?.length ?? 0;
  if (contentLength >= 900) score += 3;
  else if (contentLength >= 350) score += 1;
  else if (contentLength > 0 && contentLength < 150) score -= 2;
  if ((result.content?.match(/\b(?:buy|subscribe|advertisement|publicite|sponsorise)\b/gi)?.length ?? 0) >= 4) score -= 2;
  if (result.snippet.length >= 80) score += 1;
  return score;
}

function evidenceFingerprint(value: string): Set<string> {
  return new Set(
    normalizedQuery(value)
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .split(/\s+/)
      .filter((word) => word.length >= 4)
      .slice(0, 180),
  );
}

function similarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return shared / Math.max(a.size, b.size);
}

export function markDuplicateSources(results: WebSearchResult[]): void {
  for (const result of results) {
    result.duplicateOf = undefined;
  }
  const withContent = results.filter((result) => result.content);
  for (let index = 0; index < withContent.length; index += 1) {
    const current = withContent[index]!;
    const currentFingerprint = evidenceFingerprint(current.content!);
    for (const other of withContent.slice(0, index)) {
      if (similarity(currentFingerprint, evidenceFingerprint(other.content!)) >= 0.88) {
        current.duplicateOf = other.url;
        break;
      }
    }
  }
}

export function hasConflictSignals(results: WebSearchResult[]): boolean {
  const independent = results.filter((result) => result.content && !result.duplicateOf);
  const markedPages = independent.filter((result) =>
    /\b(?:contrairement|cependant|toutefois|en revanche|desaccord|differe|incompatible|conflict(?:ing)?|disagree|however|whereas)\b/i.test(result.content!),
  );
  if (markedPages.length >= 2) return true;

  const values = independent.map((result) => new Set(
    result.content!.match(/\b\d[\d.,\u00a0 ]{0,12}\s?(?:€|euros?|kg|g|cm|mm|minutes?|min|heures?|h|%|ans?|people|persons?|deaths?|killed|dead|fatalities|casualties|victims?|civilians?|combatants?|morts?|d[eé]c[eè]s|victimes?|civils?|combattants?)\b/gi) ?? [],
  ));
  for (let index = 0; index < values.length; index += 1) {
    for (const other of values.slice(index + 1)) {
      if (values[index]!.size > 0 && other.size > 0 && ![...values[index]!].some((value) => other.has(value))) return true;
    }
  }
  return false;
}

export function researchConfidence(results: WebSearchResult[]): { level: "high" | "medium" | "low"; reason: string } {
  const evidence = results.filter((result) => result.content && !result.duplicateOf);
  const domains = new Set(evidence.map(domainOf).filter(Boolean));
  const bestScore = Math.max(0, ...evidence.map((result) => result.qualityScore ?? 0));
  if (evidence.length === 0) return { level: "low", reason: "Aucune page n’a fourni de contenu exploitable." };
  if (hasConflictSignals(results)) return { level: "low", reason: "Les sources indépendantes présentent des informations différentes." };
  if (bestScore >= 15 || (evidence.length >= 2 && domains.size >= 2 && bestScore >= 8)) {
    return { level: "high", reason: "Les informations sont confirmées par une source forte ou plusieurs sources indépendantes." };
  }
  if (evidence.length >= 2 && domains.size >= 2) {
    return { level: "medium", reason: "Plusieurs sources ont été consultées, mais leur autorité est limitée ou partielle." };
  }
  return { level: "medium", reason: "Une source exploitable a été trouvée, mais la vérification reste limitée." };
}

export function rankResults(results: WebSearchResult[], plan: ResearchPlan): WebSearchResult[] {
  for (const result of results) result.qualityScore = sourceQualityScore(result, plan);
  return [...results].sort((a, b) => (b.qualityScore ?? 0) - (a.qualityScore ?? 0));
}
