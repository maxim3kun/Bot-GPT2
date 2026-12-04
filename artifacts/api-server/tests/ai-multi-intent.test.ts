import test from "node:test";
import assert from "node:assert/strict";
import { classifyAiMessage, currentTimeAnswer, requestedTimePlace, resolveTimeZone } from "../src/discord/ai-router.js";
import { classifyMultiIntentQuestion } from "../src/discord/ai-multi-intent.js";

test("combined weather, time, and football requests are routed together", () => {
  const question = "Météo à Paris demain, quelle heure est-il à Tokyo et quel est le prochain match du PSG en Ligue 1 ?";
  const plan = classifyMultiIntentQuestion(question);

  assert.ok(plan);
  assert.match(plan.weatherQuery!, /Paris/);
  assert.match(plan.timeQuery!, /Tokyo/);
  assert.match(plan.footballQuery, /PSG/);
  assert.deepEqual(classifyAiMessage(question), {
    intent: "time",
    needsResearch: true,
    needsConfirmation: false,
  });
});

test("weather and football can be combined without a clock question", () => {
  const question = "Donne la météo à Montréal demain et le prochain match du PSG.";
  const plan = classifyMultiIntentQuestion(question);

  assert.ok(plan);
  assert.ok(plan.weatherQuery);
  assert.equal(plan.timeQuery, undefined);
  assert.equal(classifyAiMessage(question).needsResearch, true);
});

test("English multi-topic questions keep their separate tool queries", () => {
  const question = "What's the weather in Paris tomorrow, what time is it in Tokyo, and when does Arsenal play in the Premier League?";
  const plan = classifyMultiIntentQuestion(question);

  assert.ok(plan);
  assert.match(plan.weatherQuery!, /Paris/);
  assert.match(plan.timeQuery!, /Tokyo/);
  assert.doesNotMatch(plan.footballQuery, /weather|Tokyo|tomorrow/i);
  assert.match(plan.footballQuery, /Arsenal/);
});

test("time, weather, and a separate ranking question are split into independent topics", () => {
  const question = "Merci et peux-tu me dire l’heure qu’il est au Brésil, puis la météo à Paris et me dire quelles enseignes de tacos sont les plus populaires et me faire un classement ?";
  const plan = classifyMultiIntentQuestion(question);

  assert.ok(plan);
  assert.match(plan.timeQuery!, /heure qu.il est au Brésil/i);
  assert.match(plan.weatherQuery!, /météo à Paris/i);
  assert.match(plan.researchQueries?.[0] ?? "", /tacos.*populaires.*classement/i);
  assert.deepEqual(plan.questions?.map((part) => part.kind), ["time", "weather", "research"]);
  assert.match(plan.questions?.[0]?.query ?? "", /Brésil/i);
  assert.match(plan.questions?.[1]?.query ?? "", /Paris/i);
  assert.match(plan.questions?.[2]?.query ?? "", /tacos/i);
  assert.equal(classifyAiMessage(question).intent, "time");
  assert.equal(classifyAiMessage(question).needsResearch, true);
  assert.equal(requestedTimePlace(question), "bresil");
  assert.equal(resolveTimeZone("Brésil"), "America/Sao_Paulo");
  assert.match(currentTimeAnswer(question, null, "fr"), /Brasília.*plusieurs fuseaux horaires/);
});

test("single-topic questions remain on their existing paths", () => {
  assert.equal(classifyMultiIntentQuestion("Quelle météo fera-t-il à Paris demain ?"), null);
  assert.equal(classifyMultiIntentQuestion("Quel est le prochain match du PSG en Ligue 1 ?"), null);
  assert.equal(classifyMultiIntentQuestion("Quelle heure est-il à Tokyo ?"), null);
  assert.equal(classifyMultiIntentQuestion("À quelle heure joue le PSG en Ligue 1 ?"), null);
  assert.equal(classifyMultiIntentQuestion("Quelle heure est-il et parlons de football ?"), null);
});
