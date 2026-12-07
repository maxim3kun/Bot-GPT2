import type { WebSearchResult } from "../lib/web-search.js";
import { splitAiAnswer } from "./ai-answer-format.js";
import { researchNotice } from "./ai-research-i18n.js";

export const RELEASE_CHRONOLOGY_GUIDANCE =
  "For scheduled release claims, compare the planned date with the current date and the source publication date. Once a planned date has passed, treat that statement as historical. If a newer official publisher source says a game is now available, report the current availability; do not call it a contradiction with the old schedule.";

export function isGtaPublisherSource(value: string): boolean {
  try {
    const host = new URL(value).hostname.toLowerCase().replace(/^www\./, "");
    return host === "rockstargames.com" || host.endsWith(".rockstargames.com") ||
      host === "take2games.com" || host.endsWith(".take2games.com");
  } catch {
    return false;
  }
}

export function verifiedCurrentGameOverviewAnswer(
  sources: WebSearchResult[],
  language: string,
  now = new Date(),
): { text: string; sources: WebSearchResult[] } | null {
  if (language !== "fr" && language !== "en") return null;
  const official = sources.filter((source) => isGtaPublisherSource(source.url));
  const availability = official
    .filter((source) => {
      const text = `${source.title}\n${source.snippet}\n${source.content ?? ""}`;
      const timestamp = source.publishedAt ? Date.parse(source.publishedAt) : Number.NaN;
      return /\b(?:grand theft auto\s*(?:vi|6)|gta\s*(?:vi|6))\b/i.test(text) &&
        /\b(?:now\s+available|available\s+worldwide|available\s+to\s+play)\b/i.test(text) &&
        !/\b(?:pre[- ]?order|wishlist|coming soon)\b/i.test(text) &&
        (!Number.isFinite(timestamp) || timestamp <= now.getTime());
    })
    .sort((left, right) => Date.parse(right.publishedAt ?? "") - Date.parse(left.publishedAt ?? ""));
  const current = availability[0];
  if (!current) return null;

  const currentText = `${current.title}\n${current.snippet}\n${current.content ?? ""}`;
  const platforms = [
    /\b(?:playstation\s*5|ps5)\b/i.test(currentText) ? "PlayStation 5" : "",
    /\bxbox\s+series\s+x(?:\s*\|\s*s|\s*\/\s*s|\s+s)?\b/i.test(currentText) ? "Xbox Series X|S" : "",
  ].filter(Boolean);
  const olderSchedule = official.find((source) => source !== current &&
    /\b(?:will\s+(?:now\s+)?release|set\s+to\s+launch|planned\s+(?:release|launch)|scheduled\s+to\s+(?:release|launch))\b/i
      .test(`${source.title}\n${source.snippet}\n${source.content ?? ""}`));
  const date = new Intl.DateTimeFormat(language === "fr" ? "fr-FR" : "en-GB", {
    timeZone: "Europe/Paris",
    dateStyle: "long",
  }).format(now);
  const platformText = platforms.length
    ? language === "fr" ? ` sur ${platforms.join(" et ")}` : ` on ${platforms.join(" and ")}`
    : "";
  const historicalNote = olderSchedule
    ? language === "fr"
      ? " Une ancienne annonce indiquait une date prévue; elle décrit le calendrier annoncé à l’époque, pas l’état actuel."
      : " An older announcement gave a planned date; it describes the schedule at the time, not the current status."
    : "";
  const text = language === "fr"
    ? `Au ${date}, les sources officielles consultées indiquent que GTA VI est disponible dans le monde entier${platformText}.${historicalNote}`
    : `As of ${date}, the official sources checked say GTA VI is available worldwide${platformText}.${historicalNote}`;
  const relevant = [current, ...(olderSchedule ? [olderSchedule] : [])];
  return { text, sources: relevant };
}

function normalized(text: string): string {
  return text.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
}

export function isOfficialTravelSource(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return false;
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    return host === "europa.eu" || host.endsWith(".europa.eu") ||
      host === "service-public.fr" || host.endsWith(".service-public.fr") ||
      host === "gc.ca" || host.endsWith(".gc.ca") ||
      /(?:^|\.)(?:gov|gouv|gob|go|govt)\.[a-z]{2,}$/.test(host);
  } catch {
    return false;
  }
}

export function relevantPageText(text: string, query: string, limit = 2_000): string {
  if (text.length <= limit) return text;
  const terms = [...new Set(query.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .match(/[\p{L}\p{N}]{4,}/gu) ?? [])].filter((term) => !/^(?:comment|quelle|quels|quelles|what|where|about|please|explique|pourquoi|cherche|reponse|sources)$/.test(term)).slice(0, 16);
  let bestAt = 0, bestScore = 0;
  for (let at = 0; at < Math.min(text.length, 250_000); at += 500) {
    const window = text.slice(at, at + limit).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    const score = terms.reduce((sum, term) => sum + (window.includes(term) ? 1 : 0), 0);
    if (score > bestScore) { bestScore = score; bestAt = at; }
  }
  // Start at a sentence boundary where possible, not midway through a negation.
  if (bestAt > 0) {
    const preceding = text.slice(Math.max(0, bestAt - 400), bestAt);
    const boundaries = [...preceding.matchAll(/[.!?]\s+/g)];
    const boundary = boundaries.at(-1);
    if (boundary?.index !== undefined) bestAt = Math.max(0, bestAt - 400) + boundary.index + boundary[0].length;
  }
  return text.slice(bestAt, bestAt + limit);
}

export function prepareEvidence(results: WebSearchResult[], now = Date.now(), query = ""): WebSearchResult[] {
  const urls = new Set<string>(), texts = new Set<string>();
  let remaining = 6_000;
  const accepted: WebSearchResult[] = [];
  for (const result of [...results].sort((a, b) => (b.qualityScore ?? 0) - (a.qualityScore ?? 0))) {
    if (result.duplicateOf || (!result.content || result.content.trim().length < 100) && !result.tables?.length) continue;
    let url: URL;
    try { url = new URL(result.url); } catch { continue; }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) continue;
    if (result.publishedAt && (!Number.isFinite(Date.parse(result.publishedAt)) || Date.parse(result.publishedAt) > now + 86_400_000)) continue;
    const canonical = new URL(url);
    canonical.hash = "";
    for (const key of [...canonical.searchParams.keys()]) if (/^utm_|^(?:fbclid|gclid)$/i.test(key)) canonical.searchParams.delete(key);
    const fingerprint = normalized([
      result.content ?? "",
      ...(result.tables ?? []).flatMap((table) => [table.caption, ...table.headers, ...table.rows.flat()]),
    ].join(" "));
    if (urls.has(canonical.href) || texts.has(fingerprint)) continue;
    if (/^(?:access denied|just a moment|verify (?:you are|you're) human|enable javascript|checking your browser)/i.test(result.content?.trim() ?? "")) continue;
    if (remaining < 100) break;
    const tables: NonNullable<WebSearchResult["tables"]> = [];
    const tableLines: string[] = [];
    let tableLength = 0;
    const tableBudget = Math.min(1_200, Math.max(0, remaining - 150));
    for (const table of result.tables ?? []) {
      const serialized = [
        table.caption ? `Source table: ${table.caption}` : "Source table",
        table.headers.join(" | "),
        ...table.rows.map((row) => row.join(" | ")),
      ].join("\n");
      if (tableLength + serialized.length > tableBudget) break;
      tables.push(table);
      tableLines.push(serialized);
      tableLength += serialized.length + 1;
    }
    const tableEvidence = tableLines.join("\n\n");
    const proseBudget = Math.max(100, Math.min(1_000, remaining - tableEvidence.length));
    const relevantText = result.content
      ? relevantPageText(result.content, query, proseBudget)
      : "";
    const content = [relevantText, tableEvidence].filter(Boolean).join("\n");
    if (content.trim().length < 100) continue;
    accepted.push({
      ...result,
      title: result.title.slice(0, 180),
      snippet: result.snippet.slice(0, 160),
      content,
      tables,
    });
    urls.add(canonical.href); texts.add(fingerprint);
    remaining -= content.length;
    if (accepted.length >= 6) break;
  }
  return accepted;
}

export function draftSegments(draft: string): string[] {
  return draft.split(/\n\s*\n/).flatMap((part) => splitAiAnswer(part, 900)).filter(Boolean).slice(0, 32);
}

export type ReviewStatus = "supported" | "partial" | "conflicting" | "insufficient";
export interface ValidatedReview {
  status: ReviewStatus; text: string; sources: WebSearchResult[];
  audited?: boolean;
}

export function verificationUnavailable(language: string, _correction = false): string {
  return researchNotice(language, "unavailable");
}

function normalizeDeterministicFact(value: string): string {
  return value.normalize("NFKC").replace(/\*\*/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}

export function validateEvidenceReview(
  raw: string,
  segments: string[],
  sources: WebSearchResult[],
  language: string,
  correction = false,
  deterministicFacts: string[] = [],
): ValidatedReview {
  const data: unknown = JSON.parse(raw);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid evidence review");
  const review = data as Record<string, unknown>;
  if (!["supported", "partial", "conflicting", "insufficient"].includes(String(review.status)) || !Array.isArray(review.supported)) throw new Error("Invalid review status");
  if (review.status === "insufficient") return { status: "insufficient", text: verificationUnavailable(language, correction), sources: [] };
  const approved = new Set<number>(), used = new Set<number>();
  for (const entry of review.supported.slice(0, 32)) {
    if (!entry || typeof entry !== "object") continue;
    const { segment, citations: rawCitations, facts: rawFacts } = entry as {
      segment?: unknown; citations?: unknown; facts?: unknown;
    };
    const citations = rawCitations === undefined ? [] : rawCitations;
    const facts = rawFacts === undefined ? [] : rawFacts;
    if (!Number.isInteger(segment) || typeof segment !== "number" || segment < 1 || segment > segments.length ||
        !Array.isArray(citations) || citations.length > 6 || !Array.isArray(facts) || facts.length > 6) continue;
    const valid: number[] = [];
    let failed = false;
    for (const citation of citations) {
      if (!citation || typeof citation !== "object") { failed = true; break; }
      const { source, quote } = citation as { source?: unknown; quote?: unknown };
      if (!Number.isInteger(source) || typeof source !== "number" || source < 1 || source > sources.length ||
          typeof quote !== "string" || normalized(quote).length < 20 || quote.length > 500 ||
          !normalized(sources[source - 1]!.content ?? "").includes(normalized(quote))) { failed = true; break; }
      valid.push(source - 1);
    }
    const text = segments[segment - 1]!;
    const verifiedFacts: number[] = [];
    const normalizedText = normalizeDeterministicFact(text);
    for (const factId of facts) {
      if (!Number.isInteger(factId) || typeof factId !== "number" || factId < 1 ||
          factId > deterministicFacts.length ||
          !normalizedText.includes(normalizeDeterministicFact(deterministicFacts[factId - 1]!))) {
        failed = true;
        break;
      }
      verifiedFacts.push(factId - 1);
    }
    if (failed || (!valid.length && !verifiedFacts.length)) continue;
    // Never let a model add an apology/agreement for an error not actually confirmed.
    if (correction && review.previousError !== "confirmed" &&
        /tu as raison|vous avez raison|you(?:'re| are) right|je me suis tromp|mon erreur|i was wrong|my mistake/i.test(text)) continue;
    const urls = text.match(/https?:\/\/[^\s)>\]]+/g) ?? [];
    if (urls.some((url) => !sources.some((item) => item.url === url))) continue;
    approved.add(segment - 1);
    for (const id of valid) used.add(id);
  }
  if (!approved.size) return { status: "insufficient", text: verificationUnavailable(language, correction), sources: [] };
  let status: ReviewStatus = review.status as ReviewStatus;
  if (status === "supported" && approved.size < segments.length) status = "partial";
  if (status === "conflicting" && new Set([...used].map((id) => new URL(sources[id]!.url).hostname.replace(/^www\./, ""))).size < 2) {
    return { status: "insufficient", text: verificationUnavailable(language, correction), sources: [] };
  }
  let prefix = "";
  if (correction) {
    prefix = researchNotice(language, review.previousError === "confirmed" ? "confirmed" : "unconfirmed") + "\n\n";
  }
  if (status !== "supported") prefix += researchNotice(language, status === "conflicting" ? "conflicting" : "partial") + "\n\n";
  return {
    status, text: prefix + [...approved].sort((a, b) => a - b).map((id) => segments[id]).join("\n\n"),
    sources: [...used].sort((a, b) => a - b).map((id) => sources[id]!),
  };
}
