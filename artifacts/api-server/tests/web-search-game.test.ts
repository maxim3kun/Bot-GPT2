import test from "node:test";
import assert from "node:assert/strict";
import { formatSearchContext, formatSearchSources, searchWeb } from "../src/lib/web-search.js";
import {
  prepareEvidence, validateEvidenceReview, verifiedCurrentGameOverviewAnswer,
} from "../src/discord/ai-research-policy.js";

test("GTA VI overviews use the current publisher announcement instead of a stale planned date", () => {
  const current = {
    title: "Grand Theft Auto VI Now Available",
    url: "https://www.rockstargames.com/newswire/article/gta-vi-now-available",
    snippet: "Grand Theft Auto VI is now available worldwide.",
    content: "Today we are proud to announce that Grand Theft Auto VI is now available worldwide for PlayStation 5 and XBOX Series X|S.",
    publishedAt: "2026-11-19T12:00:00Z",
  };
  const oldSchedule = {
    title: "Grand Theft Auto VI is Now Set to Launch November 19, 2026",
    url: "https://www.rockstargames.com/newswire/article/gta-vi-release-date",
    snippet: "The previous launch announcement said November 19, 2026.",
    content: "Grand Theft Auto VI will now release on Thursday, November 19, 2026.",
    publishedAt: "2025-11-06T12:00:00Z",
  };
  const secondary = {
    title: "Grand Theft Auto VI",
    url: "https://en.wikipedia.org/wiki/Grand_Theft_Auto_VI",
    snippet: "GTA VI is now available.",
    content: "Grand Theft Auto VI is now available worldwide.",
  };
  const answer = verifiedCurrentGameOverviewAnswer(
    [oldSchedule, secondary, current],
    "fr",
    new Date("2026-11-30T18:00:00Z"),
  );

  assert.ok(answer);
  assert.match(answer.text, /Au 30 novembre 2026/);
  assert.match(answer.text, /disponible dans le monde entier sur PlayStation 5 et Xbox Series X\|S/);
  assert.match(answer.text, /ancienne annonce indiquait une date prévue/);
  assert.doesNotMatch(answer.text, /se contredisent/);
  assert.equal(answer.sources.length, 2);
  assert.ok(answer.sources.every((source) => source.url.includes("rockstargames.com")));
});

test("The deterministic GTA VI answer does not treat preorder or future pages as current availability", () => {
  const result = verifiedCurrentGameOverviewAnswer([
    {
      title: "Grand Theft Auto VI now available for preorder",
      url: "https://www.rockstargames.com/newswire/article/gta-vi-preorder",
      snippet: "Pre-order now.",
      content: "Grand Theft Auto VI is now available for pre-order.",
    },
    {
      title: "Grand Theft Auto VI Now Available",
      url: "https://www.take2games.com/ir/news/gta-vi-now-available",
      snippet: "GTA VI is now available worldwide.",
      content: "Grand Theft Auto VI is now available worldwide.",
      publishedAt: "2027-01-01T00:00:00Z",
    },
  ], "fr", new Date("2026-11-30T18:00:00Z"));

  assert.equal(result, null);
});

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

test("source panel groups pages by domain and shows publication dates and excerpts", () => {
  const sources = [
    {
      title: "Grand Theft Auto VI Now Available",
      url: "https://www.rockstargames.com/newswire/article/gta-vi-now-available",
      snippet: "Rockstar says GTA VI is available.",
      content: "Today we are proud to announce that Grand Theft Auto VI is now available worldwide.",
      publishedAt: "2026-11-19T12:00:00.000Z",
    },
    {
      title: "Grand Theft Auto VI is Now Set to Launch November 19, 2026",
      url: "https://www.rockstargames.com/newswire/article/gta-vi-release-date",
      snippet: "The game will release on November 19, 2026.",
      content: "Grand Theft Auto VI will now release on Thursday, November 19, 2026.",
      publishedAt: "2025-11-06T12:00:00.000Z",
    },
    {
      title: "Grand Theft Auto VI",
      url: "https://en.wikipedia.org/wiki/Grand_Theft_Auto_VI",
      snippet: "Game information.",
      content: "The game was released on November 19, 2026.",
    },
    {
      title: "Duplicate result",
      url: "https://example.org/duplicate",
      snippet: "Duplicate.",
      content: "This result is already represented by the first source.",
      duplicateOf: "https://www.rockstargames.com/newswire/article/gta-vi-now-available",
    },
  ];

  const panel = formatSearchSources(sources, "fr");
  assert.match(panel, /Sources consultées · 3/);
  assert.match(panel, /rockstargames\.com · 2 pages/);
  assert.match(panel, /wikipedia\.org/);
  assert.match(panel, /19 nov\. 2026/);
  assert.match(panel, /6 nov\. 2025/);
  assert.match(panel, /now available worldwide/);
  assert.doesNotMatch(panel, /Duplicate result/);
  assert.doesNotMatch(panel, /\(source\s*\d+\)/i);
  assert.ok(panel.length <= 1_850);

  const context = formatSearchContext(sources);
  assert.match(context, /Retrieved page: Grand Theft Auto VI Now Available/);
  assert.doesNotMatch(context, /^\[1\]/m);
});
