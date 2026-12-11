import { Unzip, UnzipInflate } from "fflate";

import { asText } from "./civic-data-shared.js";
import {
  CivicSourceError,
  type AssemblyVote,
  type AssemblyVoteSearch,
  type CivicFetch,
  type TimedValue,
} from "./civic-data-types.js";

export const ASSEMBLY_CATALOGUE_URL = "https://data.assemblee-nationale.fr/travaux-parlementaires/votes";

const ASSEMBLY_HOST = "https://data.assemblee-nationale.fr";
const ASSEMBLY_REFRESH_MS = 12 * 60 * 60 * 1_000;

const MAX_ARCHIVE_BYTES = 50 * 1024 * 1024;
const MAX_ARCHIVE_EXPANDED_BYTES = 300 * 1024 * 1024;
const MAX_ARCHIVE_ENTRY_BYTES = 2 * 1024 * 1024;
const MAX_UNZIP_PUSH_BYTES = 64 * 1024;

interface AssemblyVotesCache extends TimedValue<AssemblyVote[]> {
  sourceUrl: string;
}
let assemblyVotesCache: AssemblyVotesCache | undefined;
let assemblyVotesRefresh: Promise<AssemblyVotesCache> | undefined;

function asCount(value: unknown): number | undefined {
  const parsed = Number(asText(value));
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function extractAssemblyVote(document: unknown, defaultLegislature: string): AssemblyVote | undefined {
  if (!document || typeof document !== "object") return undefined;
  const root = document as Record<string, unknown>;
  const scrutin = (root.scrutin && typeof root.scrutin === "object" ? root.scrutin : root) as Record<string, unknown>;
  const uid = asText(scrutin.uid);
  const date = asText(scrutin.dateScrutin);
  const number = asText(scrutin.numero);
  const title = asText(scrutin.titre) || asText((scrutin.objet as Record<string, unknown> | undefined)?.libelle);
  if (!uid || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !number || !title) return undefined;
  const typeVote = scrutin.typeVote as Record<string, unknown> | undefined;
  const sort = scrutin.sort as Record<string, unknown> | undefined;
  const synthese = scrutin.syntheseVote as Record<string, unknown> | undefined;
  const decompte = synthese?.decompte as Record<string, unknown> | undefined;
  return {
    uid,
    number,
    legislature: asText(scrutin.legislature) || defaultLegislature,
    date,
    kind: asText(typeVote?.libelleTypeVote),
    title,
    result: asText(sort?.code) || asText(sort?.libelle),
    forCount: asCount(decompte?.pour),
    againstCount: asCount(decompte?.contre),
    abstentionCount: asCount(decompte?.abstentions),
  };
}

async function discoverAssemblyArchive(fetcher: CivicFetch): Promise<{ url: string; legislature: string }> {
  let response: Response;
  try {
    response = await fetcher(ASSEMBLY_CATALOGUE_URL, {
      headers: { accept: "text/html", "user-agent": "MaximeGPT civic information/1.0" },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new CivicSourceError("The official Assembly vote catalogue could not be reached.");
  }
  if (!response.ok) throw new CivicSourceError(`The official Assembly catalogue returned HTTP ${response.status}.`);
  if (new URL(response.url || ASSEMBLY_CATALOGUE_URL).hostname !== "data.assemblee-nationale.fr") {
    throw new CivicSourceError("The official Assembly catalogue redirected to an unexpected host.");
  }
  const html = await response.text();
  if (html.length > 2_000_000) throw new CivicSourceError("The official Assembly catalogue exceeded the response safety limit.");
  const matches = [...html.matchAll(/href=["']([^"']*\/static\/openData\/repository\/(\d+)\/loi\/scrutins\/Scrutins\.json\.zip)["']/gi)];
  const latest = matches
    .map((match) => ({ href: match[1]!, legislature: match[2]! }))
    .sort((a, b) => Number(b.legislature) - Number(a.legislature))[0];
  if (!latest || !/^\d{1,2}$/.test(latest.legislature)) {
    throw new CivicSourceError("The official Assembly catalogue did not list a current JSON vote archive.");
  }
  let url: URL;
  try {
    url = new URL(latest.href, ASSEMBLY_HOST);
  } catch {
    throw new CivicSourceError("The official Assembly catalogue contained an invalid archive link.");
  }
  if (url.hostname !== "data.assemblee-nationale.fr" || url.protocol !== "https:") {
    throw new CivicSourceError("The official Assembly catalogue contained an unexpected archive host.");
  }
  return { url: url.toString(), legislature: latest.legislature };
}

async function loadAssemblyVotes(fetcher: CivicFetch): Promise<AssemblyVotesCache> {
  const archive = await discoverAssemblyArchive(fetcher);
  let response: Response;
  try {
    response = await fetcher(archive.url, {
      headers: { accept: "application/zip", "user-agent": "MaximeGPT civic information/1.0" },
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    throw new CivicSourceError("The official Assembly vote archive could not be reached.");
  }
  if (!response.ok) throw new CivicSourceError(`The official Assembly archive returned HTTP ${response.status}.`);
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_ARCHIVE_BYTES) {
    throw new CivicSourceError("The official Assembly archive exceeded the download safety limit.");
  }
  if (!response.body) throw new CivicSourceError("The official Assembly archive has no readable response body.");

  const unzip = new Unzip();
  unzip.register(UnzipInflate);
  const votes: AssemblyVote[] = [];
  let expandedBytes = 0;
  let archiveError: Error | undefined;
  unzip.onfile = (file) => {
    if (!file.name.startsWith("json/") || !file.name.endsWith(".json")) return;
    if (typeof file.originalSize === "number" && file.originalSize > MAX_ARCHIVE_ENTRY_BYTES) return;
    const chunks: Uint8Array[] = [];
    let entryBytes = 0;
    file.ondata = (error, chunk, final) => {
      if (error) {
        archiveError = new CivicSourceError("An official Assembly vote record could not be decompressed.");
        return;
      }
      entryBytes += chunk.length;
      expandedBytes += chunk.length;
      if (entryBytes > MAX_ARCHIVE_ENTRY_BYTES || expandedBytes > MAX_ARCHIVE_EXPANDED_BYTES) {
        archiveError = new CivicSourceError("The official Assembly archive exceeded the decompression safety limit.");
        return;
      }
      chunks.push(chunk);
      if (!final) return;
      try {
        const document = JSON.parse(Buffer.concat(chunks.map((part) => Buffer.from(part)), entryBytes).toString("utf8"));
        const vote = extractAssemblyVote(document, archive.legislature);
        if (vote) votes.push(vote);
      } catch {
        archiveError = new CivicSourceError("An official Assembly vote record was malformed.");
      }
    };
    file.start();
  };

  const reader = response.body.getReader();
  let downloadedBytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      downloadedBytes += value.length;
      if (downloadedBytes > MAX_ARCHIVE_BYTES) {
        await reader.cancel();
        throw new CivicSourceError("The official Assembly archive exceeded the download safety limit.");
      }
      for (let offset = 0; offset < value.length; offset += MAX_UNZIP_PUSH_BYTES) {
        unzip.push(value.subarray(offset, Math.min(offset + MAX_UNZIP_PUSH_BYTES, value.length)), false);
        if (archiveError) throw archiveError;
      }
    }
    unzip.push(new Uint8Array(), true);
  } catch (error) {
    if (error instanceof CivicSourceError) throw error;
    throw new CivicSourceError("The official Assembly vote archive could not be read completely.");
  } finally {
    reader.releaseLock();
  }
  if (archiveError) throw archiveError;
  if (votes.length < 500) {
    throw new CivicSourceError("The official Assembly archive did not contain enough complete vote records.");
  }
  return {
    value: votes.sort((a, b) => b.date.localeCompare(a.date) || Number(b.number) - Number(a.number)),
    sourceUrl: archive.url,
    fetchedAt: Date.now(),
  };
}

async function refreshAssemblyVotes(fetcher: CivicFetch): Promise<AssemblyVotesCache> {
  if (assemblyVotesRefresh) return assemblyVotesRefresh;
  assemblyVotesRefresh = loadAssemblyVotes(fetcher)
    .then((loaded) => {
      assemblyVotesCache = loaded;
      return loaded;
    })
    .finally(() => {
      assemblyVotesRefresh = undefined;
    });
  return assemblyVotesRefresh;
}

function normalizeVoteSearch(value: string): string {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase()
    .replace(/[’']/g, " ").replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

const VOTE_SEARCH_STOP_WORDS = new Set([
  "a", "au", "aux", "avec", "de", "des", "du", "en", "et", "la", "le", "les", "l",
  "pour", "sur", "un", "une", "dans", "qui", "quoi", "vote", "votes", "scrutin", "scrutins",
  "assemblee", "nationale", "the", "a", "an", "and", "for", "in", "of", "on", "the", "to",
  "about", "what", "when", "how", "voted",
]);

const VOTE_SEARCH_SYNONYMS: Record<string, string[]> = {
  budget: ["budget", "finances", "financier"],
  impots: ["impots", "impot", "fiscalite", "taxe"],
  election: ["election", "elections", "electoral"],
  retraites: ["retraites", "retraite", "pension"],
};

export async function searchAssemblyVotes(
  query: string,
  fetcher: CivicFetch = fetch,
  now = Date.now(),
): Promise<AssemblyVoteSearch> {
  let stale = false;
  let records: AssemblyVote[];
  if (!assemblyVotesCache) {
    records = (await refreshAssemblyVotes(fetcher)).value;
  } else {
    records = assemblyVotesCache.value;
    if (now - assemblyVotesCache.fetchedAt >= ASSEMBLY_REFRESH_MS) {
      stale = true;
      void refreshAssemblyVotes(fetcher).catch(() => undefined);
    }
  }
  const normalizedQuery = normalizeVoteSearch(query);
  const terms = normalizedQuery.split(" ").filter((term) => term && !VOTE_SEARCH_STOP_WORDS.has(term));
  const filtered = terms.length
    ? records.filter((vote) => {
      const text = normalizeVoteSearch(`${vote.title} ${vote.result} ${vote.kind} ${vote.number} ${vote.date}`);
      return terms.every((term) => (VOTE_SEARCH_SYNONYMS[term] ?? [term]).some((variant) => text.includes(variant)));
    })
    : records;
  return {
    votes: filtered.slice(0, 5),
    sourceUrl: assemblyVotesCache?.sourceUrl ?? ASSEMBLY_CATALOGUE_URL,
    fetchedAt: assemblyVotesCache?.fetchedAt ?? now,
    stale,
  };
}

export async function prewarmAssemblyVoteIndex(fetcher: CivicFetch = fetch): Promise<void> {
  if (assemblyVotesCache && Date.now() - assemblyVotesCache.fetchedAt < ASSEMBLY_REFRESH_MS) return;
  await refreshAssemblyVotes(fetcher);
}

export function resetAssemblyVoteCaches(): void {
  assemblyVotesCache = undefined;
  assemblyVotesRefresh = undefined;
}
