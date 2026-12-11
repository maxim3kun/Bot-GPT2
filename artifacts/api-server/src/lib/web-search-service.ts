import { logger } from "./logger.js";
import type { WebSearchOptions, WebSearchResult } from "./web-search-shared.js";
import { buildTargetedQuery, getResearchPlan } from "./web-search-plan.js";
import {
  hasConflictSignals,
  markDuplicateSources,
  rankResults,
  sourceQualityScore,
} from "./web-search-quality.js";
import {
  fetchSearchResults,
  mergeResults,
  readPage,
  reportProviderError,
} from "./web-search-fetch.js";
import {
  fetchLatestNewsFromFeeds,
  isGenericNewsLandingPage,
  isVerifiedRecentNewsArticle,
} from "./web-search-news.js";

export async function searchWeb(query: string, options: WebSearchOptions = {}): Promise<WebSearchResult[]> {
  const trimmed = query
    .trim()
    .replace(/^(?:recherche|cherche)\s+(?:sur\s+internet|sur\s+le\s+net|en\s+ligne)\s*/i, "")
    .replace(/^(?:search|look\s+up)\s+(?:the\s+)?(?:internet|online)\s*/i, "")
    .trim()
    .slice(0, 300);
  if (!trimmed) return [];

  try {
    const plan = getResearchPlan(trimmed);
    if (options.verify) { plan.initialPages = Math.max(3, plan.initialPages); plan.maxPages = 6; }
    const timeLimit = plan.topic === "current" || plan.topic === "football" ? "w"
      : plan.topic === "jobs" ? "m" : undefined;
    let results = await fetchSearchResults(trimmed, timeLimit);
    if (plan.topic === "current") {
      results = results.filter((result) => !isGenericNewsLandingPage(result));
    }
    const targetedQuery = buildTargetedQuery(trimmed, plan);
    let ranked = rankResults(results, plan);

    // If the first search does not surface a trustworthy source, make one
    // focused follow-up search before spending the page-reading budget.
    if (targetedQuery && (ranked[0]?.qualityScore ?? 0) < 10) {
      let targetedResults = await fetchSearchResults(targetedQuery).catch((error) => {
        reportProviderError(error, options);
        return [];
      });
      if (plan.topic === "current") {
        targetedResults = targetedResults.filter((result) => !isGenericNewsLandingPage(result));
      }
      results = mergeResults(results, targetedResults);
      ranked = rankResults(results, plan);
    }

    const consulted = new Set<WebSearchResult>();

    async function readCandidates(candidates: WebSearchResult[]): Promise<void> {
      await Promise.all(
        candidates.map(async (result) => {
          consulted.add(result);
          await readPage(result, trimmed);
        }),
      );
    }

    await readCandidates(ranked.slice(0, plan.initialPages));

    // A page that is blocked or empty should not consume the whole research
    // budget. Fill missing evidence before deciding whether more cross-checking
    // is needed.
    const unread = ranked.filter((result) => !consulted.has(result));
    const usableCount = [...consulted].filter((result) => result.content).length;
    if (usableCount < plan.initialPages && unread.length > 0) {
      await readCandidates(unread.slice(0, plan.initialPages - usableCount));
    }

    // Five or six pages are reserved for genuine uncertainty: the first
    // sources contain conflict signals or the requested evidence is still too
    // thin. Ordinary questions therefore remain fast and low-noise.
    markDuplicateSources([...consulted]);
    for (const result of consulted) result.qualityScore = sourceQualityScore(result, plan);
    const needsMoreEvidence = hasConflictSignals([...consulted]) ||
      [...consulted].filter((result) => result.content).length < Math.min(2, plan.initialPages);
    if (needsMoreEvidence && consulted.size < plan.maxPages) {
      const remaining = ranked.filter((result) => !consulted.has(result));
      await readCandidates(remaining.slice(0, plan.maxPages - consulted.size));
    }

    markDuplicateSources([...consulted]);
    for (const result of consulted) result.qualityScore = sourceQualityScore(result, plan);
    const visibleResults = results
      .filter((result) => consulted.has(result))
      .filter((result) => plan.topic !== "current" || !isGenericNewsLandingPage(result))
      .sort((a, b) => (b.qualityScore ?? 0) - (a.qualityScore ?? 0));
    if (
      plan.topic === "current" &&
      !visibleResults.some((result) => !result.duplicateOf && isVerifiedRecentNewsArticle(result))
    ) {
      const feedResults = await fetchLatestNewsFromFeeds(trimmed);
      if (feedResults.length > 0) {
        logger.info({ count: feedResults.length }, "Latest news loaded from publisher feeds");
        return feedResults;
      }
    }
    return visibleResults;
  } catch (err) {
    reportProviderError(err, options);
    logger.warn({ err, queryLength: trimmed.length }, "Web search failed");
    if (getResearchPlan(trimmed).topic === "current") {
      return fetchLatestNewsFromFeeds(trimmed);
    }
    return [];
  }
}
