import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";
import type { WebSearchResult } from "../lib/web-search.js";

const SOURCE_BUTTON_LABELS: Record<string, string> = {
  en: "Sources",
  fr: "Sources",
  es: "Fuentes",
  de: "Quellen",
  pt: "Fontes",
  it: "Fonti",
  ja: "情報源",
  nl: "Bronnen",
  ru: "Источники",
  pl: "Źródła",
  tr: "Kaynaklar",
};

const SOURCE_TTL_MS = 10 * 60 * 1_000;
let counter = 0;
const sources = new Map<string, {
  userId: string;
  results: WebSearchResult[];
  expiresAt: number;
}>();

export function sourcesForDisplay(verified: WebSearchResult[], consulted: WebSearchResult[]): WebSearchResult[] {
  return verified.length > 0 ? verified : consulted;
}

export function getSearchSources(key: string) {
  const entry = sources.get(key);
  if (entry && entry.expiresAt > Date.now()) return entry;
  sources.delete(key);
  return undefined;
}

export function createSearchSourceButton(results: WebSearchResult[], userId: string, language = "en") {
  if (results.length === 0) return null;
  const now = Date.now();
  for (const [key, entry] of sources) {
    if (entry.expiresAt <= now) sources.delete(key);
  }
  // Bound retained page text even under sustained use.
  if (sources.size >= 500) sources.delete(sources.keys().next().value!);
  const key = `${now.toString(36)}_${(counter++).toString(36)}`;
  sources.set(key, { userId, results, expiresAt: now + SOURCE_TTL_MS });
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`ai_sources:${key}`)
      .setLabel(SOURCE_BUTTON_LABELS[language] ?? SOURCE_BUTTON_LABELS.en!)
      .setEmoji("🔎")
      .setStyle(ButtonStyle.Secondary),
  );
}

const MEASURE_CANCEL_LABELS: Record<string, string> = {
  en: "Cancel", fr: "Annuler", es: "Cancelar", de: "Abbrechen", pt: "Cancelar",
  it: "Annulla", ja: "キャンセル", nl: "Annuleren", ru: "Отмена", pl: "Anuluj", tr: "İptal",
};

export function createResearchChartMeasureRows(selectionId: string, measures: string[], language = "en") {
  const choices = measures.map((measure, index) => new ButtonBuilder()
    .setCustomId(`ai_chart_measure:${selectionId}:${index}`)
    .setLabel(measure.replace(/[\r\n]+/g, " ").slice(0, 80))
    .setStyle(ButtonStyle.Primary));
  const cancel = new ButtonBuilder()
    .setCustomId(`ai_chart_cancel:${selectionId}`)
    .setLabel(MEASURE_CANCEL_LABELS[language] ?? MEASURE_CANCEL_LABELS.en!)
    .setStyle(ButtonStyle.Secondary);
  const rows: ActionRowBuilder<ButtonBuilder>[] = [];
  for (let index = 0; index < choices.length; index += 4) {
    rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(choices.slice(index, index + 4)));
  }
  if (!rows.length) rows.push(new ActionRowBuilder<ButtonBuilder>());
  const lastRow = rows.at(-1)!;
  if (lastRow.components.length < 5) lastRow.addComponents(cancel);
  else rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(cancel));
  return rows;
}
