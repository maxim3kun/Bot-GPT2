import type { AiMemoryEntry } from "../lib/db.js";
import type { UserLang } from "./user-lang-store.js";

export type MemoryCategory = "preferences" | "identity" | "projects" | "dates" | "other";

const CATEGORY_LABELS: Record<MemoryCategory, { fr: string; en: string }> = {
  preferences: { fr: "💛 Préférences", en: "💛 Preferences" },
  identity: { fr: "🪪 Identité", en: "🪪 Identity" },
  projects: { fr: "🛠️ Projets et travail", en: "🛠️ Projects and work" },
  dates: { fr: "📅 Dates et rendez-vous", en: "📅 Dates and plans" },
  other: { fr: "🧠 Autres notes", en: "🧠 Other notes" },
};

export function categorizeMemoryEntry(text: string): MemoryCategory {
  const value = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (/\b(aime|adore|prefere|deteste|favorite|favourite|likes?|loves?|hates?|prefers?)\b/.test(value)) return "preferences";
  if (/\b(anniversaire|birthday|rendez-vous|appointment|demain|tomorrow|\d{1,2}[\/-]\d{1,2}|janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre|january|february|march|april|june|july|august|september|october|november|december)\b/.test(value)) return "dates";
  if (/\b(projet|project|travail|work|job|bot|code|developpe|develop|ecole|school|etudie|studies)\b/.test(value)) return "projects";
  if (/\b(je m'appelle|my name|j'habite|lives? in|age|ans\b|years old|ville|city|pays|country|langue|language)\b/.test(value)) return "identity";
  return "other";
}

export function formatMemoryView(
  entries: readonly AiMemoryEntry[],
  automatic: { enabled: boolean; summary?: string; updatedAt?: string } | null,
  language: UserLang,
): string {
  const fr = language === "fr";
  const lines: string[] = [fr
    ? "🧠 **Ta mémoire (visible uniquement par toi, chiffrée)**"
    : "🧠 **Your memory (visible only to you, encrypted)**"];
  if (!entries.length) {
    lines.push(fr ? "Aucune note manuelle enregistrée." : "No manual notes saved.");
  } else {
    const byCategory = new Map<MemoryCategory, { entry: AiMemoryEntry; index: number }[]>();
    entries.forEach((entry, index) => {
      const category = categorizeMemoryEntry(entry.text);
      byCategory.set(category, [...(byCategory.get(category) ?? []), { entry, index }]);
    });
    for (const category of Object.keys(CATEGORY_LABELS) as MemoryCategory[]) {
      const items = byCategory.get(category);
      if (!items?.length) continue;
      lines.push("", `**${fr ? CATEGORY_LABELS[category].fr : CATEGORY_LABELS[category].en}**`);
      for (const { entry, index } of items) lines.push(`${index + 1}. ${entry.text}`);
    }
  }
  lines.push("", fr
    ? `**Résumé automatique : ${automatic?.enabled ? "activé" : "désactivé"}**`
    : `**Automatic summary: ${automatic?.enabled ? "on" : "off"}**`);
  lines.push(automatic?.enabled && automatic.summary
    ? automatic.summary + (automatic.updatedAt ? `\n_${fr ? "Mis à jour" : "Updated"} : ${automatic.updatedAt}_` : "")
    : fr ? "Aucun résumé enregistré." : "No summary saved.");
  lines.push("", fr
    ? "`!ai memory edit <numéro> <texte>` corriger · `!ai forget <numéro>` supprimer une note · `!ai memory export` exporter · `!ai forget all` tout effacer (confirmation demandée) · `!ai memory auto on|off` résumé automatique."
    : "`!ai memory edit <number> <text>` fix · `!ai forget <number>` delete one note · `!ai memory export` export · `!ai forget all` erase everything (confirmation asked) · `!ai memory auto on|off` automatic summary.");
  return lines.join("\n");
}

export function buildMemoryExport(
  entries: readonly AiMemoryEntry[],
  automatic: { enabled: boolean; summary?: string; updatedAt?: string } | null,
  exportedAt: string,
): string {
  return JSON.stringify({
    exportedAt,
    manualNotes: entries.map((entry) => ({ text: entry.text, createdAt: entry.createdAt })),
    automaticSummary: automatic
      ? { enabled: automatic.enabled, summary: automatic.summary ?? null, updatedAt: automatic.updatedAt ?? null }
      : null,
  }, null, 2);
}

export function parseMemoryEdit(args: readonly string[]): { index: number; text: string } | null {
  const index = Number(args[0]) - 1;
  const text = args.slice(1).join(" ").trim();
  if (!Number.isInteger(index) || index < 0 || !text) return null;
  return { index, text: text.slice(0, 500) };
}

/** Pick one memory note at random; deterministic when a random source is injected. */
export function pickRandomMemoryEntry(
  entries: readonly AiMemoryEntry[],
  random: () => number = Math.random,
): AiMemoryEntry | null {
  if (!entries.length) return null;
  const index = Math.min(entries.length - 1, Math.max(0, Math.floor(random() * entries.length)));
  return entries[index] ?? null;
}

export function formatSouvenir(entry: AiMemoryEntry, language: UserLang): string {
  const fr = language === "fr";
  const date = entry.createdAt ? entry.createdAt.slice(0, 10) : "";
  return fr
    ? `💭 **Un petit souvenir pour toi**${date ? ` (noté le ${date})` : ""}\n${entry.text}\n\n_\`!souvenir\` pour un autre · \`!ai memory\` pour tout voir en privé._`
    : `💭 **A little memory for you**${date ? ` (saved on ${date})` : ""}\n${entry.text}\n\n_\`!memory\` for another one · \`!ai memory\` to see everything privately._`;
}
