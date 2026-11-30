import test from "node:test";
import assert from "node:assert/strict";
import { searchWeb } from "../src/lib/web-search.js";
import { prepareEvidence, validateEvidenceReview } from "../src/discord/ai-research-policy.js";

test("GTA VI searches do not use the seven-day news window and keep publisher evidence", async () => {
  const originalFetch = globalThis.fetch;
  const fetchCalls: string[] = [];
  const releaseContent = "Today we are proud to announce that Grand Theft Auto VI is now available worldwide for PlayStation 5 and XBOX Series X|S.";
  const dateContent = "Hi everyone, Grand Theft Auto VI will now release on Thursday, November 19, 2026. These extra months will allow us to finish the game with the level of polish you expect.";
  const pageContent = "Rockstar Games announced that the Grand Theft Auto VI release is now available worldwide. ".repeat(12);
  const searchHtml = `
    <a class="result-link" href="https://www.rockstargames.com/newswire/article/gta-vi-now-available">Grand Theft Auto VI Now Available</a>
    <td class="result-snippet">Rockstar Games announces Grand Theft Auto VI is now available for PlayStation 5 and Xbox Series X|S.</td>
    <a class="result-link" href="https://www.take2games.com/ir/news/gta-vi-now-available">Rockstar Games Announces Grand Theft Auto VI Now Available</a>
    <td class="result-snippet">Grand Theft Auto VI is available worldwide for PlayStation 5 and Xbox Series X|S.</td>
    <a class="result-link" href="https://www.rockstargames.com/newswire/article/gta-vi-release-date">Grand Theft Auto VI is Now Set to Launch November 19, 2026</a>
    <td class="result-snippet">Grand Theft Auto VI will now release on Thursday, November 19, 2026.</td>`;

  globalThis.fetch = (async (input) => {
    const url = String(input);
    fetchCalls.push(url);
    if (url.startsWith("https://lite.duckduckgo.com/lite/")) return new Response(searchHtml, { status: 200 });
    if (url.includes("rockstargames.com/newswire/article/gta-vi-now-available")) {
      return new Response(`<html><head><meta name="description" content="${releaseContent}"></head><main><h1>Grand Theft Auto VI Now Available</h1></main></html>`, { status: 200 });
    }
    if (url.includes("rockstargames.com/newswire/article/gta-vi-release-date")) {
      return new Response(`<html><head><meta property="og:description" content="${dateContent}"><meta property="article:published_time" content="2025-11-06T12:00:00Z"></head><main><h1>Grand Theft Auto VI is Now Set to Launch November 19, 2026</h1></main></html>`, { status: 200 });
    }
    if (url.includes("take2games.com")) {
      return new Response(`<html><head><meta name="description" content="Investor relations information"></head><main><p>${pageContent}</p></main></html>`, { status: 200 });
    }
    return new Response("", { status: 404 });
  }) as typeof fetch;

  try {
    const results = await searchWeb("GTA 6 Rockstar official release date platforms");
    assert.equal(new URL(fetchCalls[0]!).searchParams.has("df"), false);
    const evidence = prepareEvidence(results, Date.parse("2026-11-30T12:00:00Z"), "GTA 6 Rockstar official release date platforms");
    const availability = evidence.find((result) => result.content?.includes("available worldwide for PlayStation 5 and XBOX Series X|S"));
    const releaseDate = evidence.find((result) => result.content?.includes("Thursday, November 19, 2026"));
    assert.ok(availability);
    assert.ok(releaseDate);
    assert.ok(results.some((result) => result.url.includes("take2games.com")));
    const reviewed = validateEvidenceReview(JSON.stringify({
      status: "supported",
      supported: [
        { segment: 1, citations: [{ source: 1, quote: releaseContent }] },
        { segment: 2, citations: [{ source: 2, quote: "Grand Theft Auto VI will now release on Thursday, November 19, 2026." }] },
      ],
    }), ["GTA VI est disponible sur PS5 et Xbox Series X|S.", "La sortie a eu lieu le 19 novembre 2026."], [availability, releaseDate], "fr");
    assert.equal(reviewed.status, "supported");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
