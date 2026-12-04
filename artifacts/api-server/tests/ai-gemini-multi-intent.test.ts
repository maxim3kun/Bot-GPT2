import test from "node:test";
import assert from "node:assert/strict";
import type OpenAI from "openai";
import {
  answerDirectlyWithGemini,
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

test("direct Gemini requests send one user message with the current question and requested Discord context", async () => {
  let sentMessages: unknown;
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
  );
  assert.deepEqual(result, { ok: true, answer: "Ça va bien, merci !" });
  assert.deepEqual(sentMessages, [
    { role: "user", content: "[Discord message context: author=Maxime; sent_at=2026-12-04T08:41:00.000Z]\n\nComment tu vas ?" },
  ]);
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
  assert.match(prompt.embeds[0]?.data.description ?? "", /heure d’envoi du message \(UTC\)/);
  assert.match(prompt.embeds[0]?.data.description ?? "", /ne sera pas envoyée/);
  const buttons = prompt.components[0]?.toJSON().components ?? [];
  assert.equal(buttons[0]?.custom_id, "ai_gemini_direct_consent:yes:fr:user-42");
  assert.equal(buttons[1]?.custom_id, "ai_gemini_direct_consent:no:fr:user-42");
});
