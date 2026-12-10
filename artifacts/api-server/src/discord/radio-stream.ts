// Récupération des flux audio HTTP, recherche YouTube rapide et caches de pistes/flux.
import { saveArtist } from "./artist-cache.js";
import { ytdlpSearch, ytdlpInfo, cleanYouTubeTitle, ytdlpStream } from "../lib/ytdlp";
import { type IncomingMessage, get as httpGet } from "http";
import { get as httpsGet } from "https";

/** Extract artist name from "Artist - Song Title" format and save to cache. */
export function maybeSaveArtistFromTitle(title: string): void {
  const dashIdx = title.indexOf(" - ");
  if (dashIdx > 0) {
    const artist = title.slice(0, dashIdx).trim();
    if (artist.length >= 2 && artist.length <= 50) {
      saveArtist(artist).catch(() => null);
    }
  }
}

// ── Fast YouTube search via play-dl (in-process, no subprocess overhead) ─────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _play: any = null;

export async function getPlay() {
  if (!_play) _play = (await import("play-dl")).default ?? (await import("play-dl"));
  return _play;
}

/**
 * Fast search using play-dl only (in-process, no subprocess).
 * Falls back to yt-dlp if play-dl fails.
 */
export async function fastYouTubeSearch(query: string, limit = 5): Promise<{ url: string; title: string; duration: number; channel: string | null; isLive?: boolean }[]> {
  // Primary: play-dl (fast, in-process, returns results in YouTube's natural ranking order)
  try {
    const play = await getPlay();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const results: any[] = await play.search(query, { source: { youtube: "video" }, limit });
    if (results?.length) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return results.map((v: any) => ({
        url: v.url as string,
        title: (v.title as string) ?? query,
        duration: (v.durationInSec as number) ?? 0,
        channel: (v.channel?.name as string) ?? null,
        isLive: !!(v.isLive || v.isLiveContent),
      }));
    }
  } catch {
    // fall through to yt-dlp
  }

  // Fallback: yt-dlp (subprocess — slower but reliable)
  return ytdlpSearch(query, limit);
}

// ── HTTP stream fetcher (follows redirects) ───────────────────────────────────

const STREAM_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  "Icy-MetaData": "0",
  "Connection": "keep-alive",
  "Accept": "*/*",
};

export async function fetchStream(url: string, hops = 0, extraHeaders: Record<string, string> = {}): Promise<IncomingMessage> {
  if (hops > 10) throw new Error("Too many redirects");
  return new Promise((resolve, reject) => {
    const isStreamtheworld = url.includes("streamtheworld.com");
    const headers: Record<string, string> = { ...STREAM_HEADERS, ...extraHeaders };
    if (isStreamtheworld) {
      headers["Referer"] = "https://playerservices.streamtheworld.com/";
      headers["Origin"] = "https://playerservices.streamtheworld.com";
    }
    const getter = url.startsWith("https://") ? httpsGet : httpGet;
    const timeoutMs = isStreamtheworld ? 15_000 : 8_000;
    const req = getter(url, { headers }, (res) => {
      const loc = res.headers.location;
      if ((res.statusCode === 301 || res.statusCode === 302 || res.statusCode === 303 || res.statusCode === 307 || res.statusCode === 308) && loc) {
        // Carry session cookies (e.g. streamtheworld uuid) into the next hop
        const setCookies = res.headers["set-cookie"];
        const cookieStr = setCookies ? setCookies.map(c => c.split(";")[0]!).join("; ") : "";
        const nextExtra = cookieStr ? { ...extraHeaders, Cookie: cookieStr } : extraHeaders;
        res.resume();
        // Streamtheworld CDN URLs without a file extension serve ICY/Shoutcast protocol
        // which Node.js http cannot parse. Append .mp3 to force proper HTTP response.
        let nextUrl = loc.startsWith("http") ? loc : new URL(loc, url).toString();
        if (nextUrl.includes("live.streamtheworld.com") && !/\.(mp3|aac|ogg|m4a|m3u8|pls)$/i.test(nextUrl)) {
          nextUrl = nextUrl + ".mp3";
        }
        fetchStream(nextUrl, hops + 1, nextExtra).then(resolve).catch(reject);
        return;
      }
      if (res.statusCode && (res.statusCode < 200 || res.statusCode >= 300)) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode} from ${url}`));
        return;
      }
      const ct = (res.headers["content-type"] ?? "").toLowerCase();
      // M3U/PLS playlists — parse first URL
      if (ct.includes("mpegurl") || ct.includes("x-scpls") || url.endsWith(".m3u") || url.endsWith(".m3u8") || url.endsWith(".pls")) {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => { body += chunk; if (body.length > 8192) res.destroy(); });
        res.on("end", () => {
          const firstUrl = body.split("\n").map(l => l.trim()).find(l => l.startsWith("http"));
          if (firstUrl) fetchStream(firstUrl, hops + 1, extraHeaders).then(resolve).catch(reject);
          else reject(new Error("Empty playlist from " + url));
        });
        res.on("error", reject);
        return;
      }
      // streamtheworld sometimes returns JSON instead of a proper 302 redirect
      if (ct.includes("application/json") || (isStreamtheworld && ct.includes("text/"))) {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => { body += chunk; if (body.length > 16384) res.destroy(); });
        res.on("end", () => {
          try {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const json = JSON.parse(body) as Record<string, any>;
            let streamUrl: string | null = null;
            // Format 1: { streaming_hostname, station_key }
            const hostname = json["streaming_hostname"] as string | undefined;
            const stationKey = json["station_key"] as string | undefined;
            if (hostname && stationKey) {
              const port = json["port"] as number | undefined;
              const base = hostname.replace(/\/$/, "");
              streamUrl = (port && port !== 80 && port !== 443)
                ? `${base}:${port}/${stationKey}`
                : `${base}/${stationKey}`;
            }
            // Format 2: { primary: { ip, port, path } }
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const primary = json["primary"] as Record<string, any> | undefined;
            if (!streamUrl && primary) {
              const transport = (primary["transport"] as string | undefined) ?? "http";
              const ip   = primary["ip"]   as string | undefined;
              const port = primary["port"] as number | undefined;
              const path = (primary["path"] as string | undefined) ?? "";
              if (ip) streamUrl = `${transport}://${ip}${port && port !== 80 && port !== 443 ? `:${port}` : ""}${path}`;
            }
            // Format 3: { data: { items: [{ stream }] } }
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const items = (json["data"] as Record<string, any> | undefined)?.["items"] as Array<{ stream: string }> | undefined;
            if (!streamUrl && items?.[0]?.stream) streamUrl = items[0].stream;
            if (streamUrl) {
              fetchStream(streamUrl.startsWith("http") ? streamUrl : `https://${streamUrl}`, hops + 1, extraHeaders)
                .then(resolve).catch(reject);
            } else {
              reject(new Error(`streamtheworld JSON: cannot extract stream URL from ${url}`));
            }
          } catch {
            reject(new Error(`Non-audio JSON response from ${url}`));
          }
        });
        res.on("error", reject);
        return;
      }
      // Disable the connection timeout once the audio stream is live —
      // keeping it active would destroy the socket on any brief silence/buffer pause.
      req.setTimeout(0);
      resolve(res);
    });
    req.on("error", reject);
    // Timeout only applies to the initial TCP connection phase, not to the live stream.
    req.setTimeout(timeoutMs, () => { req.destroy(); reject(new Error(`Timeout connecting to ${url}`)); });
  });
}

// ── Track info pre-fetch cache ────────────────────────────────────────────────

interface CachedTrackInfo {
  title: string;
  duration: number;
  thumbnail: string | null;
}

export const queueInfoCache = new Map<string, CachedTrackInfo>();

export async function prefetchTrackInfo(url: string): Promise<void> {
  if (queueInfoCache.has(url)) return;
  try {
    const info = await ytdlpInfo(url);
    queueInfoCache.set(url, {
      title: cleanYouTubeTitle(info.title),
      duration: info.duration,
      thumbnail: info.thumbnail,
    });
  } catch {
    // Silently ignore — metadata fetched fresh at play time
  }
}

// ── Stream pre-load cache ─────────────────────────────────────────────────────
// Spawns yt-dlp early so audio is already buffered when the track's turn comes.
export // eslint-disable-next-line @typescript-eslint/no-explicit-any
const preloadedStreamCache = new Map<string, any>();

export function preloadStream(url: string): void {
  if (preloadedStreamCache.has(url)) return;
  try {
    const stream = ytdlpStream(url);
    preloadedStreamCache.set(url, stream);
    // Auto-cleanup after 8 minutes if never consumed (e.g. queue cleared)
    const timer = setTimeout(() => preloadedStreamCache.delete(url), 8 * 60 * 1000);
    stream.once("error", () => {
      clearTimeout(timer);
      preloadedStreamCache.delete(url);
    });
  } catch {
    // ignore — fresh stream will be spawned at play time
  }
}
