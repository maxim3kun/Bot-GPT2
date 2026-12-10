import { logger } from "../lib/logger";

// ── Auto-pick logic ───────────────────────────────────────────────────────────

/**
 * When the query has 2+ words (artist + title), try to auto-pick the best
 * candidate by scoring artist and track matches. Returns the best candidate
 * if the score is high enough, otherwise null (→ show picker).
 */
export function tryAutoPick(query: string, candidates: LrclibResult[]): LrclibResult | null {
  const words = query.trim().split(/\s+/);
  if (words.length < 2 || candidates.length <= 1) return null;

  const norm = (s: string) =>
    s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");

  const artistGuess = norm(words[0]!);
  const titleGuess  = norm(words.slice(1).join(" "));
  const fullGuess   = norm(query);

  let bestScore = 0;
  let bestCandidate: LrclibResult | null = null;

  for (const c of candidates) {
    const ca = norm(c.artistName);
    const ct = norm(c.trackName);
    let score = 0;

    // Artist match
    if (ca === artistGuess || ca.startsWith(artistGuess) || artistGuess.startsWith(ca)) score += 3;
    else if (ca.includes(artistGuess) || artistGuess.includes(ca)) score += 2;

    // Title match
    if (ct === titleGuess || ct.startsWith(titleGuess) || titleGuess.startsWith(ct)) score += 3;
    else if (ct.includes(titleGuess) || titleGuess.includes(ct)) score += 2;

    // Full query match bonus
    if ((ca + ct).includes(fullGuess) || fullGuess.includes(ca + ct.slice(0, 4))) score += 1;

    if (score > bestScore) { bestScore = score; bestCandidate = c; }
  }

  // Only auto-pick if the match is confident (score ≥ 4 means both artist and title matched)
  return bestScore >= 4 ? bestCandidate : null;
}

// ── LRC parser ────────────────────────────────────────────────────────────────

export interface LrcLine {
  time: number;
  text: string;
}

export function parseLrc(lrc: string): LrcLine[] {
  const lines: LrcLine[] = [];
  for (const raw of lrc.split("\n")) {
    const m = raw.match(/\[(\d{2}):(\d{2})\.(\d{2,3})\](.*)/);
    if (!m) continue;
    const time = parseInt(m[1]!, 10) * 60 + parseInt(m[2]!, 10) + parseInt(m[3]!.padEnd(3, "0"), 10) / 1000;
    const text = m[4]!.trim();
    if (text) lines.push({ time, text });
  }
  return lines.sort((a, b) => a.time - b.time);
}

// ── lrclib.net ────────────────────────────────────────────────────────────────

export interface LrclibResult {
  trackName: string;
  artistName: string;
  syncedLyrics: string | null;
  plainLyrics?: string | null;
  duration?: number;
}

export async function lrclibFetch(params: Record<string, string>): Promise<LrclibResult[]> {
  const resp = await fetch(`https://lrclib.net/api/search?${new URLSearchParams(params)}`, {
    signal: AbortSignal.timeout(20000),
    headers: { "User-Agent": "DiscordBot/1.0" },
  });
  if (!resp.ok) return [];
  return resp.json() as Promise<LrclibResult[]>;
}

export async function searchLrcLib(query: string): Promise<{ lines: LrcLine[]; title: string; artist: string; duration: number } | null> {
  const words = query.trim().split(/\s+/);
  const strategies: Record<string, string>[] = [
    { q: query },
    ...(words.length > 1 ? [{ artist_name: words[0]!, track_name: words.slice(1).join(" ") }] : []),
    ...(words.length > 1 ? [{ track_name: words.slice(1).join(" ") }] : []),
    ...(words.length > 1 ? [{ q: words.slice(1).join(" ") }] : []),
  ];
  for (const params of strategies) {
    try {
      const results = await lrclibFetch(params);
      const hit = results.find(r => r.syncedLyrics && r.syncedLyrics.trim().length > 0);
      if (!hit?.syncedLyrics) continue;
      const lines = parseLrc(hit.syncedLyrics);
      if (lines.length === 0) continue;
      return { lines, title: hit.trackName, artist: hit.artistName, duration: hit.duration ?? 0 };
    } catch (err) {
      logger.warn({ err, params }, "lrclib strategy failed");
    }
  }
  return null;
}

// ── Deduplication ─────────────────────────────────────────────────────────────

/**
 * Dedup key for lrclib results.
 * Strips ALL parentheticals and dash-suffixes from the title so variations like
 *   "Est-ce que tu m'aimes? (Pilule bleue)"
 *   "Est-ce que tu m'aimes ? (Pilule bleue) - Song, GIMS"
 * both collapse to the same key.
 */
function lrclibDedupKey(trackName: string, artistName: string): string {
  const core = trackName
    .replace(/\s*[\(\[][^)\]]*[\)\]]/g, "")  // strip ALL (…) […] groups
    .replace(/\s*-\s+.*$/g, "")              // strip everything after " - "
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

  // Normalize artist: first credited artist only, strip "maître"
  const artist = artistName
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/ma[i]?tre\s*/g, "")
    .replace(/\s*[,;&×x]\s*.*/i, "")
    .replace(/\s*feat\.?\s+.*/i, "")
    .replace(/[^a-z0-9]/g, "");

  return `${core}::${artist}`;
}

/**
 * Returns a clean display title for the picker.
 * Keeps feat/remix/live tags (useful to distinguish versions) but strips
 * pure album/edition tags like "(Pilule bleue)" or "- Song, GIMS".
 */
const KEEP_TAG = /\b(feat|ft\.?|featuring|avec|remix|live|acoustic|version|cover|radio edit|extended)\b/i;
export function cleanDisplayTitle(trackName: string): string {
  return trackName
    .replace(/\s*[\(\[][^)\]]*[\)\]]/g, (m) => KEEP_TAG.test(m) ? m : "")
    .replace(/\s*-\s+(?!\s*(feat|ft\.?|featuring))[^-]*$/i, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function deduplicateCandidates(candidates: LrclibResult[]): LrclibResult[] {
  const seen = new Set<string>();
  return candidates.filter(r => {
    const key = lrclibDedupKey(r.trackName, r.artistName);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Returns true when the track name contains a version/remix indicator
 * (parenthetical or dash suffix) that is NOT a feat./collaboration marker.
 * e.g. "Song (Pilule bleue)" → true, "Song (feat. X)" → false, "Song" → false
 */
export function isVersionedTrack(trackName: string): boolean {
  // Strip feat/ft/avec/with/prod parentheticals — those are collaborations, not versions
  const stripped = trackName
    .replace(/\s*[\(\[][^)\]]*(feat|ft\.?|avec|with|prod)[^)\]]*[\)\]]/gi, "")
    .trim();
  return /[\(\[]/.test(stripped) || /\s+-\s+/.test(stripped);
}

/** Sort candidates: clean originals first, versioned (remix/live/…) last */
export function sortCandidatesByOriginality(candidates: LrclibResult[]): LrclibResult[] {
  return [...candidates].sort((a, b) => {
    const aV = isVersionedTrack(a.trackName) ? 1 : 0;
    const bV = isVersionedTrack(b.trackName) ? 1 : 0;
    return aV - bV;
  });
}

/**
 * Remove remix/karaoke/instrumental/cover/nightcore variants when at least one
 * clean original exists. If ALL candidates are versioned, return them as-is.
 */
const HARD_REMIX_PATTERN = /\b(remix|karaoke\s*version|karaoke\s*track|instrumental|nightcore|slowed|reverb|mashup|sped[\s-]up|lofi|lo[\s-]fi|8d\s*audio|bass[\s-]boosted|extended\s*mix|club\s*mix|vip\s*mix|cover)\b/i;

export function filterRemixCandidates(candidates: LrclibResult[]): LrclibResult[] {
  const originals = candidates.filter(c => !HARD_REMIX_PATTERN.test(c.trackName));
  return originals.length > 0 ? originals : candidates;
}

/** Return only the primary (first-credited) artist, normalised. */
function primaryArtistNorm(artistName: string): string {
  return artistName
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/ma[i]?tre\s*/g, "")      // strip "maître "
    .replace(/\s*[,;&×x+]\s*.*/i, "")  // first artist before comma/&/×
    .replace(/\s*feat\.?\s+.*/i, "")   // first artist before feat.
    .replace(/[^a-z0-9]/g, "");
}

/**
 * When the query matches an artist name, sort so songs where the query term
 * appears in the PRIMARY artist slot come before songs where it only appears
 * as a featured guest (e.g. "Arhbo" by Ozuna feat. GIMS moves to the end).
 */
export function sortByPrimaryArtistRelevance(candidates: LrclibResult[], query: string): LrclibResult[] {
  const qNorm = query
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/ma[i]?tre\s*/g, "")
    .replace(/[^a-z0-9 ]/g, "")
    .trim();

  if (qNorm.length < 2) return candidates;

  return [...candidates].sort((a, b) => {
    const aPrimary = primaryArtistNorm(a.artistName).includes(qNorm.replace(/\s+/g, "")) ? 0 : 1;
    const bPrimary = primaryArtistNorm(b.artistName).includes(qNorm.replace(/\s+/g, "")) ? 0 : 1;
    if (aPrimary !== bPrimary) return aPrimary - bPrimary;
    // Secondary: non-versioned before versioned
    return (isVersionedTrack(a.trackName) ? 1 : 0) - (isVersionedTrack(b.trackName) ? 1 : 0);
  });
}

async function searchLrcLibMultiple(query: string, limit = 20): Promise<LrclibResult[]> {
  // Fire both strategies in parallel to reduce latency
  const words = query.trim().split(/\s+/);
  const [byQ, byArtist] = await Promise.allSettled([
    lrclibFetch({ q: query }),
    words.length > 1
      ? lrclibFetch({ artist_name: words[0]!, track_name: words.slice(1).join(" ") })
      : Promise.resolve([] as LrclibResult[]),
  ]);

  const combined: LrclibResult[] = [
    ...(byQ.status === "fulfilled" ? byQ.value : []),
    ...(byArtist.status === "fulfilled" ? byArtist.value : []),
  ];

  // First pass: exact-key dedup
  const seen = new Set<string>();
  const out: LrclibResult[] = [];
  for (const r of combined) {
    if (!r.syncedLyrics || r.syncedLyrics.trim().length === 0) continue;
    const key = `${r.artistName.toLowerCase()}::${r.trackName.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
    if (out.length >= limit) break;
  }
  return out;
}

// ── Genius search (additional song candidates) ────────────────────────────────

export interface GeniusHit {
  trackName: string;
  artistName: string;
}

async function searchITunes(query: string): Promise<GeniusHit[]> {
  try {
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=song&limit=10`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!resp.ok) return [];
    const data = await resp.json() as { results?: Array<{ trackName?: string; artistName?: string }> };
    return (data.results ?? [])
      .map(r => ({ trackName: r.trackName ?? "", artistName: r.artistName ?? "" }))
      .filter(r => r.trackName && r.artistName);
  } catch (err) {
    logger.warn({ err }, "iTunes search failed");
    return [];
  }
}

async function searchDeezer(query: string): Promise<GeniusHit[]> {
  try {
    const url = `https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=10`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!resp.ok) return [];
    const data = await resp.json() as { data?: Array<{ title?: string; artist?: { name?: string } }> };
    return (data.data ?? [])
      .map(r => ({ trackName: r.title ?? "", artistName: r.artist?.name ?? "" }))
      .filter(r => r.trackName && r.artistName);
  } catch (err) {
    logger.warn({ err }, "Deezer search failed");
    return [];
  }
}

/** Search iTunes + Deezer in parallel for song suggestions (replaces Genius which is geo-blocked) */
async function searchSongSuggestions(query: string): Promise<GeniusHit[]> {
  const [itunesRes, deezerRes] = await Promise.allSettled([
    searchITunes(query),
    searchDeezer(query),
  ]);

  const seen = new Set<string>();
  const out: GeniusHit[] = [];

  for (const r of [itunesRes, deezerRes]) {
    if (r.status !== "fulfilled") continue;
    for (const hit of r.value) {
      const key = normalizeSuggestionKey(hit.trackName, hit.artistName);
      if (!seen.has(key)) { seen.add(key); out.push(hit); }
    }
  }

  return out.slice(0, 10);
}

/** Normalize a track+artist pair to a dedup key — collapses subtitle/punctuation/artist-name variants */
function normalizeSuggestionKey(trackName: string, artistName: string): string {
  const track = trackName
    .replace(/\s*[\(\[][^)\]]*[\)\]]/g, "")   // strip (subtitle) [subtitle]
    .replace(/\s*-\s+.+$/, "")                // strip "- subtitle" at end
    .toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")   // strip accents
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 30);                             // first 30 chars enough for a unique key

  const artist = artistName
    .toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/ma[îi]?tre\s*/g, "")            // "maître " / "maitre " → strip
    .replace(/\s*[,;&×x+]\s*.*/i, "")         // first credited artist only
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 20);

  return `${track}::${artist}`;
}

interface CandidateSearchResult {
  synced: LrclibResult[];
  geniusHits: GeniusHit[];
}

/** Search lrclib enhanced with Genius suggestions for broader coverage */
export async function searchCandidates(query: string): Promise<CandidateSearchResult> {
  const MAX_TOTAL = 20;

  const [lrclibBase, geniusResult] = await Promise.allSettled([
    searchLrcLibMultiple(query, MAX_TOTAL),
    searchSongSuggestions(query),
  ]);

  const base: LrclibResult[] = lrclibBase.status === "fulfilled" ? lrclibBase.value : [];
  const rawGenius: GeniusHit[] = geniusResult.status === "fulfilled" ? geniusResult.value : [];
  const existingKeys = new Set(base.map(r => `${r.artistName.toLowerCase()}::${r.trackName.toLowerCase()}`));

  const novel = rawGenius
    .filter(g => !existingKeys.has(`${g.artistName.toLowerCase()}::${g.trackName.toLowerCase()}`))
    .slice(0, 8);

  if (novel.length > 0) {
    const extras = await Promise.allSettled(
      novel.map(g => lrclibFetch({ artist_name: g.artistName, track_name: g.trackName })),
    );
    for (const r of extras) {
      if (r.status !== "fulfilled") continue;
      for (const item of r.value) {
        if (!item.syncedLyrics || item.syncedLyrics.trim().length === 0) continue;
        const key = `${item.artistName.toLowerCase()}::${item.trackName.toLowerCase()}`;
        if (existingKeys.has(key)) continue;
        existingKeys.add(key);
        base.push(item);
        if (base.length >= MAX_TOTAL) break;
      }
      if (base.length >= MAX_TOTAL) break;
    }
  }

  return { synced: base, geniusHits: rawGenius };
}
