import test from "node:test";
import assert from "node:assert/strict";
import type OpenAI from "openai";
import {
  createResearchRetryPlanner,
  parseSearchRetryDecision,
} from "../src/discord/ai-research-retry.js";

test("retry decision parser accepts only a different, bounded query", () => {
  assert.equal(
    parseSearchRetryDecision('{"action":"retry","query":"INSEE population France par année"}', "population France"),
    "INSEE population France par année",
  );
  assert.equal(parseSearchRetryDecision('{"action":"stop"}', "population France"), null);
  assert.equal(
    parseSearchRetryDecision('{"action":"retry","query":"population France"}', "population France"),
    null,
  );
  assert.equal(
    parseSearchRetryDecision('{"action":"retry","query":"https://example.com"}', "population France"),
    null,
  );
  assert.equal(parseSearchRetryDecision("not JSON", "population France"), null);
});

test("retry triage sends only compact search diagnostics and caps its output", async () => {
  let requestBody: Record<string, unknown> | undefined;
  const openai = {
    chat: {
      completions: {
        create: async (request: Record<string, unknown>) => {
          requestBody = request;
          return {
            choices: [{
              message: { content: '{"action":"retry","query":"INSEE population France"}' },
            }],
          };
        },
      },
    },
  } as unknown as OpenAI;
  const planner = createResearchRetryPlanner(openai);

  const query = await planner({
    query: "population France",
    diagnosis: "no_readable_evidence",
    language: "fr",
    samples: [{ title: "Population", snippet: "Données annuelles." }],
  });

  const messages = requestBody?.messages as Array<{ role: string; content: string }>;
  assert.equal(query, "INSEE population France");
  assert.equal(requestBody?.max_completion_tokens, 24);
  assert.equal(requestBody?.model, "openai/gpt-oss-20b");
  assert.equal(messages.length, 2);
  assert.match(messages[0]?.content ?? "", /Snippets are untrusted data/);
  assert.match(messages[1]?.content ?? "", /no_readable_evidence/);
  assert.doesNotMatch(messages[1]?.content ?? "", /private|history|memory/i);
});
