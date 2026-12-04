import test from "node:test";
import assert from "node:assert/strict";
import type OpenAI from "openai";
import {
  answerDirectlyWithGemini,
  chooseMixedIntentFallbackPlan,
  isPotentialMixedRequest,
  needsGeminiRefinement,
  parseGeminiMultiIntentResponse,
} from "../src/discord/ai-gemini-multi-intent.js";
import {
  buildGeminiDirectConsentPrompt,
  buildGeminiRoutingConsentPrompt,
  geminiDirectDecision,
  geminiRoutingDecision,
} from "../src/discord/ai-consent.js";
import { classifyMultiIntentQuestion } from "../src/discord/ai-multi-intent.js";
import {
  isMessageAiCommand,
  parseGeminiCommandInput,
  resolvePersonalCommandLanguage,
  splitDiscordMessage,
} from "../src/discord/message-ai-command-routing.js";
import { botText } from "../src/discord/bot-i18n.js";
import { USER_LANG_LABELS } from "../src/discord/user-lang-store.js";

test("Gemini settings have a dedicated prefix-command alias", () => {
  assert.equal(isMessageAiCommand("gemini"), true);
  assert.equal(isMessageAiCommand("ai"), true);
});

test("Gemini settings use the personal language before the server fallback", () => {
  assert.equal(resolvePersonalCommandLanguage("fr", "en"), "fr");
  assert.equal(resolvePersonalCommandLanguage(undefined, "fr"), "fr");
  assert.match(botText("fr", "languageAlready", USER_LANG_LABELS.fr), /Ta langue est déjà réglée/u);
});

test("Gemini command parsing keeps settings and free-form questions distinct", () => {
  assert.deepEqual(parseGeminiCommandInput(["on"]), { type: "setting", value: "on" });
  assert.deepEqual(parseGeminiCommandInput(["off"]), { type: "setting", value: "off" });
  assert.deepEqual(parseGeminiCommandInput(["status"]), { type: "setting", value: "status" });
  assert.deepEqual(parseGeminiCommandInput(["reset"]), { type: "setting", value: "reset" });
  assert.deepEqual(parseGeminiCommandInput(["Comment", "tu", "vas", "?"]), {
    type: "question",
    text: "Comment tu vas ?",
  });
});

test("direct Gemini answers ordinary questions without unnecessary web search", async () => {
  let sentMessages: unknown;
  let searchCalled = false;
  const fakeClient = {
    chat: {
      completions: {
        create: async (request: { messages: unknown; model: string }) => {
          assert.equal(request.model, "gemini-3.1-flash-lite");
          sentMessages = request.messages;
          return { choices: [{ message: { content: "Ça va bien, merci !" } }] };
        },
      },
    },
  } as unknown as OpenAI;

  const result = await answerDirectlyWithGemini(
    "Comment tu vas ?",
    { authorName: "Maxime", createdAt: new Date("2026-12-04T08:41:00.000Z") },
    fakeClient,
    async () => {
      searchCalled = true;
      return [];
    },
  );
  assert.deepEqual(result, { ok: true, answer: "Ça va bien, merci !", sources: [], searched: false });
  assert.equal(searchCalled, false);
  assert.equal(Array.isArray(sentMessages) && sentMessages.length, 1);
  const sentContent = Array.isArray(sentMessages)
    ? (sentMessages[0] as { content: string }).content
    : "";
  assert.match(sentContent, /author=Maxime; sent_at=2026-12-04T08:41:00\.000Z/);
  assert.match(sentContent, /Comment tu vas \?/);
  assert.match(sentContent, /Answer every independent part/);
});

test("direct Gemini searches current facts, passes evidence to Gemini, and returns source links", async () => {
  let searchedQuery = "";
  let sentContent = "";
  const source = {
    title: "Prix officiel",
    url: "https://example.com/prix",
    snippet: "Le prix actuel est publié ici.",
    content: "Prix annoncé par le fabricant.",
  };
  const fakeClient = {
    chat: {
      completions: {
        create: async (request: { messages: Array<{ content: string }> }) => {
          sentContent = request.messages[0]?.content ?? "";
          return { choices: [{ message: { content: "Le prix est indiqué dans la source." } }] };
        },
      },
    },
  } as unknown as OpenAI;

  const result = await answerDirectlyWithGemini(
    "Quel est le prix actuel de ce produit ?",
    { authorName: "Maxime", createdAt: new Date("2026-12-04T08:41:00.000Z") },
    fakeClient,
    async (query, options) => {
      searchedQuery = query;
      assert.deepEqual(options, { verify: true });
      return [source];
    },
  );

  assert.deepEqual(result, { ok: true, answer: "Le prix est indiqué dans la source.", sources: [source], searched: true });
  assert.equal(searchedQuery, "Quel est le prix actuel de ce produit ?");
  assert.match(sentContent, /Web research results/);
  assert.match(sentContent, /https:\/\/example\.com\/prix/);
  assert.match(sentContent, /Prix annoncé par le fabricant/);
});

test("direct Gemini says current facts were not verified when search returns nothing", async () => {
  let sentContent = "";
  const fakeClient = {
    chat: {
      completions: {
        create: async (request: { messages: Array<{ content: string }> }) => {
          sentContent = request.messages[0]?.content ?? "";
          return { choices: [{ message: { content: "Je ne peux pas le confirmer." } }] };
        },
      },
    },
  } as unknown as OpenAI;

  const result = await answerDirectlyWithGemini(
    "Quel est le prix actuel de ce produit ?",
    { authorName: "Maxime", createdAt: new Date() },
    fakeClient,
    async () => [],
  );
  assert.deepEqual(result, { ok: true, answer: "Je ne peux pas le confirmer.", sources: [], searched: true });
  assert.match(sentContent, /no usable sources were returned/);
});

test("direct Gemini does not send personal-history questions to web search", async () => {
  let searchCalled = false;
  const fakeClient = {
    chat: {
      completions: {
        create: async () => ({ choices: [{ message: { content: "Tu l’avais indiqué dans ton message." } }] }),
      },
    },
  } as unknown as OpenAI;
  const result = await answerDirectlyWithGemini(
    "Comment tu sais que je suis née en 2003 ?",
    { authorName: "Maxime", createdAt: new Date() },
    fakeClient,
    async () => {
      searchCalled = true;
      return [];
    },
  );
  assert.equal(searchCalled, false);
  assert.equal(result.ok && result.searched, false);
});

test("long Gemini replies split below Discord's content limit without losing text", () => {
  const fullAnswer = `💎 **Gemini**\n${"Réponse complète. ".repeat(300)}`;
  const chunks = splitDiscordMessage(fullAnswer);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((chunk) => chunk.length <= 2_000));
  assert.equal(chunks.join(""), fullAnswer);
});

test("direct Gemini requests report missing configuration and provider errors without fallback", async () => {
  assert.deepEqual(
    await answerDirectlyWithGemini("Question", { authorName: "Maxime", createdAt: new Date() }, null),
    { ok: false, reason: "not_configured" },
  );
  const failingClient = {
    chat: { completions: { create: async () => { throw new Error("provider unavailable"); } } },
  } as unknown as OpenAI;
  assert.deepEqual(
    await answerDirectlyWithGemini("Question", { authorName: "Maxime", createdAt: new Date() }, failingClient),
    { ok: false, reason: "provider_error" },
  );
});

test("a high-confidence mixed plan keeps time, weather, route, and research separate", () => {
  const result = parseGeminiMultiIntentResponse(JSON.stringify({
    confidence: "high",
    parts: [
      { kind: "time", query: "Quelle heure est-il à Bogota ?" },
      { kind: "transport", query: "Itinéraire de Paris Gare du Nord vers Parc des Expositions Villepinte" },
      { kind: "weather", query: "Météo à Jakarta" },
      { kind: "research", query: "Statistiques vérifiées sur les enseignes de tacos populaires" },
    ],
  }));

  assert.equal(result?.confidence, "high");
  assert.match(result?.plan?.timeQuery ?? "", /Bogota/);
  assert.match(result?.plan?.transportQuery ?? "", /Gare du Nord/);
  assert.match(result?.plan?.weatherQuery ?? "", /Jakarta/);
  assert.match(result?.plan?.researchQueries?.[0] ?? "", /tacos/);
  assert.equal(result?.plan?.questions?.length, 4);
});

test("low-confidence and malformed plans cannot direct live modules", () => {
  assert.equal(parseGeminiMultiIntentResponse(JSON.stringify({
    confidence: "low",
    parts: [
      { kind: "time", query: "Quelle heure ?" },
      { kind: "weather", query: "Météo quelque part" },
    ],
  }))?.plan, null);
  assert.equal(parseGeminiMultiIntentResponse("{not json"), null);
  assert.equal(parseGeminiMultiIntentResponse(JSON.stringify({
    confidence: "high",
    parts: [
      { kind: "transport", query: "Cherche mes messages privés" },
      { kind: "weather", query: "Météo à Paris" },
    ],
  }))?.plan, null);
});

test("an uncertain Gemini split preserves the local plan or lets the normal assistant continue", () => {
  const local = classifyMultiIntentQuestion("Météo à Paris demain, quelle heure est-il à Tokyo et quel est le prochain match du PSG ?");
  assert.ok(local);
  assert.equal(
    chooseMixedIntentFallbackPlan({ confidence: "low", plan: null }, local),
    local,
  );
  assert.equal(chooseMixedIntentFallbackPlan({ confidence: "low", plan: null }, null), null);
});

test("the cheap local candidate check leaves ordinary single-topic questions alone", () => {
  assert.equal(isPotentialMixedRequest("Quelle heure est-il à Bogota ?"), false);
  assert.equal(isPotentialMixedRequest("Météo à Paris demain ?"), false);
  assert.equal(isPotentialMixedRequest("Quelle heure est-il à Bogota, puis la météo à Paris ?"), true);
});

test("Gemini refines an under-split route but not a fully covered three-topic request", () => {
  const routeQuestion = "Dis-moi quelle heure il est à Bogota, dis-moi le trajet entre Paris Gare du Nord et Parc des Expositions Villepinte, et donne-moi la météo à Jakarta s’il te plaît";
  const routePlan = classifyMultiIntentQuestion(routeQuestion);
  assert.equal(needsGeminiRefinement(routeQuestion, routePlan), true);

  const coveredQuestion = "Météo à Paris demain, quelle heure est-il à Tokyo et quel est le prochain match du PSG en Ligue 1 ?";
  assert.equal(needsGeminiRefinement(coveredQuestion, classifyMultiIntentQuestion(coveredQuestion)), false);
});

test("Gemini routing requires a separate opt-in; unknown and declined choices stay on Groq", () => {
  assert.equal(geminiRoutingDecision("accepted"), "gemini");
  assert.equal(geminiRoutingDecision("unknown"), "ask");
  assert.equal(geminiRoutingDecision("declined"), "groq");
});

test("direct Gemini calls require their own accepted consent", () => {
  assert.equal(geminiDirectDecision("accepted"), "gemini");
  assert.equal(geminiDirectDecision("unknown"), "ask");
  assert.equal(geminiDirectDecision("declined"), "blocked");
});

test("Gemini routing consent prompt binds its choices to the requester and keeps the current request on Groq", () => {
  const prompt = buildGeminiRoutingConsentPrompt("user-42", "fr");
  assert.match(prompt.embeds[0]?.data.description ?? "", /Cette demande-ci reste traitée avec le découpage local et Groq/);
  const buttons = prompt.components[0]?.toJSON().components ?? [];
  assert.equal(buttons[0]?.custom_id, "ai_gemini_consent:yes:fr:user-42");
  assert.equal(buttons[1]?.custom_id, "ai_gemini_consent:no:fr:user-42");
});

test("direct Gemini consent is separate and does not send the current question before approval", () => {
  const prompt = buildGeminiDirectConsentPrompt("user-42", "fr");
  assert.match(prompt.embeds[0]?.data.description ?? "", /nom affiché sur Discord/);
  assert.match(prompt.embeds[0]?.data.description ?? "", /heure d’envoi \(UTC\)/);
  assert.match(prompt.embeds[0]?.data.description ?? "", /moteur de recherche web/);
  assert.match(prompt.embeds[0]?.data.description ?? "", /Rien ne sera envoyé avant ton accord/);
  const buttons = prompt.components[0]?.toJSON().components ?? [];
  assert.equal(buttons[0]?.custom_id, "ai_gemini_direct_consent:yes:fr:user-42");
  assert.equal(buttons[1]?.custom_id, "ai_gemini_direct_consent:no:fr:user-42");
});
