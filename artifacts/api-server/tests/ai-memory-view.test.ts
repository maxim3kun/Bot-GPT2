import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildMemoryExport, categorizeMemoryEntry, formatMemoryView, formatSouvenir, parseMemoryEdit,
  pickRandomMemoryEntry,
} from "../src/discord/ai-memory-view-policy.js";

const entries = [
  { id: "1", text: "J'aime le café", createdAt: "2026-01-01" },
  { id: "2", text: "Mon projet de bot Discord", createdAt: "2026-01-02" },
  { id: "3", text: "Anniversaire le 12 mars", createdAt: "2026-01-03" },
  { id: "4", text: "Quelque chose", createdAt: "2026-01-04" },
];

test("memory entries are categorized readably", () => {
  assert.equal(categorizeMemoryEntry("J'aime le café"), "preferences");
  assert.equal(categorizeMemoryEntry("I love tea"), "preferences");
  assert.equal(categorizeMemoryEntry("Mon projet de bot"), "projects");
  assert.equal(categorizeMemoryEntry("Birthday on 12 March"), "dates");
  assert.equal(categorizeMemoryEntry("Quelque chose"), "other");
});

test("memory view groups by category, keeps numbers and shows controls FR/EN", () => {
  const fr = formatMemoryView(entries, { enabled: true, summary: "Résumé", updatedAt: "2026-01-05" }, "fr");
  assert.match(fr, /Préférences/);
  assert.match(fr, /1\. J'aime le café/);
  assert.match(fr, /Résumé automatique : activé/);
  assert.match(fr, /memory edit/);
  assert.match(fr, /memory export/);
  const en = formatMemoryView([], null, "en");
  assert.match(en, /No manual notes/);
  assert.match(en, /Automatic summary: off/);
});

test("memory export is plain JSON without internal ids", () => {
  const parsed = JSON.parse(buildMemoryExport(entries, { enabled: false }, "2026-12-11T00:00:00.000Z"));
  assert.equal(parsed.manualNotes.length, 4);
  assert.equal(parsed.manualNotes[0].id, undefined);
  assert.equal(parsed.automaticSummary.enabled, false);
});

test("memory edit parsing validates number and text", () => {
  assert.deepEqual(parseMemoryEdit(["2", "nouveau", "texte"]), { index: 1, text: "nouveau texte" });
  assert.equal(parseMemoryEdit(["0", "x"]), null);
  assert.equal(parseMemoryEdit(["2"]), null);
  assert.equal(parseMemoryEdit(["abc", "x"]), null);
});

test("souvenir picks one entry and formats it FR/EN", () => {
  assert.equal(pickRandomMemoryEntry([], () => 0), null);
  assert.equal(pickRandomMemoryEntry(entries, () => 0)?.id, "1");
  assert.equal(pickRandomMemoryEntry(entries, () => 0.999)?.id, "4");
  assert.match(formatSouvenir(entries[0]!, "fr"), /petit souvenir/);
  assert.match(formatSouvenir(entries[0]!, "en"), /little memory/);
  assert.match(formatSouvenir(entries[0]!, "fr"), /J'aime le café/);
});
