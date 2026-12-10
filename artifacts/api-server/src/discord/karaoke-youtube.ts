import { StreamType } from "@discordjs/voice";
import { logger } from "../lib/logger";
import { ytdlpStream } from "../lib/ytdlp";
import type { Readable } from "node:stream";

// ── YouTube audio search & stream (via play-dl) ───────────────────────────────

// play-dl is imported dynamically to avoid top-level ESM issues with esbuild
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _play: any = null;
async function getPlay() {
  if (!_play) _play = (await import("play-dl")).default ?? (await import("play-dl"));
  return _play;
}

export interface YtTrack {
  url: string;
  title: string;
  durationMs: number;
  thumbnail: string;
}

const UNWANTED_VIDEO_PATTERN = /\b(remix|cover|karaoke|instrumental|slowed|reverb|mashup|nightcore|sped[\s-]up|pitch[\s-]up|lofi|lo[\s-]fi|8d audio|bass[\s-]boosted)\b/i;

function scoreYouTubeResult(video: { title?: string; channel?: { name?: string } }, lrcTitle: string): number {
  const vTitle = (video.title ?? "").toLowerCase();
  const lrcTitleLower = lrcTitle.toLowerCase();
  let score = 0;
  if (UNWANTED_VIDEO_PATTERN.test(vTitle) && !UNWANTED_VIDEO_PATTERN.test(lrcTitleLower)) score -= 10;
  if (/\b(official\s*(audio|video|music\s*video|lyric\s*video))\b/i.test(vTitle)) score += 5;
  if (/\bvevo\b/i.test(video.channel?.name ?? "")) score += 3;
  if (/\bofficial\b/i.test(video.channel?.name ?? "")) score += 2;
  return score;
}

export async function searchYouTube(query: string, minDurationSec = 60, lrcTitle = ""): Promise<YtTrack | null> {
  try {
    const play = await getPlay();
    const results = await play.search(query, { source: { youtube: "video" }, limit: 8 });
    if (!results?.length) return null;
    const filtered = results.filter((v: any) => !v.durationInSec || v.durationInSec >= minDurationSec);
    const candidates = (filtered.length > 0 ? filtered : results) as any[];
    candidates.sort((a: any, b: any) => scoreYouTubeResult(b, lrcTitle) - scoreYouTubeResult(a, lrcTitle));
    const video = candidates[0];
    if (!video?.url) return null;
    return {
      url: video.url as string,
      title: (video.title as string) ?? query,
      durationMs: ((video.durationInSec as number) ?? 0) * 1000,
      thumbnail: (video.thumbnails?.[0]?.url as string) ?? "",
    };
  } catch (err) {
    logger.warn({ err }, "YouTube search error");
    return null;
  }
}

export async function streamYouTube(url: string): Promise<{ stream: Readable; type: StreamType } | null> {
  // Try play-dl first (faster, in-process)
  try {
    const play = await getPlay();
    const result = await play.stream(url, { quality: 2 });
    if (!result?.stream) throw new Error("play-dl returned no stream");
    const typeStr: string = result.type ?? "";
    let djsType = StreamType.Arbitrary;
    if (typeStr === "webm/opus") djsType = StreamType.WebmOpus;
    else if (typeStr === "ogg/opus") djsType = StreamType.OggOpus;
    else if (typeStr === "opus") djsType = StreamType.Opus;
    return { stream: result.stream as Readable, type: djsType };
  } catch (err) {
    logger.warn({ err, url }, "play-dl karaoke stream failed — falling back to yt-dlp");
  }

  // Fallback: yt-dlp (works from datacenter IPs where play-dl may be blocked)
  try {
    const audioStream = ytdlpStream(url);
    return { stream: audioStream, type: StreamType.Arbitrary };
  } catch (err) {
    logger.warn({ err, url }, "yt-dlp karaoke stream also failed");
    return null;
  }
}
