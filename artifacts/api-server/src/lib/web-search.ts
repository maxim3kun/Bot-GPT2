import { logger } from "./logger.js";
import { recordUsage } from "./bot-stats.js";
import { isExplicitResearchChartRequest } from "./research-chart-intent.js";
import { relevantPageText } from "../discord/ai-research-policy.js";

export interface WebSearchTable {
  caption: string;
  headers: string[];
  rows: string[][];
}

export interface WebSearchFailureDiagnostic {
  status?: number;
  code?: string;
}

export interface WebSearchOptions {
  verify?: boolean;
  onProviderError?: (diagnostic: WebSearchFailureDiagnostic) => void;
}

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
  content?: string;
  publishedAt?: string;
  tables?: WebSearchTable[];
  qualityScore?: number;
  duplicateOf?: string;
}

const SEARCH_TIMEOUT_MS = 8_000;
const PAGE_TIMEOUT_MS = 6_000;
const NEWS_FEED_TIMEOUT_MS = 6_000;
const MAX_RESULTS = 6;
const MAX_SEARCH_CANDIDATES = MAX_RESULTS * 2;
const MAX_NEWS_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const NEWS_RSS_FEEDS = [
  { name: "Le Monde", url: "https://www.lemonde.fr/rss/une.xml" },
  { name: "franceinfo", url: "https://www.francetvinfo.fr/titres.rss" },
  { name: "France 24", url: "https://www.france24.com/fr/rss" },
  { name: "20 Minutes", url: "https://www.20minutes.fr/feeds/rss-une.xml" },
];
// Keep the evidence compact enough for the LLM context window. The search
// result list remains available in full through the private sources button.
const MAX_PAGE_CHARS = 2_000;
const MAX_CONTEXT_CHARS = 9_000;

function decodeHtml(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16)));
}

function stripHtml(value: string): string {
  return decodeHtml(
    value
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );
}

function tagAttribute(tag: string, name: string): string | undefined {
  const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  const value = match?.[1] ?? match?.[2] ?? match?.[3];
  return value ? decodeHtml(value).trim() : undefined;
}

function extractPageDescriptions(html: string): string {
  const descriptions = new Set<string>();
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = match[0];
    const key = tagAttribute(tag, "name") ?? tagAttribute(tag, "property") ?? "";
    if (!/^(?:description|og:description|twitter:description)$/i.test(key)) continue;
    const content = tagAttribute(tag, "content")?.replace(/\s+/g, " ").trim();
    if (content && content.length >= 30) descriptions.add(content);
  }
  return [...descriptions].join("\n");
}

export function extractHtmlDataTables(html: string): WebSearchTable[] {
  const tables: WebSearchTable[] = [];
  for (const tableMatch of html.matchAll(/<table\b([^>]*)>([\s\S]*?)<\/table>/gi)) {
    if (/\b(?:role\s*=\s*["']presentation|aria-hidden\s*=\s*["']true|display\s*:\s*none)\b/i.test(tableMatch[1] ?? "")) continue;
    const body = tableMatch[2]!;
    const rowMatches = [...body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)];
    if (rowMatches.length < 3 || rowMatches.length > 21) continue;
    const parsedRows: string[][] = [];
    let hasHeader = false;
    let malformedSpan = false;
    for (const [rowIndex, rowMatch] of rowMatches.entries()) {
      const rowHtml = rowMatch[1]!;
      if (/<(?:th|td)\b[^>]*\b(?:rowspan|colspan)\s*=\s*["']?(?:[2-9]|\d{2,})/i.test(rowHtml)) {
        malformedSpan = true;
        break;
      }
      const cellMatches = [...rowHtml.matchAll(/<(th|td)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi)];
      if (cellMatches.length < 2 || cellMatches.length > 8) {
        malformedSpan = true;
        break;
      }
      if (rowIndex === 0) hasHeader = cellMatches.every((cell) => cell[1]!.toLowerCase() === "th");
      const cells = cellMatches.map((cell) => stripHtml(cell[3]!).replace(/\s+/g, " ").trim().slice(0, 120));
      if (cells.some((cell) => !cell || cell.includes("|"))) {
        malformedSpan = true;
        break;
      }
      if (parsedRows.length && cells.length !== parsedRows[0]!.length) {
        malformedSpan = true;
        break;
      }
      parsedRows.push(cells);
    }
    if (malformedSpan || !hasHeader || parsedRows.length < 3) continue;
    const headers = parsedRows[0]!;
    const rows = parsedRows.slice(1);
    if (!headers[0] || rows.some((row) => !row[0])) continue;
    const caption = stripHtml(body.match(/<caption\b[^>]*>([\s\S]*?)<\/caption>/i)?.[1] ?? "").slice(0, 180);
    const table: WebSearchTable = { caption, headers, rows };
    const serializedLength = [caption, headers, ...rows.flat()].join(" ").length;
    if (serializedLength > 5_000) continue;
    tables.push(table);
    if (tables.length >= 4) break;
  }
  return tables;
}

function isSafeUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

function parseResults(html: string): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  const linkPattern = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  for (const match of html.matchAll(linkPattern)) {
    const attributes = match[1];
    if (!/\bclass=['"][^'"]*\bresult-link\b[^'"]*['"]/i.test(attributes)) continue;
    const href = attributes.match(/\bhref=['"]([^'"]+)['"]/i)?.[1];
    if (!href) continue;
    let url = decodeHtml(href);
    if (url.startsWith("//")) url = `https:${url}`;
    try {
      const redirect = new URL(url);
      const destination = redirect.searchParams.get("uddg");
      if (destination) url = destination;
    } catch {
      continue;
    }
    if (!isSafeUrl(url)) continue;
    const afterLink = html.slice((match.index ?? 0) + match[0].length);
    const snippetMatch = afterLink.match(/<td[^>]*class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/i);
    results.push({
      title: stripHtml(match[2]),
      url,
      snippet: snippetMatch ? stripHtml(snippetMatch[1]) : "",
    });
    if (results.length >= MAX_RESULTS) break;
  }
  return results;
}

async function fetchText(url: string, timeoutMs: number): Promise<string> {
  const response = await fetch(url, {
    headers: {
      "User-Agent": "MaximeGPT/1.0 (Discord web research)",
      Accept: "text/html,application/xhtml+xml",
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

async function readPage(result: WebSearchResult, query: string): Promise<boolean> {
  try {
    const html = await fetchText(result.url, PAGE_TIMEOUT_MS);
    const main = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1]
      ?? html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1] ?? html;
    const text = stripHtml(main);
    const description = extractPageDescriptions(html).slice(0, 500);
    if (!text && !description) return false;
    if (isExplicitResearchChartRequest(query)) result.tables = extractHtmlDataTables(main);
    const contentBudget = Math.max(200, MAX_PAGE_CHARS - description.length - (text ? 1 : 0));
    const pageText = text ? relevantPageText(text, query, contentBudget) : "";
    result.content = [description, pageText].filter(Boolean).join("\n").slice(0, MAX_PAGE_CHARS);
    result.publishedAt = extractPublishedAt(html);
    return true;
  } catch (err) {
    logger.debug({ err, url: result.url }, "Web result page unavailable");
    return false;
  }
}

function normalizedQuery(query: string): string {
  return query
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[’']/g, " ");
}

function normalizeNewsText(value: string): string {
  return normalizedQuery(value).replace(/[’']/g, " ").replace(/\s+/g, " ").trim();
}

type ResearchTopic = "general" | "practical" | "comparison" | "statistics" | "current" | "game" | "health" | "legal" | "technology" | "science" | "travel" | "flight" | "jobs" | "football";

interface ResearchPlan {
  initialPages: number;
  maxPages: number;
  topic: ResearchTopic;
}

function getResearchPlan(query: string): ResearchPlan {
  const normalized = normalizedQuery(query);
  if (isExplicitResearchChartRequest(query)) return { initialPages: 4, maxPages: 6, topic: "statistics" };
  const explicitConflict = /\b(?:contradictoire?s?|contredisent|desaccord|verifie|recoupe|conflicting|disagree)\b/.test(normalized);
  const flight = /\b(?:flight status|flight number|track(?:ing)? (?:my )?flight|my flight|statut du vol|suivi du vol|mon vol|horaires? de vol|vol\s+(?:[a-z]{2,3}\s?\d{1,4}|n\s?\d)|vols?\s+(?:de|entre|vers|pour)|flights?\s+(?:from|between|to))\b/.test(normalized);
  const jobs = /\b(?:offres? d emploi|emploi|job search|job opening|job vacancy|vacanc(?:y|ies)|recruit(?:ment)?|hiring)\b/.test(normalized);
  const football = /\b(?:football|soccer|match(?:s)? de foot|match(?:s)? de football|resultat(?:s)? de foot|score(?:s)? de foot|fixtures?)\b/.test(normalized);
  const travel = /\b(?:visa|visas|passeport|passport|formalites? d entree|conditions? d entree|entry requirements|immigration requirements|fiche\s+(?:du\s+)?pays|infos?\s+pratiques?|informations?\s+pratiques?|guide\s+(?:de\s+)?voyage|travel\s+(?:guide|advice|information)|country\s+profile)\b/.test(normalized);
  const game = /\b(?:gta\s*(?:6|vi)|grand theft auto\s*(?:6|vi))\b/.test(normalized);
  const health = /\b(?:sante|sante|medical|medic(?:al|ine)|maladie|symptome|traitement|nutrition)\b/.test(normalized);
  const legal = /\b(?:juridique|legal|loi|droit|administration|impot|visa|passeport|demarche)\b/.test(normalized);
  const technology = /\b(?:code|coder|programm(?:e|ation)|logiciel|api|documentation|installer|bug|erreur|javascript|typescript|python|discord|application|appli|app|jeu|game|gaming|multijoueur|multiplayer)\b/.test(normalized);
  const science = /\b(?:etude|etudes|scientifique|science|recherche|universite|publication)\b/.test(normalized);
  const current = /\b(?:actualite?s?|aujourd'hui|dernier|recen(?:t|te)|prix|meteo|medical|politique|election|news|today|latest|current)\b/.test(normalized);
  const statistics = /\b(?:statistiques?|statistics|statistical|chiffres|nombre de morts|combien de morts|nombre de victimes|bilan humain|deces|victimes civiles|death toll|death count|number of deaths|how many people died|casualties|fatalities|reported deaths)\b/.test(normalized);
  const comparison = /\b(?:compar(?:e|aison)|versus|vs|difference|meilleur|recommand(?:e|ation)|avis|review|top|qui est le plus violent|who is more violent|which is more dangerous)\b/.test(normalized);
  const practical = /\b(?:comment|recette|faire|tutoriel|guide|utiliser|etapes?|how to|recipe|tutorial)\b/.test(normalized);
  const entityLookup = /\b(?:qu['’]est[- ]ce que|qu est ce que|c['’]est quoi|c est quoi|qui est|que signifie|what is|who is|who was|tell me about)\b/.test(normalized);

  if (flight) return { initialPages: 3, maxPages: 5, topic: "flight" };
  if (travel) return { initialPages: 3, maxPages: 5, topic: "travel" };
  if (jobs) return { initialPages: 3, maxPages: 5, topic: "jobs" };
  if (football) return { initialPages: 4, maxPages: 6, topic: "football" };
  if (current) return { initialPages: 4, maxPages: 6, topic: "current" };
  if (statistics) return { initialPages: 4, maxPages: 6, topic: "statistics" };
  if (explicitConflict) return { initialPages: 4, maxPages: 6, topic: "general" };
  if (game) return { initialPages: 3, maxPages: 5, topic: "game" };
  if (health) return { initialPages: 4, maxPages: 6, topic: "health" };
  if (legal) return { initialPages: 4, maxPages: 6, topic: "legal" };
  if (technology) return { initialPages: comparison ? 3 : 2, maxPages: 6, topic: "technology" };
  if (science) return { initialPages: 3, maxPages: 6, topic: "science" };
  if (comparison) return { initialPages: 3, maxPages: 6, topic: "comparison" };
  if (practical) return { initialPages: 2, maxPages: 4, topic: "practical" };
  if (entityLookup) return { initialPages: 3, maxPages: 5, topic: "general" };
  return { initialPages: 1, maxPages: 2, topic: "general" };
}

function extractPublishedAt(html: string): string | undefined {
  const candidates = [
    html.match(/<meta[^>]+(?:property|name)=["'](?:article:published_time|datepublished|date|pubdate)["'][^>]+content=["']([^"']+)/i)?.[1],
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:article:published_time|datepublished|date|pubdate)["']/i)?.[1],
    html.match(/<time[^>]+datetime=["']([^"']+)["']/i)?.[1],
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const date = new Date(candidate);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  return undefined;
}

function domainOf(result: WebSearchResult): string {
  try {
    return new URL(result.url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

function sourceQualityScore(result: WebSearchResult, plan: ResearchPlan): number {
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

function markDuplicateSources(results: WebSearchResult[]): void {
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

function hasConflictSignals(results: WebSearchResult[]): boolean {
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

function buildTargetedQuery(query: string, plan: ResearchPlan): string | undefined {
  if (/\bsite:/i.test(query)) return undefined;
  if (plan.topic === "travel") return `${query} official government immigration entry requirements`;
  if (plan.topic === "flight") return `${query} flight status schedule airline airport`;
  if (plan.topic === "legal") return `${query} site:gouv.fr`;
  if (plan.topic === "health") return `${query} site:who.int OR site:sante.gouv.fr`;
  if (plan.topic === "game") return `${query} site:rockstargames.com OR site:take2games.com`;
  if (plan.topic === "statistics") {
    const normalized = normalizedQuery(query);
    const french = /\b(?:combien|chiffres|morts?|deces|victimes?|bilan|entre|les|des)\b/.test(normalized);
    const deathCounts = /\b(?:morts?|deces|victimes?|death toll|death count|deaths|casualties|fatalities|killed)\b/.test(normalized);
    const supplement = deathCounts
      ? french
        ? "bilan des morts victimes civils combattants méthode périmètre période source"
        : "reported deaths casualties fatalities civilian combatant methodology scope period source"
      : french
        ? "statistiques méthode définition période source primaire"
        : "statistics methodology definition period primary source";
    return `${query} ${supplement}`;
  }
  if (plan.topic === "technology") {
    if (/\b(?:application|appli|app|jeu|game|gaming|multijoueur|multiplayer)\b/.test(normalizedQuery(query))) {
      return `${query} official app`;
    }
    return `${query} official documentation`;
  }
  if (plan.topic === "science") return `${query} scientific study`;
  // The original news query already expresses recency. Adding English
  // modifiers here can broaden a French request into unrelated international
  // stories, so leave current-news searches focused on what the user asked.
  if (plan.topic === "current") return undefined;
  return undefined;
}

function isGenericNewsLandingPage(result: WebSearchResult): boolean {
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

function isVerifiedRecentNewsArticle(result: WebSearchResult): boolean {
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

function researchConfidence(results: WebSearchResult[]): { level: "high" | "medium" | "low"; reason: string } {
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

async function fetchSearchResults(query: string, timeLimit?: "d" | "w" | "m"): Promise<WebSearchResult[]> {
  const endpoint = new URL("https://lite.duckduckgo.com/lite/");
  endpoint.searchParams.set("q", query);
  if (timeLimit) endpoint.searchParams.set("df", timeLimit);
  const html = await fetchText(endpoint.toString(), SEARCH_TIMEOUT_MS);
  // Free but rate-limit-prone: count successful DuckDuckGo queries.
  recordUsage("web-search");
  return parseResults(html);
}

function reportProviderError(error: unknown, options: WebSearchOptions): void {
  const failure = error as { status?: unknown; code?: unknown; message?: unknown; name?: unknown };
  const message = typeof failure?.message === "string" ? failure.message : "";
  const statusMatch = message.match(/\bHTTP\s+(\d{3})\b/i);
  const status = typeof failure?.status === "number"
    ? failure.status
    : statusMatch ? Number(statusMatch[1]) : undefined;
  const code = typeof failure?.code === "string"
    ? failure.code.slice(0, 60)
    : typeof failure?.name === "string" ? failure.name.slice(0, 60) : undefined;
  options.onProviderError?.({ status, code });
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

async function fetchLatestNewsFromFeeds(query: string): Promise<WebSearchResult[]> {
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

function canonicalUrl(value: string): string {
  try {
    const url = new URL(value);
    url.hash = "";
    return url.toString().replace(/\/$/, "");
  } catch {
    return value;
  }
}

function mergeResults(primary: WebSearchResult[], additional: WebSearchResult[]): WebSearchResult[] {
  const seen = new Set<string>();
  const merged: WebSearchResult[] = [];
  for (const result of [...primary, ...additional]) {
    const key = canonicalUrl(result.url);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(result);
  }
  return merged.slice(0, MAX_SEARCH_CANDIDATES);
}

function rankResults(results: WebSearchResult[], plan: ResearchPlan): WebSearchResult[] {
  for (const result of results) result.qualityScore = sourceQualityScore(result, plan);
  return [...results].sort((a, b) => (b.qualityScore ?? 0) - (a.qualityScore ?? 0));
}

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

export function formatSearchContext(results: WebSearchResult[]): string {
  if (results.length === 0) return "";
  let usedChars = 0;
  const sections: string[] = [];
  const confidence = researchConfidence(results);
  const orderedResults = results
    .filter((result) => !result.duplicateOf)
    .sort((a, b) => (b.qualityScore ?? 0) - (a.qualityScore ?? 0));

  sections.push(
    `Retrieval coverage (heuristics, NOT claim verification): ${confidence.level}. ${confidence.reason}`,
  );

  for (const result of orderedResults) {
    const page = result.content ? `\nPage text: ${result.content}` : "";
    const score = result.qualityScore ?? 0;
    const published = result.publishedAt ? `\nPublished: ${result.publishedAt}` : "";
    const section = `Retrieved page: ${result.title}\nURL: ${result.url}\nSource quality score: ${score}${published}\nSnippet: ${result.snippet}${page}`;
    const remaining = MAX_CONTEXT_CHARS - usedChars;
    if (remaining <= 0) break;
    sections.push(section.slice(0, remaining));
    usedChars += section.length;
  }

  return sections.join("\n\n");
}

const SOURCE_PANEL_LABELS: Record<string, { heading: string; pages: string; more: string; none: string }> = {
  en: { heading: "Sources consulted", pages: "pages", more: "more sources", none: "No distinct source is available." },
  fr: { heading: "Sources consultées", pages: "pages", more: "autres sources", none: "Aucune source distincte n’est disponible." },
  es: { heading: "Fuentes consultadas", pages: "páginas", more: "fuentes más", none: "No hay fuentes distintas disponibles." },
  de: { heading: "Verwendete Quellen", pages: "Seiten", more: "weitere Quellen", none: "Keine eigenständige Quelle verfügbar." },
  pt: { heading: "Fontes consultadas", pages: "páginas", more: "outras fontes", none: "Não há fontes distintas disponíveis." },
  it: { heading: "Fonti consultate", pages: "pagine", more: "altre fonti", none: "Nessuna fonte distinta disponibile." },
  ja: { heading: "参照した情報源", pages: "ページ", more: "件の追加ソース", none: "独立した情報源はありません。" },
  nl: { heading: "Geraadpleegde bronnen", pages: "pagina’s", more: "meer bronnen", none: "Er zijn geen afzonderlijke bronnen beschikbaar." },
  ru: { heading: "Использованные источники", pages: "страниц", more: "других источников", none: "Независимые источники недоступны." },
  pl: { heading: "Użyte źródła", pages: "strony", more: "więcej źródeł", none: "Brak odrębnych źródeł." },
  tr: { heading: "Kullanılan kaynaklar", pages: "sayfa", more: "diğer kaynak", none: "Ayrı bir kaynak bulunamadı." },
};

function sourcePanelText(value: string, limit: number): string {
  const compact = value
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/[`*_~|>]/g, "")
    .replace(/@/g, "@\u200b")
    .trim();
  return compact.length > limit ? `${compact.slice(0, limit - 1).trimEnd()}…` : compact;
}

function sourcePanelLinkTitle(value: string): string {
  return sourcePanelText(value, 100).replace(/[\[\]()]/g, "");
}

export function formatSearchSources(results: WebSearchResult[], language = "en"): string {
  const copy = SOURCE_PANEL_LABELS[language] ?? SOURCE_PANEL_LABELS.en!;
  const seen = new Set<string>();
  const grouped = new Map<string, WebSearchResult[]>();

  for (const result of results) {
    if (result.duplicateOf || !isSafeUrl(result.url)) continue;
    const key = canonicalUrl(result.url);
    if (seen.has(key)) continue;
    seen.add(key);
    const domain = domainOf(result);
    if (!domain) continue;
    const group = grouped.get(domain) ?? [];
    group.push(result);
    grouped.set(domain, group);
  }

  const count = [...grouped.values()].reduce((sum, group) => sum + group.length, 0);
  if (count === 0) return `🔎 **${copy.heading}**\n${copy.none}`;
  const sections = [`🔎 **${copy.heading} · ${count}**`];
  let shown = 0;
  const maxBodyLength = 1_780;

  for (const [domain, group] of grouped) {
    const groupLines = [`**${domain}${group.length > 1 ? ` · ${group.length} ${copy.pages}` : ""}**`];
    for (const result of group) {
      const title = sourcePanelLinkTitle(result.title) || domain;
      const date = result.publishedAt && Number.isFinite(Date.parse(result.publishedAt))
        ? new Intl.DateTimeFormat(language, { timeZone: "Europe/Paris", dateStyle: "medium" }).format(new Date(result.publishedAt))
        : "";
      const entry = `\n• [${title}](${result.url})${date ? ` · ${date}` : ""}`;
      const excerpt = sourcePanelText(result.content || result.snippet, 120);
      const excerptLine = excerpt ? `\n  _${excerpt}_` : "";
      const candidateGroup = [...groupLines, entry + excerptLine].join("\n");
      if ([...sections, candidateGroup].join("\n\n").length > maxBodyLength) break;
      groupLines.push(entry + excerptLine);
    }
    if (groupLines.length === 1) break;
    sections.push(groupLines.join("\n"));
    shown += groupLines.length - 1;
    if (groupLines.length - 1 < group.length) break;
  }

  const omitted = count - shown;
  if (omitted > 0) {
    const suffix = `… ${omitted} ${copy.more}`;
    return `${sections.join("\n\n")}\n\n${suffix}`;
  }
  return sections.join("\n\n");
}

export function formatLatestNewsAnswer(results: WebSearchResult[]): string {
  return results
    .filter((result) => !result.duplicateOf && isVerifiedRecentNewsArticle(result))
    .slice(0, 3)
    .map((result) => {
      const title = result.title.replace(/\s+/g, " ").trim();
      const snippet = result.snippet.replace(/\s+/g, " ").trim();
      return `• **${title}**${snippet ? ` — ${snippet}` : ""}`;
    })
    .join("\n");
}