import { logger } from "./logger.js";
import {
  MAX_NEWS_AGE_MS,
  MAX_RESULTS,
  NEWS_FEED_TIMEOUT_MS,
  NEWS_RSS_FEEDS,
  canonicalUrl,
  domainOf,
  isSafeUrl,
  normalizeNewsText,
  normalizedQuery,
  type WebSearchResult,
} from "./web-search-shared.js";
import { stripHtml } from "./web-search-html.js";
import { fetchText } from "./web-search-fetch.js";

export function isGenericNewsLandingPage(result: WebSearchResult): boolean {
  const hostname = domainOf(result);
  const title = normalizeNewsText(result.title);
  const pageDescription = normalizeNewsText(`${result.snippet} ${result.content ?? ""}`);
  let pathSegments: string[] = [];
  try {
    pathSegments = new URL(result.url).pathname.split("/").filter(Boolean);
  } catch {
    return true;
  }

  if (hostname === "news.google.com" || hostname.endsWith(".news.google.com")) return true;
  // A publisher home page or section page is never itself a news story. This
  // catches result cards such as "Le Monde.fr — 1er site d'information..."
  // even when DuckDuckGo does not label the title "Actualités en direct".
  if (pathSegments.length === 0) return true;

  const sectionNames = new Set([
    "actu", "actualite", "actualites", "news", "france", "international",
    "monde", "economie", "politique", "societe", "culture", "sport",
    "environnement", "technology", "tech", "world", "business", "live",
    "direct", "en-direct", "encontinu", "breaking-news", "latest",
  ]);
  const lastSegment = normalizedQuery(pathSegments.at(-1) ?? "").replace(/\.html?$/, "");
  if (pathSegments.length <= 2 && sectionNames.has(lastSegment)) return true;

  const genericNewsTitle =
    /\b(?:actualites?|news)\b/.test(title) &&
    /\b(?:en direct|en continu|du jour|temps reel|live|videos? et infos?)\b/.test(title);
  const genericLiveTitle = /^(?:en direct|live|direct|actualites? en continu)\b/.test(title);
  const publisherTagline =
    /\b(?:1er|premier)\s+site\s+d information\b/.test(pageDescription) ||
    /\bles articles du journal et toute l actualite en continu\b/.test(pageDescription) ||
    /\btoute l actualite en continu\s*:/.test(pageDescription) ||
    /\bsite d information\b/.test(pageDescription) && /\b(?:toute l actualite|infos? en france et dans le monde)\b/.test(pageDescription);

  return publisherTagline || genericNewsTitle || genericLiveTitle;
}

export function isVerifiedRecentNewsArticle(result: WebSearchResult): boolean {
  if ((!result.content?.trim() && !result.snippet.trim()) || isGenericNewsLandingPage(result)) return false;

  let pathSegments: string[];
  try {
    pathSegments = new URL(result.url).pathname.split("/").filter(Boolean);
  } catch {
    return false;
  }
  const lastSegment = normalizedQuery(pathSegments.at(-1) ?? "").replace(/\.html?$/, "");
  const articleLikePath =
    pathSegments.length >= 3 ||
    /[-_\d]/.test(lastSegment);
  if (!articleLikePath) return false;

  // When the publisher exposes a date, use it as a hard freshness check.
  // Some valid article pages omit publication metadata, so those may still
  // qualify when DuckDuckGo returned them from its past-week search.
  if (result.publishedAt) {
    const publishedAt = new Date(result.publishedAt).getTime();
    const ageMs = Date.now() - publishedAt;
    if (!Number.isFinite(publishedAt) || ageMs < 0 || ageMs > MAX_NEWS_AGE_MS) return false;
  }

  const title = result.title.replace(/\s+/g, " ").trim();
  return title.length >= 18 && !/^(?:actualites?|news|le monde\.fr|franceinfo|20 minutes)\s*[-|:]/i.test(title);
}

function extractXmlElement(xml: string, tag: string): string {
  const match = xml.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
  if (!match) return "";
  const cdata = match[1]!.trim().match(/^<!\[CDATA\[([\s\S]*)\]\]>$/i);
  return stripHtml(cdata ? cdata[1]! : match[1]!);
}

function parseNewsRss(xml: string): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  for (const item of xml.match(/<item\b[^>]*>[\s\S]*?<\/item>/gi) ?? []) {
    const title = extractXmlElement(item, "title");
    const url = extractXmlElement(item, "link");
    const snippet = extractXmlElement(item, "description");
    const dateValue =
      extractXmlElement(item, "pubDate") ||
      extractXmlElement(item, "published") ||
      extractXmlElement(item, "dc:date");
    const publishedAt = dateValue ? new Date(dateValue) : undefined;
    if (
      !title ||
      !isSafeUrl(url) ||
      !publishedAt ||
      Number.isNaN(publishedAt.getTime())
    ) continue;

    results.push({
      title,
      url,
      snippet,
      publishedAt: publishedAt.toISOString(),
    });
  }
  return results;
}

const NEWS_QUERY_STOP_WORDS = new Set([
  "actualite", "actualites", "derniere", "dernieres", "dernier", "derniers",
  "recent", "recente", "recents", "recentes", "news", "latest", "today",
  "current", "breaking", "aujourd", "hui", "jour", "infos", "info",
  "donne", "donnez", "dis", "dit", "moi", "tell", "give", "me", "the",
  "les", "des", "une", "un", "du", "de", "la", "le", "en", "dans",
  "france", "francais", "francaise", "monde", "international",
]);

function newsTopicTerms(query: string): string[] {
  return normalizeNewsText(query.replace(/<@!?\d+>/g, " "))
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(/\s+/)
    .filter((term) => term.length >= 4 && !NEWS_QUERY_STOP_WORDS.has(term));
}

export async function fetchLatestNewsFromFeeds(query: string): Promise<WebSearchResult[]> {
  const topicTerms = newsTopicTerms(query);
  const feedResults = await Promise.all(
    NEWS_RSS_FEEDS.map(async (feed) => {
      try {
        return parseNewsRss(await fetchText(feed.url, NEWS_FEED_TIMEOUT_MS));
      } catch (err) {
        logger.debug({ err, feed: feed.name }, "News RSS feed unavailable");
        return [];
      }
    }),
  );

  const seen = new Set<string>();
  return feedResults
    .flat()
    .filter(isVerifiedRecentNewsArticle)
    .filter((result) => {
      const key = canonicalUrl(result.url);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .filter((result) => {
      if (topicTerms.length === 0) return true;
      const content = normalizeNewsText(`${result.title} ${result.snippet}`);
      return topicTerms.some((term) => content.includes(term));
    })
    .sort((a, b) => new Date(b.publishedAt!).getTime() - new Date(a.publishedAt!).getTime())
    .slice(0, MAX_RESULTS);
}
