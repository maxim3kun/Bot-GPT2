import { createHash } from "node:crypto";

export interface AiInFlightRequestIdentity {
  guildId: string | null;
  channelId: string;
  userId: string;
  personaId: string | null;
  surface: string;
  text: string;
  replyToMessageId?: string | null;
  attachmentIds?: readonly string[];
}

export type AiInFlightStart<T> =
  | { status: "started" | "joined"; promise: Promise<T> }
  | { status: "full" };

function identityKey(identity: AiInFlightRequestIdentity): string {
  const normalizedText = identity.text
    .normalize("NFKC")
    .trim()
    .replace(/\s+/gu, " ")
    .toLocaleLowerCase("en");
  const payload = JSON.stringify([
    identity.guildId ?? "dm",
    identity.channelId,
    identity.userId,
    identity.personaId ?? "assistant",
    identity.surface,
    normalizedText,
    identity.replyToMessageId ?? null,
    identity.attachmentIds ?? [],
  ]);
  return createHash("sha256").update(payload).digest("hex");
}

export class AiInFlightRequestRegistry {
  private readonly pending = new Map<string, Promise<unknown>>();

  constructor(private readonly maxPending = 500) {}

  start<T>(identity: AiInFlightRequestIdentity, work: () => Promise<T>): AiInFlightStart<T> {
    const key = identityKey(identity);
    const existing = this.pending.get(key);
    if (existing) return { status: "joined", promise: existing as Promise<T> };
    if (this.pending.size >= this.maxPending) return { status: "full" };

    const promise = Promise.resolve().then(work);
    this.pending.set(key, promise);
    const clear = () => {
      if (this.pending.get(key) === promise) this.pending.delete(key);
    };
    void promise.then(clear, clear);
    return { status: "started", promise };
  }

  get size(): number {
    return this.pending.size;
  }
}

export type AiInFlightNotice = "joined" | "finished" | "failed" | "full";

export function aiInFlightNotice(language: "fr" | "en", notice: AiInFlightNotice): string {
  const copy = {
    fr: {
      joined: "⏳ J’ai déjà reçu cette demande et je la traite. Je ne lance pas une deuxième génération ou action.",
      finished: "ℹ️ Le traitement est terminé. Vérifie la première demande pour voir la réponse ou son éventuel message d’échec avant de réessayer.",
      failed: "⚠️ Le traitement initial a échoué ou son résultat n’est pas confirmé. Vérifie avant de renvoyer la demande.",
      full: "⏳ Trop de demandes IA sont déjà en cours. Aucune nouvelle demande n’a été lancée; réessaie un peu plus tard.",
    },
    en: {
      joined: "⏳ I already received this request and am working on it. I won't start a second generation or action.",
      finished: "ℹ️ Processing has finished. Check the first request for its answer or any failure message before retrying.",
      failed: "⚠️ The original request failed or its result isn't confirmed. Check before sending it again.",
      full: "⏳ Too many AI requests are running. No new request was started; try again shortly.",
    },
  } satisfies Record<"fr" | "en", Record<AiInFlightNotice, string>>;
  return copy[language][notice];
}
