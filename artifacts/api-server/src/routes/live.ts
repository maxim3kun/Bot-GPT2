import express, { Router, type IRouter, type Request, type Response } from "express";
import { logger } from "../lib/logger.js";
import {
  answerPublicLiveTurn,
  detectPublicLiveLanguage,
} from "../discord/public-live-ai.js";
import {
  AnonymousLiveRateLimiter,
  AnonymousLiveSessionStore,
  isPublicLiveSessionId,
} from "../discord/public-live-sessions.js";
import {
  SharedCompanion,
  isCompanionActionKind,
  type SharedCompanionState,
} from "../lib/companion-state.js";
import { getCompanionStateCollection } from "../lib/db-connection.js";
import {
  synthesizePublicLiveSpeech,
  transcribePublicLiveAudio,
} from "../discord/voice.js";

const router: IRouter = Router();
const sessions = new AnonymousLiveSessionStore();
// Separate buckets: sharing one 5/min limiter between /turn and /speech
// meant the voice was rate-limited from the third exchange in a minute.
const turnRateLimiter = new AnonymousLiveRateLimiter(20, 240);
const speechRateLimiter = new AnonymousLiveRateLimiter(20, 240);
const MAX_AUDIO_BYTES = 1_500_000;
const MAX_SPEECH_TEXT_LENGTH = 4_000;
const AUDIO_TYPES = [
  "audio/webm",
  "audio/ogg",
  "audio/mp4",
  "audio/m4a",
  "audio/mpeg",
  "audio/wav",
  "audio/x-wav",
];

router.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("X-Content-Type-Options", "nosniff");
  next();
});

function getSessionId(req: Request): string | null {
  const value = req.get("x-live-session-id");
  return isPublicLiveSessionId(value) ? value : null;
}

function allowRequest(sessionId: string, res: Response, limiter: AnonymousLiveRateLimiter): boolean {
  if (limiter.allow(sessionId)) return true;
  res.status(429).json({ error: "live_rate_limited" });
  return false;
}

router.post(
  "/live/turn",
  express.raw({ type: AUDIO_TYPES, limit: MAX_AUDIO_BYTES }),
  async (req: Request, res: Response) => {
    const sessionId = getSessionId(req);
    if (!sessionId) {
      res.status(400).json({ error: "invalid_live_session" });
      return;
    }
    if (!allowRequest(sessionId, res, turnRateLimiter)) return;
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      res.status(415).json({ error: "unsupported_audio_type" });
      return;
    }
    if (req.body.length > MAX_AUDIO_BYTES) {
      res.status(413).json({ error: "audio_too_large" });
      return;
    }
    const mimeType = (req.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    if (!AUDIO_TYPES.includes(mimeType)) {
      res.status(415).json({ error: "unsupported_audio_type" });
      return;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000);
    timeout.unref();
    req.on("aborted", () => controller.abort());

    try {
      const transcript = (await transcribePublicLiveAudio(req.body, mimeType, controller.signal)).trim();
      if (!transcript) {
        res.status(422).json({ error: "speech_not_detected" });
        return;
      }
      if (transcript.length > 1_200) {
        res.status(413).json({ error: "transcript_too_long" });
        return;
      }
      // Talking to him during sleep hours disturbs him: he stays in
      // bed and weakly asks not to be disturbed; insisted upon, he
      // gets up grumpy. Only the Réveiller button wakes him cleanly.
      const disturbance = (await getCompanion()).disturb();
      if (disturbance !== "none") {
        const language = detectPublicLiveLanguage(transcript);
        const answer = disturbance === "disturbed"
          ? (language.startsWith("fr")
            ? "Mmm… ne me dérange pas, je dors…"
            : "Mmm… please don't disturb me, I'm sleeping…")
          : (language.startsWith("fr")
            ? "Grr… d'accord, je me lève, mais je suis pas content…"
            : "Grr… fine, I'm getting up, but I'm not happy about it…");
        sessions.appendTurn(sessionId, transcript, answer);
        res.json({ transcript, answer, language });
        return;
      }
      const previous = sessions.getMessages(sessionId);
      const answer = await answerPublicLiveTurn(transcript, previous);
      sessions.appendTurn(sessionId, transcript, answer);
      res.json({ transcript, answer, language: detectPublicLiveLanguage(transcript) });
    } catch (error) {
      const errorName = error instanceof Error ? error.name : "unknown";
      logger.warn({ errorName }, "Public live voice turn failed");
      if (res.headersSent || res.destroyed) return;
      if (controller.signal.aborted) {
        res.status(504).json({ error: "live_request_timeout" });
        return;
      }
      res.status(503).json({ error: "live_voice_unavailable" });
    } finally {
      clearTimeout(timeout);
    }
  },
);

router.post("/live/speech", async (req: Request, res: Response) => {
  const { sessionId, text, language } = req.body as {
    sessionId?: unknown;
    text?: unknown;
    language?: unknown;
  };
  if (!isPublicLiveSessionId(sessionId)) {
    res.status(400).json({ error: "invalid_live_session" });
    return;
  }
  if (!allowRequest(sessionId, res, speechRateLimiter)) return;
  if (
    typeof text !== "string"
    || !text.trim()
    || text.length > MAX_SPEECH_TEXT_LENGTH
    || typeof language !== "string"
    || !/^[a-z]{2}(?:-[A-Z]{2})?$/.test(language)
  ) {
    res.status(400).json({ error: "invalid_live_speech" });
    return;
  }
  const latestAnswer = sessions.getLatestAssistantMessage(sessionId);
  const spokenText = text.trim().replace(/…$/, "").trim();
  if (!latestAnswer || !(latestAnswer === spokenText || latestAnswer.startsWith(spokenText))) {
    res.status(403).json({ error: "live_speech_not_available" });
    return;
  }

  try {
    const audio = await synthesizePublicLiveSpeech(text, language);
    res
      .status(200)
      .type(/^fr(?:-|$)/i.test(language) ? "audio/wav" : "audio/mpeg")
      .send(audio);
  } catch (error) {
    logger.warn(
      { errorName: error instanceof Error ? error.name : "unknown" },
      "Public live speech synthesis failed",
    );
    res.status(503).json({ error: "live_speech_unavailable" });
  }
});

router.post("/live/close", (req: Request, res: Response) => {
  const { sessionId } = req.body as { sessionId?: unknown };
  if (!isPublicLiveSessionId(sessionId)) {
    res.status(400).json({ error: "invalid_live_session" });
    return;
  }
  sessions.clear(sessionId);
  res.json({ cleared: true });
});


// ── Shared companion: one state for every visitor ──────────────────────────
// In-memory, lazily restored from / persisted to a single Mongo document
// when available. Clients poll GET and POST their interactions; the
// response (and everyone else's next poll) carries the shared truth.
// Polls/interactions are presence: by day he lives unwatched, at night
// or after a very long absence he parks dormant asleep (no timers, no
// simulation); a night visitor does not wake him — only the
// Réveiller button or repeated disturbance does. By day, the next
// visitor wakes him immediately.
let companion: SharedCompanion | null = null;
let companionRestore: Promise<SharedCompanion> | null = null;
let companionSaveTimer: ReturnType<typeof setTimeout> | null = null;

interface CompanionCollection {
  updateOne(filter: { _id: string }, update: { $set: Record<string, unknown> }, options: { upsert: true }): Promise<unknown>;
  findOne(filter: { _id: string }): Promise<Partial<SharedCompanionState> | null>;
}
const companionCollection = () =>
  getCompanionStateCollection() as unknown as CompanionCollection | null;

function persistCompanion(snapshot: SharedCompanionState): void {
  if (companionSaveTimer) return;
  companionSaveTimer = setTimeout(() => {
    companionSaveTimer = null;
    const collection = companionCollection();
    if (!collection) return;
    void collection.updateOne(
      { _id: "shared" },
      { $set: { ...snapshot, _id: "shared" } },
      { upsert: true },
    ).catch(() => { /* in-memory state remains authoritative */ });
  }, 2_000);
  companionSaveTimer.unref();
}

async function getCompanion(): Promise<SharedCompanion> {
  if (companion) return companion;
  companionRestore ??= (async () => {
    let restored: Partial<SharedCompanionState> | null = null;
    try {
      const collection = companionCollection();
      if (collection) {
        restored = await collection.findOne({ _id: "shared" });
      }
    } catch {
      restored = null;
    }
    companion = new SharedCompanion({ restored, onChange: persistCompanion });
    return companion;
  })();
  return companionRestore;
}

// Gentle per-IP cap on interactions so one visitor cannot spam the gauges.
const companionActionHits = new Map<string, number[]>();
function allowCompanionAction(ip: string, now = Date.now()): boolean {
  const hits = (companionActionHits.get(ip) ?? []).filter((at) => now - at < 60_000);
  if (hits.length >= 30) {
    companionActionHits.set(ip, hits);
    return false;
  }
  hits.push(now);
  companionActionHits.set(ip, hits);
  if (companionActionHits.size > 2_000) companionActionHits.clear();
  return true;
}

router.get("/live/companion", async (_req: Request, res: Response) => {
  const shared = await getCompanion();
  res.json(shared.snapshot());
});

router.post("/live/companion/action", async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (!isCompanionActionKind(body.action)) {
    res.status(400).json({ error: "invalid_companion_action" });
    return;
  }
  if (!allowCompanionAction(req.ip ?? "unknown")) {
    res.status(429).json({ error: "companion_rate_limited" });
    return;
  }
  const shared = await getCompanion();
  res.json(shared.act(body.action, {
    food: typeof body.food === "string" ? body.food : undefined,
    xRatio: typeof body.xRatio === "number" ? body.xRatio : undefined,
    yRatio: typeof body.yRatio === "number" ? body.yRatio : undefined,
    id: typeof body.id === "string" ? body.id : undefined,
    gift: typeof body.gift === "string" ? body.gift : undefined,
    name: typeof body.name === "string" ? body.name.slice(0, 40) : undefined,
    text: typeof body.text === "string" ? body.text.slice(0, 300) : undefined,
  }));
});

router.use((error: unknown, _req: Request, res: Response, next: (error?: unknown) => void) => {
  if (
    error
    && typeof error === "object"
    && "type" in error
    && error.type === "entity.too.large"
  ) {
    res.status(413).json({ error: "audio_too_large" });
    return;
  }
  next(error);
});

export default router;
