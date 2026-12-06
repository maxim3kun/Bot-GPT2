import { createHash } from "node:crypto";
import { getVoiceGreetingCacheCollection } from "../lib/db.js";
import { logger } from "../lib/logger.js";

export interface VoiceGreetingVariant {
  id: string;
  text: string;
}

export const VOICE_GREETING_VARIANTS: readonly VoiceGreetingVariant[] = [
  { id: "bonjour-je-suis-la", text: "Bonjour ! Je suis là." },
  { id: "salut-quest-ce-quil-y-a", text: "Salut ! Qu’est-ce qu’il y a ?" },
  { id: "coucou-je-tecoute", text: "Coucou ! Je t’écoute." },
  { id: "hey-content-de-te-retrouver", text: "Hey, content de te retrouver." },
  { id: "salut-comment-ca-va", text: "Salut, comment ça va ?" },
  { id: "bonjour-dis-moi", text: "Bonjour ! Dis-moi." },
  { id: "yo-je-suis-la", text: "Yo, je suis là." },
  { id: "ah-salut", text: "Ah, salut !" },
  { id: "coucou-quoi-de-neuf", text: "Coucou, quoi de neuf ?" },
  { id: "me-revoila", text: "Me revoilà !" },
];

const CACHE_VERSION = "v1";
const CACHE_TTL_MS = 180 * 24 * 60 * 60 * 1_000;
const MAX_CACHED_AUDIO_BYTES = 2 * 1024 * 1024;

interface VoiceGreetingCacheDocument {
  _id: string;
  audioBase64: string;
  createdAt: Date;
  expiresAt: Date;
}

export interface VoiceGreetingAudioStore {
  get(cacheKey: string): Promise<string | null>;
  put(cacheKey: string, audioBase64: string, createdAt: Date, expiresAt: Date): Promise<void>;
}

export function createVoiceGreetingAudioCache(
  getStore: () => VoiceGreetingAudioStore | null,
  now: () => number = Date.now,
) {
  const inFlight = new Map<string, Promise<{ audio: Buffer; stored: boolean }>>();
  const warmups = new Map<string, Promise<void>>();
  const warmedVoiceIds = new Set<string>();

  const cacheKey = (variantId: string, voiceId: string) => createHash("sha256")
    .update(`${CACHE_VERSION}\u0000${voiceId}\u0000${variantId}`)
    .digest("hex");

  async function getOrCreate(
    variant: VoiceGreetingVariant,
    voiceId: string,
    generate: (text: string) => Promise<Buffer>,
  ): Promise<{ audio: Buffer; stored: boolean }> {
    const key = cacheKey(variant.id, voiceId);
    const active = inFlight.get(key);
    if (active) return active;

    const pending = (async () => {
      const store = getStore();
      if (store) {
        try {
          const encoded = await store.get(key);
          if (encoded) {
            const audio = Buffer.from(encoded, "base64");
            if (audio.length > 0 && audio.length <= MAX_CACHED_AUDIO_BYTES) {
              return { audio, stored: true };
            }
            logger.warn("Ignoring invalid cached voice greeting audio");
          }
        } catch {
          logger.warn("Could not read cached voice greeting from MongoDB");
        }
      }

      const audio = await generate(variant.text);
      if (!audio.length || audio.length > MAX_CACHED_AUDIO_BYTES || !store) {
        return { audio, stored: false };
      }
      try {
        const timestamp = now();
        await store.put(
          key,
          audio.toString("base64"),
          new Date(timestamp),
          new Date(timestamp + CACHE_TTL_MS),
        );
        return { audio, stored: true };
      } catch {
        logger.warn("Could not save cached voice greeting to MongoDB");
        return { audio, stored: false };
      }
    })();

    inFlight.set(key, pending);
    try {
      return await pending;
    } finally {
      if (inFlight.get(key) === pending) inFlight.delete(key);
    }
  }

  async function warmAll(
    voiceId: string,
    generate: (text: string) => Promise<Buffer>,
  ): Promise<void> {
    if (!getStore() || warmedVoiceIds.has(voiceId)) return;
    const active = warmups.get(voiceId);
    if (active) return active;

    const pending = (async () => {
      for (const variant of VOICE_GREETING_VARIANTS) {
        try {
          const result = await getOrCreate(variant, voiceId, generate);
          // Stop rather than spending the remaining credits if MongoDB cannot
          // persist the batch. The next greeting can retry when storage works.
          if (!result.stored) return;
        } catch {
          logger.warn("Voice greeting batch stopped before all clips were cached");
          return;
        }
      }
      warmedVoiceIds.add(voiceId);
    })();

    warmups.set(voiceId, pending);
    try {
      await pending;
    } finally {
      if (warmups.get(voiceId) === pending) warmups.delete(voiceId);
    }
  }

  return { getOrCreate, warmAll };
}

const persistentCache = createVoiceGreetingAudioCache(() => {
  const collection = getVoiceGreetingCacheCollection<VoiceGreetingCacheDocument>();
  if (!collection) return null;
  return {
    async get(cacheKey) {
      const cached = await collection.findOne({ _id: cacheKey });
      if (!cached || cached.expiresAt.getTime() <= Date.now()) return null;
      return cached.audioBase64;
    },
    async put(cacheKey, audioBase64, createdAt, expiresAt) {
      await collection.updateOne(
        { _id: cacheKey },
        { $set: { audioBase64, createdAt, expiresAt } },
        { upsert: true },
      );
    },
  };
});

export function getRandomFrenchVoiceGreeting(random: () => number = Math.random): VoiceGreetingVariant {
  const choice = Math.floor(Math.max(0, Math.min(0.999_999, random())) * VOICE_GREETING_VARIANTS.length);
  return VOICE_GREETING_VARIANTS[choice]!;
}

export function matchFrenchVoiceGreeting(text: string): VoiceGreetingVariant | null {
  const normalized = text.trim();
  return VOICE_GREETING_VARIANTS.find((variant) => variant.text === normalized) ?? null;
}

export async function getCachedFrenchVoiceGreeting(
  variant: VoiceGreetingVariant,
  voiceId: string,
  generate: (text: string) => Promise<Buffer>,
): Promise<Buffer> {
  const result = await persistentCache.getOrCreate(variant, voiceId, generate);
  if (result.stored) void persistentCache.warmAll(voiceId, generate);
  return result.audio;
}
