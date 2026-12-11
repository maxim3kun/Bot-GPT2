import {
  MAX_CONTEXT_CHARS,
  canonicalUrl,
  domainOf,
  isSafeUrl,
  type WebSearchResult,
} from "./web-search-shared.js";
import { researchConfidence } from "./web-search-quality.js";
import { isVerifiedRecentNewsArticle } from "./web-search-news.js";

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
