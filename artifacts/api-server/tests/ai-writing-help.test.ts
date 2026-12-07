import assert from "node:assert/strict";
import test from "node:test";
import type OpenAI from "openai";
import {
  classifyAiMessage,
  isAmbiguousWritingResearchRequest,
  isWritingHelpRequest,
} from "../src/discord/ai-router.js";
import { createReliableCompletion } from "../src/discord/ai-reliable-completion.js";
import { buildWritingHelpMessages, WRITING_HELP_SYSTEM_PROMPT } from "../src/discord/ai-writing-help.js";

test("explicit wording help uses the creative route without web research", () => {
  const prompt = "Honnêtement, c’est assez rare et quand c’est le cas, comment je pourrais mieux dire ?";
  assert.equal(isWritingHelpRequest(prompt), true);
  assert.deepEqual(classifyAiMessage(prompt), {
    intent: "creative",
    needsResearch: false,
    needsConfirmation: false,
  });
  const quotedResearchContext = [
    "Honnêtement, j'attendais quelque chose inconsciemment en retour.",
    "J'ai essayé de vérifier le football sur Internet, mais je n'ai trouvé aucune source.",
    "Dis moi comment je pourrais mieux dire ?",
  ].join("\n");
  assert.equal(isWritingHelpRequest(quotedResearchContext), true);
  assert.equal(isAmbiguousWritingResearchRequest(quotedResearchContext), false);
  assert.equal(
    isAmbiguousWritingResearchRequest("Reformule cette phrase sur le score du match."),
    false,
  );
  assert.equal(
    isAmbiguousWritingResearchRequest("Reformule cette phrase et vérifie aussi le score du match."),
    true,
  );
  assert.equal(isWritingHelpRequest("Reformule cette phrase pour qu’elle soit plus naturelle."), true);
  const chartRequest = "Fais-moi un graphique sur la population française";
  assert.equal(isWritingHelpRequest(chartRequest), false);
  assert.equal(classifyAiMessage(chartRequest).intent, "research");
});

test("compact writing completion sends only the short prompt and current request", async () => {
  const userText = "Comment je pourrais mieux dire : j’attendais quelque chose ?";
  const messages = buildWritingHelpMessages(userText);
  assert.deepEqual(messages, [
    { role: "system", content: WRITING_HELP_SYSTEM_PROMPT },
    { role: "user", content: userText },
  ]);

  const requests: Record<string, unknown>[] = [];
  const fakeOpenAI = {
    chat: {
      completions: {
        create: async (request: Record<string, unknown>) => {
          requests.push(request);
          return {
            choices: [{
              index: 0,
              finish_reason: "stop",
              message: { role: "assistant", content: "J’attendais une réponse." },
            }],
          };
        },
      },
    },
  } as unknown as OpenAI;

  await createReliableCompletion(fakeOpenAI, {
    model: "openai/gpt-oss-120b",
    promptMode: "compact-writing",
    max_completion_tokens: 180,
    currentUserText: userText,
    responseLanguage: "fr",
    messages,
  });

  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0]?.messages, messages);
  assert.equal(requests[0]?.max_completion_tokens, 180);
  assert.equal(Object.hasOwn(requests[0] ?? {}, "tools"), false);
  assert.equal(Object.hasOwn(requests[0] ?? {}, "parallel_tool_calls"), false);
});
