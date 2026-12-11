import { asText, normalizePlace } from "./civic-data-shared.js";
import {
  CivicSourceError,
  type CivicFetch,
  type LegifranceArticle,
  type LegifranceCredentials,
  type LegifranceSearchResult,
} from "./civic-data-types.js";

let legifranceTokenCache: { token: string; expiresAt: number } | undefined;
let legifranceTokenRefresh: Promise<string> | undefined;

function decodeHtmlText(value: string): string {
  return value.replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li)>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, number: string) => String.fromCodePoint(Number(number)))
    .replace(/&#x([0-9a-f]+);/gi, (_, number: string) => String.fromCodePoint(Number.parseInt(number, 16)))
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function getLegifranceToken(
  credentials: LegifranceCredentials,
  fetcher: CivicFetch,
): Promise<string> {
  const now = Date.now();
  if (legifranceTokenCache && legifranceTokenCache.expiresAt > now + 30_000) return legifranceTokenCache.token;
  if (legifranceTokenRefresh) return legifranceTokenRefresh;
  legifranceTokenRefresh = (async () => {
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      refresh_token: credentials.refreshToken,
    });
    let response: Response;
    try {
      response = await fetcher("https://oauth.piste.gouv.fr/api/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body,
        signal: AbortSignal.timeout(12_000),
      });
    } catch {
      throw new CivicSourceError("The official Legifrance authentication service could not be reached.");
    }
    if (!response.ok) throw new CivicSourceError(`Legifrance authentication returned HTTP ${response.status}.`);
    const token = await response.json() as { access_token?: unknown; expires_in?: unknown; refresh_token?: unknown };
    if (typeof token.access_token !== "string" || !token.access_token) {
      throw new CivicSourceError("The official Legifrance authentication response did not include an access token.");
    }
    if (
      typeof token.refresh_token === "string"
      && token.refresh_token
      && token.refresh_token !== credentials.refreshToken
    ) {
      await credentials.persistRefreshToken?.(token.refresh_token);
    }
    const lifetime = typeof token.expires_in === "number" && token.expires_in > 0 ? token.expires_in : 300;
    legifranceTokenCache = { token: token.access_token, expiresAt: Date.now() + lifetime * 1_000 };
    return token.access_token;
  })().finally(() => {
    legifranceTokenRefresh = undefined;
  });
  return legifranceTokenRefresh;
}

async function callLegifrance<T>(
  path: string,
  payload: unknown,
  credentials: LegifranceCredentials,
  fetcher: CivicFetch,
): Promise<T> {
  const token = await getLegifranceToken(credentials, fetcher);
  let response: Response;
  try {
    response = await fetcher(`https://api.piste.gouv.fr/dila/legifrance/lf-engine-app/${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new CivicSourceError("The official Legifrance API could not be reached.");
  }
  if (!response.ok) throw new CivicSourceError(`The official Legifrance API returned HTTP ${response.status}.`);
  return response.json() as Promise<T>;
}

function buildLegifranceSearchPayload(query: string, typeChamp: "ALL" | "TITLE" = "ALL"): unknown {
  return {
    fond: "CODE_DATE",
    recherche: {
      champs: [{
        typeChamp,
        operateur: "ET",
        criteres: [{ valeur: query, typeRecherche: typeChamp === "TITLE" ? "EXACTE" : "TOUS_LES_MOTS_DANS_UN_CHAMP", operateur: "ET" }],
      }],
      operateur: "ET",
      pageNumber: 1,
      pageSize: 5,
      sort: "PERTINENCE",
      typePagination: "DEFAUT",
    },
  };
}

function toLegifranceDate(value: unknown): string | undefined {
  const text = asText(value);
  if (!text) return undefined;
  const numeric = Number(text);
  const date = Number.isFinite(numeric) && numeric > 10_000_000_000
    ? new Date(numeric)
    : /^\d{4}-\d{2}-\d{2}/.test(text) ? new Date(`${text.slice(0, 10)}T12:00:00Z`) : undefined;
  if (!date || Number.isNaN(date.getTime())) return undefined;
  return date.toISOString().slice(0, 10);
}

export async function getLegifranceArticle(
  articleNumber: string,
  codeName: string,
  credentials: LegifranceCredentials,
  fetcher: CivicFetch = fetch,
): Promise<LegifranceArticle> {
  const cleanNumber = articleNumber.trim().replace(/^article\s+/i, "");
  if (!/^[\p{L}\d][\p{L}\d.-]{0,24}$/u.test(cleanNumber)) {
    throw new CivicSourceError("The requested article number is not valid.", "unsupported");
  }
  const codeQuery = codeName.trim() || "Code civil";
  const codeId = normalizePlace(codeQuery) === "code civil"
    ? "LEGITEXT000006070721"
    : await (async () => {
      const result = await callLegifrance<{ results?: Array<Record<string, unknown>> }>(
        "search", buildLegifranceSearchPayload(codeQuery, "TITLE"), credentials, fetcher,
      );
      const candidates = Array.isArray(result.results) ? result.results : [];
      for (const candidate of candidates) {
        const titles = Array.isArray(candidate.titles) ? candidate.titles as Array<Record<string, unknown>> : [];
        const exact = titles.find((title) => normalizePlace(asText(title.title)) === normalizePlace(codeQuery));
        const id = asText(exact?.cid) || asText(exact?.id);
        if (/^LEGITEXT\d+$/.test(id)) return id;
      }
      throw new CivicSourceError(`No exact official code title matched "${codeQuery}".`, "unsupported");
    })();
  const response = await callLegifrance<{ article?: Record<string, unknown> }>(
    "consult/getArticleWithIdAndNum",
    { id: codeId, num: cleanNumber },
    credentials,
    fetcher,
  );
  const article = response.article;
  if (!article) throw new CivicSourceError(`Legifrance returned no article ${cleanNumber} for ${codeQuery}.`, "unsupported");
  const text = decodeHtmlText(asText(article.texte) || asText(article.texteHtml));
  if (!text) throw new CivicSourceError("Legifrance returned an article without readable text.");
  const id = asText(article.id) || asText(article.cid);
  const officialUrl = /^LEGIARTI\d+$/.test(id)
    ? `https://www.legifrance.gouv.fr/codes/article_lc/${encodeURIComponent(id)}`
    : `https://www.legifrance.gouv.fr/codes/texte_lc/${encodeURIComponent(codeId)}/`;
  return {
    codeTitle: asText(article.textTitles && Array.isArray(article.textTitles)
      ? (article.textTitles[0] as Record<string, unknown>)?.title
      : "") || codeQuery,
    articleNumber: asText(article.num) || cleanNumber,
    text,
    state: asText(article.etat) || "État non précisé",
    ...(toLegifranceDate(article.dateDebut) ? { versionStart: toLegifranceDate(article.dateDebut) } : {}),
    ...(toLegifranceDate(article.dateFin) ? { versionEnd: toLegifranceDate(article.dateFin) } : {}),
    officialUrl,
  };
}

export async function searchLegifrance(
  query: string,
  credentials: LegifranceCredentials,
  fetcher: CivicFetch = fetch,
): Promise<LegifranceSearchResult[]> {
  const response = await callLegifrance<{ results?: Array<Record<string, unknown>> }>(
    "search", buildLegifranceSearchPayload(query), credentials, fetcher,
  );
  const results = Array.isArray(response.results) ? response.results : [];
  return results.slice(0, 5).flatMap((row): LegifranceSearchResult[] => {
    const titles = Array.isArray(row.titles) ? row.titles as Array<Record<string, unknown>> : [];
    const text = decodeHtmlText(asText(row.text));
    const codeId = asText(titles[0]?.cid) || asText(titles[0]?.id) || asText(row.id);
    const articleId = asText(row.id);
    const officialUrl = /^LEGIARTI\d+$/.test(articleId)
      ? `https://www.legifrance.gouv.fr/codes/article_lc/${encodeURIComponent(articleId)}`
      : /^LEGITEXT\d+$/.test(codeId)
        ? `https://www.legifrance.gouv.fr/codes/texte_lc/${encodeURIComponent(codeId)}/`
        : undefined;
    const title = asText(titles[0]?.title) || asText(row.reference) || asText(row.num) || asText(row.nature);
    if (!title) return [];
    return [{
      title,
      ...(asText(row.etat) ? { state: asText(row.etat) } : {}),
      ...(toLegifranceDate(row.date) ? { date: toLegifranceDate(row.date) } : {}),
      ...(text ? { excerpt: text.slice(0, 1_000) } : {}),
      ...(officialUrl ? { officialUrl } : {}),
    }];
  });
}

export function resetLegifranceCaches(): void {
  legifranceTokenCache = undefined;
  legifranceTokenRefresh = undefined;
}
