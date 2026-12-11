import type { AiPersonaRecord } from "../lib/db.js";

export const PERSONA_TONE_CHOICES = [
  { id: "warm", fr: "Chaleureux", en: "Warm" },
  { id: "funny", fr: "Drôle", en: "Funny" },
  { id: "calm", fr: "Calme", en: "Calm" },
  { id: "energetic", fr: "Énergique", en: "Energetic" },
  { id: "poetic", fr: "Poétique", en: "Poetic" },
  { id: "direct", fr: "Direct", en: "Direct" },
] as const;

export function normalizePersonaTone(input: string): string {
  const value = input.trim().toLowerCase();
  const choice = PERSONA_TONE_CHOICES.find((tone) =>
    tone.id === value || tone.fr.toLowerCase() === value || tone.en.toLowerCase() === value
    || value === String(PERSONA_TONE_CHOICES.indexOf(tone) + 1));
  return (choice ? choice.id : input.trim()).slice(0, 120);
}

export function publishPersonaRecord(persona: AiPersonaRecord, now: string, tone?: string): AiPersonaRecord {
  return {
    ...persona,
    shared: {
      publishedAt: persona.shared?.publishedAt ?? now,
      tone: tone?.trim().slice(0, 120) || persona.shared?.tone,
      reports: persona.shared?.reports ?? [],
      adoptions: persona.shared?.adoptions ?? 0,
    },
    updatedAt: now,
  };
}

export function unpublishPersonaRecord(persona: AiPersonaRecord, now: string): AiPersonaRecord {
  const { shared: _shared, ...rest } = persona;
  return { ...rest, updatedAt: now };
}

/** Adoption copies only the public creative fields; all private state resets. */
export function buildAdoptedPersona(
  source: AiPersonaRecord,
  adopterId: string,
  guildId: string,
  newId: string,
  now: string,
  visualSeed: number,
): AiPersonaRecord {
  return {
    id: newId,
    ownerId: adopterId,
    guildId,
    name: source.name,
    description: source.description,
    profile: source.profile,
    visualDescription: source.visualDescription,
    visualSeed,
    visibility: "public",
    avatarConsent: false,
    knowledgeSummaries: [],
    knowledgeMemories: [],
    learnedMessageIds: [],
    processedMessageIds: [],
    userLearning: [],
    messagesAnalyzedTotal: 0,
    learningConsent: false,
    createdAt: now,
    updatedAt: now,
  };
}

export function reportPersonaRecord(
  persona: AiPersonaRecord,
  reporterId: string,
  reason: string | undefined,
  now: string,
): { persona: AiPersonaRecord; added: boolean } {
  if (!persona.shared?.publishedAt) return { persona, added: false };
  const reports = persona.shared.reports ?? [];
  if (reports.some((report) => report.reporterId === reporterId)) return { persona, added: false };
  return {
    added: true,
    persona: {
      ...persona,
      shared: {
        ...persona.shared,
        reports: [...reports, { reporterId, reason: reason?.trim().slice(0, 300) || undefined, createdAt: now }].slice(-100),
      },
      updatedAt: now,
    },
  };
}

export function galleryPage<T>(items: readonly T[], page: number, perPage = 5): {
  items: T[]; page: number; pageCount: number;
} {
  const pageCount = Math.max(1, Math.ceil(items.length / perPage));
  const bounded = Math.max(0, Math.min(pageCount - 1, Math.floor(page) || 0));
  return { items: items.slice(bounded * perPage, bounded * perPage + perPage), page: bounded, pageCount };
}

/** Count one adoption on the published source persona (retrocompatible: absent = 0). */
export function recordAdoption(persona: AiPersonaRecord, now: string): AiPersonaRecord {
  if (!persona.shared?.publishedAt) return persona;
  return {
    ...persona,
    shared: { ...persona.shared, adoptions: (persona.shared.adoptions ?? 0) + 1 },
    updatedAt: now,
  };
}

/** Most adopted shared personas first; ties broken by earliest publication. */
export function topSharedPersonas(personas: readonly AiPersonaRecord[], limit = 10): AiPersonaRecord[] {
  return [...personas]
    .filter((persona) => persona.shared?.publishedAt)
    .sort((a, b) =>
      (b.shared?.adoptions ?? 0) - (a.shared?.adoptions ?? 0)
      || (a.shared?.publishedAt ?? "").localeCompare(b.shared?.publishedAt ?? ""))
    .slice(0, Math.max(1, limit));
}

/**
 * Persona of the day: deterministic daily rotation over the shared gallery.
 * Same date key always picks the same persona, whatever the list order;
 * the pick rotates as the date changes. Returns null on an empty gallery.
 */
export function personaOfTheDay(
  personas: readonly AiPersonaRecord[], dateKey: string,
): AiPersonaRecord | null {
  const published = personas
    .filter((persona) => persona.shared?.publishedAt)
    .sort((a, b) => a.id.localeCompare(b.id));
  if (!published.length) return null;
  let hash = 0x811c9dc5;
  for (const char of dateKey) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return published[hash % published.length] ?? null;
}

/** Paris calendar date key (YYYY-MM-DD) used for the daily rotation. */
export function parisDateKey(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(now);
}
