import test from "node:test";
import assert from "node:assert/strict";
import { searchWeb } from "../src/lib/web-search.js";

test("GTA VI searches do not use the seven-day news window and keep publisher evidence", async () => {
  const originalFetch = globalThis.fetch;
  const fetchCalls: string[] = [];
  const pageContent = "Grand Theft Auto VI is now available worldwide for PlayStation 5 and Xbox Series X|S. Rockstar Games announced its release on November 19, 2026. Jason and Lucia's story is set in Leonida, including Vice City. ".repeat(4);
  const searchHtml = `
    <a class="result-link" href="https://www.rockstargames.com/newswire/article/gta-vi-now-available">Grand Theft Auto VI Now Available</a>
    <td class="result-snippet">Rockstar Games announces Grand Theft Auto VI is now available for PlayStation 5 and Xbox Series X|S.</td>
    <a class="result-link" href="https://www.take2games.com/ir/news/gta-vi-now-available">Rockstar Games Announces Grand Theft Auto VI Now Available</a>
    <td class="result-snippet">Grand Theft Auto VI is available worldwide for PlayStation 5 and Xbox Series X|S.</td>
    <a class="result-link" href="https://www.rockstargames.com/VI">Grand Theft Auto VI - Rockstar Games</a>
    <td class="result-snippet">Meet Jason and Lucia in Leonida and Vice City.</td>`;

  globalThis.fetch = (async (input) => {
    const url = String(input);
    fetchCalls.push(url);
    if (url.startsWith("https://lite.duckduckgo.com/lite/")) return new Response(searchHtml, { status: 200 });
    if (url.includes("rockstargames.com") || url.includes("take2games.com")) {
      return new Response(`<html><head><meta property="article:published_time" content="2026-11-19T12:00:00Z"></head><article><p>${pageContent}</p></article></html>`, { status: 200 });
    }
    return new Response("", { status: 404 });
  }) as typeof fetch;

  try {
    const results = await searchWeb("GTA 6 Rockstar official release date platforms");
    assert.equal(new URL(fetchCalls[0]!).searchParams.has("df"), false);
    assert.ok(results.some((result) => result.url.includes("rockstargames.com") && result.content?.includes("November 19, 2026")));
    assert.ok(results.some((result) => result.url.includes("take2games.com")));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
