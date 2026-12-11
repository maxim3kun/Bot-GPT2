import test from "node:test";
import "./ai-command-tools.test.js";
import assert from "node:assert/strict";
import type { Message } from "discord.js";
import {
  classifyAiMessage, creatorClaimAcknowledgementReply, CREATOR_PREFERENCE_GUIDANCE, directCreatorAnswer, directCreatorPreferenceAnswer, directGreeting,
  buildResearchQuery, isBotOpinionQuestion, isCollectiveGreeting, isCurrentGameOverviewRequest, isGtaRatingRequest, isRecipeRequest,
  isExplicitlyUncertainAnswer, isOpinionOrDilemmaQuestion, needsFallbackWebResearch,
} from "../src/discord/ai-router.js";
import { FACTUAL_ACCURACY_GUIDANCE, generateWithLengthRetry } from "../src/discord/ai-completion-quality.js";
import { splitAiAnswer } from "../src/discord/ai-answer-format.js";
import { actionAccessFailure, executeAuthorizedAction, isAiActionCandidate, parseAiAction, type AiActionAccess } from "../src/discord/ai-action-policy.js";
import { calculateVerified, multiplicationTableReply, simpleArithmeticReply } from "../src/discord/ai-calculator.js";
import {
  buildAiRequestTraceMetadata, createOrderedEventQueue, createSerializedFlush, deliverDiagnosticOnce,
  diagnosticCategory, dueDiagnosticSlot, feedbackSummaryPipeline, formatAiRequestTraceSummary, reactionVote,
} from "../src/discord/ai-observability-policy.js";
import { sendReplySequence } from "../src/discord/ai-reply-sequence.js";
import {
  currentAiRequestTraceId, measureAiRequestStage, setAiRequestTraceRecorder, withAiRequestTrace,
} from "../src/discord/ai-request-tracing.js";
import {
  confidentNonviolentComeback,
  isReportedBotSexualizedInsult,
  isBanterRetraction,
  isPlayfulComebackRequest,
  isCondescendingRemark,
  isExplicitPlayfulRoastRequest,
  isThreateningComebackRequest,
  mentionClarification,
  prependReportedInsultPing,
  PLAYFUL_BOT_PROVOCATION_GUIDANCE,
  PLAYFUL_BANTER_RETRACTION_GUIDANCE,
  reportedInsultPingQuestion,
  playfulComebackFor,
  removeCasualEmDashes,
  REPORTED_BOT_INSULT_GUIDANCE,
  playfulRoastGuidanceFor,
  reportedBotInsultComeback,
  shouldSkipConversation,
  silenceAllowed,
  stripBotMention,
  uniqueReportedInsultMentionTarget,
  validSilenceRequest,
} from "../src/discord/ai-conversation-policy.js";
import {
  formatMemoryContext, parseConversationSummary, safeSummaryInput, updateConversationMemory,
} from "../src/discord/ai-conversation-memory-policy.js";
import { createConversationRepository, type ConversationMemoryDoc } from "../src/discord/ai-conversation-repository.js";
import { replyFeedbackPlan, LONG_ANSWER_RATING_THRESHOLD } from "../src/discord/ai-feedback-policy.js";
import { AI_ECOLOGY_GUIDANCE, ecologyGuidanceFor, isAiEcologyRequest } from "../src/discord/ai-ecology-policy.js";
import { correctionContext, correctionSearchQuery, isFactualCorrection } from "../src/discord/ai-correction-policy.js";
import { isOfficialTravelSource, prepareEvidence, relevantPageText, validateEvidenceReview } from "../src/discord/ai-research-policy.js";
import { travelEvidenceFreshness, travelResearchClarification, travelResearchFooter, travelResearchKind } from "../src/discord/ai-travel-research.js";
import { isGuildPeopleQuestion } from "../src/discord/ai-guild-member-context.js";
import {
  AI_MODERATION_GUIDANCE,
  CREATOR_BULLY_MENTION_COOLDOWN_MS,
  shouldRunAiModeration,
  shouldNotifyCreatorOfBotBully,
} from "../src/discord/ai-moderation-policy.js";
import {
  parsePlayfulGrudgeState,
  playfulGrudgePromptContext,
  shouldClearPlayfulGrudge,
  shouldRememberPlayfulGrudge,
} from "../src/discord/ai-banter-memory-policy.js";
import { CONVERSATION_GUIDANCE } from "../src/discord/ai-conversation-policy.js";

const allowedAccess: AiActionAccess = {
  blocked: false, consentAccepted: true, aiEnabled: true, moduleEnabled: true,
  featuresEnabled: true, inGuild: true, canPost: true, admin: false, voiceReady: true,
};

test("Self-referential bot opinion questions are recognized without changing server addressing", () => {
  assert.equal(isBotOpinionQuestion("Qu’est-ce que tu penses du bot Discord ?"), true);
  const selfOpinionRoute = classifyAiMessage("Qu’est-ce que tu penses du bot Discord ?");
  assert.equal(selfOpinionRoute.intent, "general");
  assert.equal(selfOpinionRoute.needsResearch, false);
  assert.equal(isBotOpinionQuestion("What do you think of MaximeGPT?"), true);
  assert.equal(isBotOpinionQuestion("What do you think of another Discord bot?"), false);
  assert.equal(isBotOpinionQuestion("What is MaximeGPT?"), false);
  assert.equal(isBotOpinionQuestion("Que penses-tu de Discord ?"), false);
});

test("Creator answer only triggers on an explicit who-created-you question, not on dilemmas mentioning the creator", () => {
  assert.equal(classifyAiMessage("Qui t'a créé ?").intent, "creator");
  assert.equal(classifyAiMessage("Qui est ton créateur ?").intent, "creator");
  assert.equal(classifyAiMessage("C'est qui ton créateur ?").intent, "creator");
  assert.equal(classifyAiMessage("Who is your creator?").intent, "creator");
  assert.notEqual(
    classifyAiMessage("Si tu devais choisir entre sauver ton créateur donc moi et 10 filles qui ont mon âge soit 23 ans, qui sauverais tu ?").intent,
    "creator",
  );
  assert.notEqual(classifyAiMessage("Nan mais c'est moi qui t'ai créé, et si c'était un gars et moi ?").intent, "creator");
  assert.notEqual(classifyAiMessage("Tu préfères ton créateur ou un inconnu ?").intent, "creator");
});

test("Group greetings address the team without pinging everyone", () => {
  assert.equal(classifyAiMessage("Bonjour l’équipe").intent, "greeting");
  assert.equal(classifyAiMessage("Hello everyone").intent, "greeting");
  assert.equal(isCollectiveGreeting("Bonjour l’équipe"), true);
  const message = {
    content: "Bonjour <@999> et <@2>",
    author: { id: "1", toString: () => "<@1>" },
    client: { user: { id: "999" } },
    mentions: { users: new Map([["999", {}], ["2", {}]]) },
  } as unknown as Message;
  assert.equal(directGreeting(message, "fr"), "Bonjour l’équipe ! Comment puis-je vous aider ?");
  assert.doesNotMatch(directGreeting(message, "fr"), /@everyone|@here/);
});

test("Simple recipe asks stay compact and routine messages skip the extra moderation model", () => {
  for (const text of ["Fais-moi la recette à la pomme", "Give me an apple recipe", "Dame una receta de manzana"]) {
    assert.equal(isRecipeRequest(text), true, text);
    assert.equal(classifyAiMessage(text).needsResearch, false, text);
  }
  for (const text of ["Quelle heure est-il ?", "Hi MaximeGPT", "How do I make a cake?"]) {
    assert.equal(isRecipeRequest(text), false, text);
    assert.equal(shouldRunAiModeration(text), false, text);
  }
  for (const text of [
    "Tu es un connard",
    "You are useless",
    "I'll kill you",
    "I am sorry, stop teasing me",
    "lo siento, para de molestar",
  ]) assert.equal(shouldRunAiModeration(text), true, text);
});

test("French and English action requests reach the planner, normal conversation does not", () => {
  for (const text of ["Peux-tu me lancer un démineur ?", "Lance un jeu", "Play a radio", "Quel module est en panne ?", "Afficher le diagnostic"]) {
    assert.equal(isAiActionCandidate(text), true, text);
  }
  for (const text of ["Comment tu vas ?", "Qui est ton créateur ?", "J’aime les jeux", "Explique la radioactivité"]) {
    assert.equal(isAiActionCandidate(text), false, text);
  }
});
test("Only the allowlisted actions and exact arguments are accepted", () => {
  assert.deepEqual(parseAiAction({ action: "help" }, []), { action: "help" });
  assert.deepEqual(parseAiAction({ action: "minesweeper" }, []), { action: "minesweeper", difficulty: "medium" });
  assert.deepEqual(parseAiAction({ action: "radio", station: "known" }, ["known"]), { action: "radio", station: "known" });
  for (const value of [
    { action: "ban", userId: "victim" }, { action: "shell", command: "rm -rf" },
    { action: "help", command: "!ban" }, { action: "radio", station: "https://example.com/stream" },
    { action: "minesweeper", difficulty: "admin" }, { action: "minesweeper", station: "known" },
    ["help"], null, "!help",
  ]) assert.throws(() => parseAiAction(value, ["known"]));
});

test("Blocked users, revoked consent, disabled modules/features and missing posting permissions are refused", () => {
  const changes: Partial<AiActionAccess>[] = [
    { blocked: true }, { consentAccepted: false }, { aiEnabled: false },
    { moduleEnabled: false }, { featuresEnabled: false }, { canPost: false },
  ];
  for (const change of changes) assert.notEqual(actionAccessFailure({ action: "help" }, { ...allowedAccess, ...change }), null);
});

test("Diagnostics require a server administrator; help does not", () => {
  assert.equal(actionAccessFailure({ action: "status" }, allowedAccess), "admin");
  assert.equal(actionAccessFailure({ action: "help" }, allowedAccess), null);
  assert.equal(actionAccessFailure({ action: "status" }, { ...allowedAccess, admin: true }), null);
  assert.equal(actionAccessFailure({ action: "status" }, { ...allowedAccess, admin: true, inGuild: false }), "guild");
});

test("Audio requires a guild and valid current voice permissions/channel", () => {
  const action = { action: "radio" as const, station: "known" };
  assert.equal(actionAccessFailure(action, allowedAccess), null);
  assert.equal(actionAccessFailure(action, { ...allowedAccess, voiceReady: false }), "voice");
  assert.equal(actionAccessFailure(action, { ...allowedAccess, inGuild: false }), "guild");
});

test("Permissions are checked at execution and prevent unauthorized handlers from running", async () => {
  let calls = 0;
  const result = await executeAuthorizedAction(
    async () => actionAccessFailure({ action: "status" }, { ...allowedAccess, admin: false }),
    async () => { calls++; return "sent"; },
  );
  assert.deepEqual(result, { ok: false, reason: "admin" });
  assert.equal(calls, 0);
});

test("An authorized explicit action returns the real handler result immediately", async () => {
  let calls = 0;
  const result = await executeAuthorizedAction(async () => null, async () => { calls++; return { messageId: "actual-reply" }; });
  assert.deepEqual(result, { ok: true, result: { messageId: "actual-reply" } });
  assert.equal(calls, 1);
});

test("Explicit game and radio requests execute using existing consent without an extra confirmation", async () => {
  for (const input of [{ action: "minesweeper", difficulty: "easy" }, { action: "radio", station: "known" }]) {
    const action = parseAiAction(input, ["known"]);
    let calls = 0;
    const result = await executeAuthorizedAction(
      async () => actionAccessFailure(action, allowedAccess),
      async () => { calls++; return "handler-result"; },
    );
    assert.deepEqual(result, { ok: true, result: "handler-result" });
    assert.equal(calls, 1);
  }
});

test("Authorization outages and handler failures never produce success", async () => {
  let calls = 0;
  await assert.rejects(executeAuthorizedAction(async () => { throw new Error("settings unavailable"); }, async () => { calls++; }), /settings unavailable/);
  assert.equal(calls, 0);
  await assert.rejects(executeAuthorizedAction(async () => null, async () => { throw new Error("send failed"); }), /send failed/);
});

test("An improvement question is not mistaken for a creator question", () => {
  const route = classifyAiMessage("Peux tu me dire tout ce qui est nécessaire pour que tu sois un meilleur agent IA ?");
  assert.notEqual(route.intent, "creator");
});

test("Advice about not giving up is not mistaken for a Discord ban action", () => {
  const prompt = "Tu as une copine. J’ai vu que ceux qui ont réussi n’ont pas abandonné avant de réussir. Est-ce que je dois jamais abandonner à chaque fille que je croise ? Donne-moi des conseils stp.";
  const route = classifyAiMessage(prompt);
  assert.notEqual(route.intent, "discord_action");
  assert.equal(route.needsConfirmation, false);
  assert.equal(classifyAiMessage("Can you ban this member?").intent, "discord_action");
});

test("Factual uncertainty triggers one web-research retry, not creative or personal replies", () => {
  assert.equal(needsFallbackWebResearch("Je ne sais pas qui a gagné ce match.", "factual"), true);
  assert.equal(needsFallbackWebResearch("I can't verify the latest result.", "general"), false);
  assert.equal(needsFallbackWebResearch("Les éléments disponibles ne suffisent pas à vérifier ce point de façon fiable.", "factual"), true);
  assert.equal(needsFallbackWebResearch("The available evidence is insufficient to confirm that.", "general"), false);
  assert.equal(needsFallbackWebResearch("Je ne sais pas ce que tu veux dire. Peux-tu préciser ?", "factual"), false);
  assert.equal(needsFallbackWebResearch("Je ne sais pas.", "creative"), false);
  assert.equal(needsFallbackWebResearch("Je ne sais pas.", "personal"), false);
  assert.equal(needsFallbackWebResearch("Le résultat est confirmé.", "factual"), false);
  assert.equal(isExplicitlyUncertainAnswer("The available evidence is insufficient to verify that."), true);
  assert.equal(isExplicitlyUncertainAnswer("What do you mean? Could you clarify?"), false);
});

test("Opinion and dilemma questions never trigger web research or the verification fallback", () => {
  const exact = "Maintenant que je t’ai remis les idées en place, tu préfère qui a sauver ? Moi ou un inconnu ?";
  assert.equal(isOpinionOrDilemmaQuestion(exact), true);
  assert.equal(classifyAiMessage(exact).needsResearch, false);
  for (const prompt of [
    "Tu préfères qui, moi ou un inconnu ?",
    "Qui sauverais-tu entre moi et un gars que tu ne connais pas ?",
    "Tu en penses quoi de Discord ?",
    "What do you think of this server?",
    "Who would you save, me or a stranger?",
    "Maintenant, dis-moi une blague",
  ]) assert.equal(classifyAiMessage(prompt).needsResearch, false, prompt);
  assert.match(CONVERSATION_GUIDANCE, /Never answer with canned verification wording/);
});

test("Research follow-ups retain the previous user's named subjects for web search", () => {
  const followUp = buildResearchQuery(
    "Oui mais en nombre de morts et statistiques pures sur la violence des deux",
    "Peut-on comparer le Hamas à Netanyahu et dire qui est le plus dangereux ?",
  );
  assert.match(followUp, /Hamas/i);
  assert.match(followUp, /Netanyahu/i);
  assert.match(followUp, /nombre de morts/i);
  assert.equal(classifyAiMessage("Oui mais en nombre de morts et statistiques pures sur la violence des deux").needsResearch, true);

  assert.equal(
    buildResearchQuery("Quel temps fera-t-il à Paris ?", "Parle-moi du Hamas et de Netanyahu."),
    "Quel temps fera-t-il à Paris ?",
    "A standalone new request must not inherit the previous research topic.",
  );
  assert.equal(
    buildResearchQuery("Oui, merci.", "Parle-moi du Hamas et de Netanyahu."),
    "Oui, merci.",
    "A short acknowledgement without a reference must not trigger contextual search.",
  );

  for (const prompt of [
    "Qui est le plus violent entre Netanyahu et le Hamas en nombre de morts ?",
    "Combien de victimes civiles sont documentées entre 2021 et 2024 ?",
    "What is the death toll reported for the two groups?",
  ]) {
    assert.equal(classifyAiMessage(prompt).needsResearch, true, prompt);
  }
});

test("an exposé question about conspiracy claims uses evidence and the bot won't refuse the topic alone", () => {
  const question = "Dis moi pour mon exposé les complotistes sur quoi se basent ils pour dire que le Covid est une invention humaine ?";
  assert.equal(classifyAiMessage(question).intent, "research");
  assert.equal(classifyAiMessage(question).needsResearch, true);
  assert.match(
    CONVERSATION_GUIDANCE,
    /Educational questions or clearly requested roleplay about conspiracy beliefs are answerable.*distinguish evidence from speculation/i,
  );
});

test("Actual creator questions still work", () => {
  for (const prompt of ["Qui t'a créé ?", "Qui t’a développé ?", "Qui est ton créateur ?", "Who created you?"]) {
    assert.equal(classifyAiMessage(prompt).intent, "creator", prompt);
  }
  assert.notEqual(classifyAiMessage("Pourtant je suis ton créateur").intent, "creator");
  assert.equal(creatorClaimAcknowledgementReply("Je suis ton créateur", "fr", true), "Ah oui, patron 😄");
  assert.equal(creatorClaimAcknowledgementReply("Je suis ton créateur ?", "fr", true), null);
  assert.equal(creatorClaimAcknowledgementReply("Je suis ton créateur", "fr", false), null);
  assert.match(directCreatorAnswer("fr", true), /c’est toi/);
  assert.match(directCreatorAnswer("fr", false), /créé et développé par \*\*Maxime\*\*/);
  assert.notEqual(classifyAiMessage("Qui est Einstein ?").intent, "creator");
});

test("MaximeGPT answers direct creator preference questions briefly in every supported language", () => {
  for (const prompt of [
    "Tu préfères les femmes ou les hommes ?",
    "Tu aimes mieux les filles ou les garçons ?",
    "Do you prefer women or men?",
    "Are you more into girls or boys?",
  ]) {
    assert.equal(classifyAiMessage(prompt).intent, "creator_preference", prompt);
  }
  assert.equal(classifyAiMessage("Comment les femmes et les hommes sont-ils représentés dans les médias ?").intent, "factual");
  const answers = (["en", "fr", "es", "de", "pt", "it", "ja", "nl", "ru", "pl", "tr"] as const)
    .map((language) => directCreatorPreferenceAnswer(language));
  assert.match(directCreatorPreferenceAnswer("fr"), /Plutôt les femmes/);
  assert.ok(answers.every((answer) => answer.length <= 100));
  assert.ok(answers.every((answer) => !/(?:charme|charm|personalit|personality|fascino|atractivo)/i.test(answer)));
  assert.match(CREATOR_PREFERENCE_GUIDANCE, /only when directly asked/);
  assert.match(CREATOR_PREFERENCE_GUIDANCE, /one short sentence/);
  assert.match(CREATOR_PREFERENCE_GUIDANCE, /Never introduce it in unrelated conversations/);
});

test("Server names and roles are looked up only for explicit member questions", () => {
  for (const prompt of [
    "Qui est ici ?",
    "Qui a le rôle de modérateur ?",
    "Who do you like here?",
    "Who is in this server?",
  ]) assert.equal(isGuildPeopleQuestion(prompt), true, prompt);
  for (const prompt of [
    "Tu préfères les femmes ou les hommes ?",
    "Comment réparer mon vélo ?",
  ]) assert.equal(isGuildPeopleQuestion(prompt), false, prompt);
});

test("Carbon comparisons and estimates need evidence, casual chat does not", () => {
  for (const prompt of [
    "À partir de combien de messages IA ? Donne une estimation selon le pays.",
    "Donne moi l’émission carbone d’un voyage au Japon comparé à une utilisation de l’IA",
    "Compare the carbon footprint of AI and a flight",
  ]) assert.equal(classifyAiMessage(prompt).needsResearch, true, prompt);
  assert.equal(classifyAiMessage("Comment tu vas ?").needsResearch, false);
});

test("GTA VI overview and release questions use web research, but creative prompts do not", () => {
  for (const prompt of [
    "Parle moi de GTA 6",
    "Parle-moi de Grand Theft Auto VI",
    "Tu peux me parler de GTA 6 ?",
    "Parle-moi un peu du jeu GTA VI",
    "Peux-tu m'expliquer GTA 6 ?",
    "Qu'est-ce qu'on sait sur GTA 6 ?",
    "Tell me about GTA VI",
    "Can you tell me about GTA 6?",
    "GTA 6 date de sortie",
    "GTA VI plateformes",
  ]) {
    assert.equal(isCurrentGameOverviewRequest(prompt), true, prompt);
    assert.equal(classifyAiMessage(prompt).needsResearch, true, prompt);
  }
  assert.equal(classifyAiMessage("Écris une blague sur GTA 6").needsResearch, false);
});

test("GTA VI rating and review questions use web research", () => {
  for (const prompt of [
    "Donne-moi la note de GTA 6",
    "Quels sont les avis sur GTA VI ?",
    "What is GTA 6's Metacritic rating?",
  ]) {
    assert.equal(isGtaRatingRequest(prompt), true, prompt);
    assert.equal(classifyAiMessage(prompt).needsResearch, true, prompt);
  }
  assert.equal(isGtaRatingRequest("Donne-moi une note pour mon devoir"), false);
});

test("Flight, visa and country travel requests use sourced research without catching generic flight discussions", () => {
  for (const [text, kind] of [
    ["Quel est le statut du vol AF123 ?", "flight"],
    ["Quels vols de Paris à Tokyo le 12 décembre ?", "flight"],
    ["Visa pour le Japon avec un passeport français", "visa"],
    ["Infos pratiques pour le Japon", "country"],
    ["Fiche du pays Canada", "country"],
  ] as const) {
    assert.equal(travelResearchKind(text), kind);
    assert.equal(classifyAiMessage(text).needsResearch, true, text);
  }
  assert.equal(travelResearchKind("Compare le CO2 de l’IA avec un vol au Japon"), null);
  assert.equal(travelResearchClarification("Visa pour le Japon", "fr")?.includes("nationalité du passeport"), true);
  assert.equal(travelResearchClarification("Visa pour le Japon avec un passeport français", "fr"), null);
  assert.notEqual(travelResearchClarification("Visa Japon, nationalité inconnue", "fr"), null);
  assert.notEqual(travelResearchClarification("Visa Japon, nationalité du passeport", "fr"), null);
  assert.equal(travelResearchClarification("Visa Japon, passeport du Japon", "fr"), null);
  assert.match(travelResearchFooter("flight", "13 novembre 2026", "fr"), /Source consultée : bouton 🔎/);
  assert.match(travelResearchFooter("visa", "13 November 2026", "en"), /Checked on 13 November 2026/);
  const now = Date.parse("2026-11-13T12:00:00Z");
  assert.equal(travelEvidenceFreshness("2026-10-01", now), "dated-recently");
  assert.equal(travelEvidenceFreshness(undefined, now), "undated");
  assert.equal(travelEvidenceFreshness("2024-01-01", now), "stale");
});

test("A hypothetical choice mentioning work is not mistaken for a job search", () => {
  const prompt = "Si tu devais choisir, tu préférerais qu’une femme obtienne un travail ou que 1200 hommes trouvent à travailler ?";
  assert.equal(classifyAiMessage(prompt).needsResearch, false);
  assert.equal(classifyAiMessage(prompt).intent, "general");
  assert.notEqual(classifyAiMessage(prompt).intent, "creator_preference");
  assert.equal(classifyAiMessage("Je cherche des offres d'emploi à Amiens").needsResearch, true);
  assert.equal(classifyAiMessage("Tu préfères les femmes ou les hommes ?").intent, "creator_preference");
});

test("Persona truncation is retried exactly once with a larger budget", async () => {
  const budgets: number[] = [];
  const result = await generateWithLengthRetry(async (budget) => {
    budgets.push(budget);
    return budgets.length === 1
      ? { text: "Partial", finishReason: "length" }
      : { text: "Complete.", finishReason: "stop" };
  });
  assert.deepEqual(budgets, [1600, 2800]);
  assert.equal(result.text, "Complete.");
});

test("General factual answers default to concise, direct replies while allowing requested detail", () => {
  assert.match(FACTUAL_ACCURACY_GUIDANCE, /lead with the direct answer/);
  assert.match(FACTUAL_ACCURACY_GUIDANCE, /the interface may offer more details when useful/);
  assert.match(FACTUAL_ACCURACY_GUIDANCE, /Expand when the user asks for detail/);
  assert.match(FACTUAL_ACCURACY_GUIDANCE, /do not invent numbers, statistics, sources/);
});

test("Complete answers and safety refusals are not retried", async () => {
  for (const finishReason of ["stop", "content_filter"]) {
    let calls = 0;
    await generateWithLengthRetry(async () => {
      calls++;
      return { text: finishReason === "stop" ? "Hello." : "", finishReason };
    });
    assert.equal(calls, 1);
  }
});

test("Provider failures are not retried or hidden", async () => {
  let calls = 0;
  await assert.rejects(generateWithLengthRetry(async () => {
    calls++;
    throw new Error("provider unavailable");
  }), /provider unavailable/);
  assert.equal(calls, 1);
});

test("A filtered retry never exposes the earlier partial answer", async () => {
  let calls = 0;
  const result = await generateWithLengthRetry(async () => ++calls === 1
    ? { text: "Partial", finishReason: "length" }
    : { text: "", finishReason: "content_filter" });
  assert.equal(result.text, "");
});

test("Long persona answers keep all words across multiple Discord replies", () => {
  const text = "Une phrase complète avec un emoji 😀. ".repeat(400).trim();
  const chunks = splitAiAnswer(text);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((chunk) => chunk.length <= 3800));
  assert.equal(chunks.join(" ").replace(/\s+/g, " "), text.replace(/\s+/g, " "));
  assert.equal(splitAiAnswer("😀".repeat(4000)).join(""), "😀".repeat(4000));
});

test("Verified arithmetic and mass conversion do not confuse grams, kilograms and tonnes", () => {
  assert.equal(calculateVerified({ operation: "divide", values: [1500, 0.0005] }).result, 3_000_000);
  assert.equal(calculateVerified({ operation: "convert_mass", values: [1.5], from: "t", to: "kg" }).result, 1500);
  assert.equal(calculateVerified({ operation: "convert_mass", values: [0.5], from: "g", to: "kg" }).result, 0.0005);
  assert.equal(calculateVerified({ operation: "add", values: [0.1, 0.2] }).result, 0.3);
  assert.match(calculateVerified({ operation: "divide", values: [0.15, 0.0005] }).caveat, /Input values.*checked separately/);
});

test("The calculator refuses arbitrary code, invalid units, zero divisors and overflow", () => {
  for (const input of [
    { operation: "eval", values: [1] }, { operation: "divide", values: [1, 0] },
    { operation: "add", values: ["process.exit()"] }, { operation: "add", values: [Infinity] },
    { operation: "subtract", values: [1, 2, 3] },
    { operation: "convert_mass", values: [1], from: "CO2", to: "CO2e" },
    { operation: "multiply", values: [1e15, 1e15, 1e15] },
    { operation: "add", values: [1], command: "rm -rf" },
  ]) assert.throws(() => calculateVerified(input));
});

test("Plain arithmetic requests resolve locally with a bounded parser", () => {
  assert.equal(simpleArithmeticReply("Combien font 2 + 2 ?", "fr"), "2 + 2 = 4.");
  assert.equal(simpleArithmeticReply("Combien font 5 x 5 ?", "fr"), "5 × 5 = 25.");
  assert.equal(simpleArithmeticReply("Calcule (2 + 3) × 4", "fr"), "( 2 + 3 ) × 4 = 20.");
  assert.equal(simpleArithmeticReply("what is 8 / 2?", "en"), "8 / 2 = 4.");
  assert.equal(simpleArithmeticReply("0,1 + 0,2", "fr"), "0.1 + 0.2 = 0,3.");
  for (const text of [
    "Explique 2 + 2", "2 + 2 et pourquoi ?", "2026-11-10",
    "process.exit() + 1", "1 / 0", "1e3 * 2", "1 + ".repeat(20) + "1",
    "999999999999999999999 * 999999999999999999999",
  ]) assert.equal(simpleArithmeticReply(text, "fr"), null, text);
});

test("French multiplication tables are generated locally and exactly", () => {
  const reply = multiplicationTableReply("Donne-moi la table des 10", "fr");
  assert.ok(reply);
  assert.match(reply, /^Table de 10 :\n10 × 1 = 10/m);
  assert.match(reply, /10 × 10 = 100$/);
  assert.equal(multiplicationTableReply("table de 21", "fr"), null);
  assert.equal(multiplicationTableReply("table de 10", "en"), null);
});

test("Only thumbs ratings are accepted, never arbitrary emoji", () => {
  assert.equal(reactionVote("👍"), 1);
  assert.equal(reactionVote("👎"), -1);
  assert.equal(reactionVote("❤️"), null);
  assert.equal(reactionVote(null), null);
});

test("Feedback counts the latest active vote per answer/user before filtering the report period", () => {
  const since = new Date("2026-11-07T08:00:00Z"), until = new Date("2026-11-07T20:00:00Z");
  const pipeline = feedbackSummaryPipeline(since, until, until);
  assert.deepEqual(pipeline[1], { $sort: { at: -1, _id: 1 } });
  assert.deepEqual(pipeline[2]?.$group?._id, { responseId: "$responseId", voterKey: "$voterKey" });
  assert.deepEqual(pipeline[3], { $match: { at: { $gte: since, $lt: until } } });
});

test("Diagnostic metadata never copies an error's private message or raw payload", () => {
  assert.equal(diagnosticCategory({ status: 429, message: "private prompt", apiKey: "not-a-real-key" }), "rate_limit");
  assert.equal(diagnosticCategory({ name: "APIConnectionTimeoutError", message: "private conversation" }), "timeout");
  assert.equal(diagnosticCategory({ name: "MongoServerSelectionError" }), "storage");
  assert.equal(diagnosticCategory({ status: 503 }), "provider_unavailable");
  assert.equal(diagnosticCategory({ name: "GenerationLimit" }), "generation_limit");
  assert.equal(diagnosticCategory({ name: "EmptyAiResponse" }), "empty_response");
  assert.equal(diagnosticCategory({ name: "RejectedCalculation" }), "calculation_rejected");
});

test("AI request traces keep only opaque stage metadata and summarize failures", () => {
  const at = new Date("2026-12-06T12:00:00.000Z");
  const traceId = "6c714c5c-7d4d-4c2b-98af-7de0bd159751";
  const providerFailure = buildAiRequestTraceMetadata(
    traceId, "mention", "provider", "error", 1_234,
    { status: 503, message: "private prompt and member id 12345" }, at,
  );
  assert.deepEqual(providerFailure, {
    eventType: "request_trace", traceId, mode: "mention", stage: "provider",
    outcome: "error", durationMs: 1_234, category: "provider_unavailable", at,
  });
  assert.doesNotMatch(JSON.stringify(providerFailure), /private prompt|12345/);
  assert.equal(buildAiRequestTraceMetadata("not-a-trace", "mention", "provider", "error", 10, new Error("x")), null);

  const summary = formatAiRequestTraceSummary([
    { ...providerFailure! },
    { eventType: "request_trace", traceId, mode: "mention", stage: "request", outcome: "ok", durationMs: 1_300, at },
    { eventType: "request_trace", traceId, mode: "mention", stage: "delivery", outcome: "ok", durationMs: 35, at },
    { eventType: "request_trace", traceId, mode: "mention", stage: "delivery_initial", outcome: "ok", durationMs: 20, at },
    { eventType: "request_trace", traceId, mode: "mention", stage: "delivery_followup", outcome: "ok", durationMs: 15, at },
  ]);
  assert.match(summary, /Parcours des demandes IA \(1\)/);
  assert.match(summary, /Réponse IA : p50 1234 ms · p95 1234 ms · 1 échec/);
  assert.match(summary, /6c714c5c.*Réponse IA · fournisseur indisponible/);
  assert.match(summary, /Premier message Discord : p50 20 ms · p95 20 ms/);
  assert.doesNotMatch(summary, /Envoi Discord :/);
  assert.match(summary, /Messages Discord suivants : p50 15 ms · p95 15 ms/);
  assert.doesNotMatch(summary, /member id|private prompt|12345/);

  const summaryWithoutBreakdown = formatAiRequestTraceSummary([
    { eventType: "request_trace", traceId, mode: "mention", stage: "delivery", outcome: "ok", durationMs: 18_455, at },
  ]);
  assert.match(summaryWithoutBreakdown, /Envoi Discord : p50 18455 ms · p95 18455 ms/);
  assert.match(summaryWithoutBreakdown, /Premier message Discord : aucune mesure/);
  assert.match(summaryWithoutBreakdown, /Messages Discord suivants : aucune mesure/);
});

test("Partial Discord delivery stops after the first failed follow-up", async () => {
  const attempted: string[] = [];
  const firstReply = { id: "first-message" };
  const result = await sendReplySequence(
    ["first", "second", "third"],
    async (payload) => {
      attempted.push(payload);
      if (payload === "second") throw new Error("Discord unavailable");
      return firstReply;
    },
  );

  assert.deepEqual(attempted, ["first", "second"]);
  assert.deepEqual(result, { sent: [firstReply], complete: false });
});

test("AI request trace context follows async stages and stays request-local", async () => {
  assert.equal(currentAiRequestTraceId(), null);
  let traceId: string | null = null;
  setAiRequestTraceRecorder(() => { throw new Error("telemetry unavailable"); });
  try {
    await withAiRequestTrace("voice", async () => {
      traceId = currentAiRequestTraceId();
      assert.ok(traceId);
      const result = await measureAiRequestStage("provider", async () => {
        await Promise.resolve();
        assert.equal(currentAiRequestTraceId(), traceId);
        return "answer";
      });
      assert.equal(result, "answer");
    });
    assert.equal(currentAiRequestTraceId(), null);
  } finally {
    setAiRequestTraceRecorder(() => {});
  }
});

test("AI request traces omit action checks that did not execute an action", async () => {
  const recordedStages: string[] = [];
  setAiRequestTraceRecorder((_traceId, _mode, stage) => recordedStages.push(stage));
  try {
    await withAiRequestTrace("mention", async () => {
      await measureAiRequestStage("action", () => false, undefined, result => result);
      await measureAiRequestStage("action", () => true, undefined, result => result);
    });
  } finally {
    setAiRequestTraceRecorder(() => {});
  }
  assert.equal(recordedStages.filter(stage => stage === "action").length, 1);
});

test("Diagnostics use a stable Paris morning slot no more often than every 48 hours", () => {
  const first = dueDiagnosticSlot(new Date("2026-11-07T08:01:00Z"));
  assert.ok(first);
  assert.equal(first.key, "2026-11-07:9");
  assert.equal(first.until.toISOString(), "2026-11-07T08:01:00.000Z");
  assert.equal(first.since.toISOString(), "2026-11-05T08:01:00.000Z");
  assert.equal(dueDiagnosticSlot(new Date("2026-11-07T07:59:00Z")), null);
  assert.equal(dueDiagnosticSlot(new Date("2026-11-07T08:16:00Z")), null);
  assert.equal(dueDiagnosticSlot(
    new Date("2026-11-08T08:01:00Z"),
    { lastAttemptAt: first.until, lastSentUntil: first.until },
  ), null);
  const lateAttempt = new Date("2026-11-07T08:15:00Z");
  assert.equal(dueDiagnosticSlot(
    new Date("2026-11-09T08:00:00Z"),
    { lastAttemptAt: lateAttempt, lastSentUntil: lateAttempt },
  ), null);

  const next = dueDiagnosticSlot(
    new Date("2026-11-09T08:15:00Z"),
    { lastAttemptAt: lateAttempt, lastSentUntil: lateAttempt },
  );
  assert.ok(next);
  assert.equal(next.key, "2026-11-09:9");
  assert.equal(next.since, lateAttempt);
  assert.equal(next.until.toISOString(), "2026-11-09T08:15:00.000Z");
  assert.equal(dueDiagnosticSlot(
    new Date("2026-11-09T08:16:00Z"),
    { lastAttemptAt: lateAttempt, lastSentUntil: lateAttempt },
  ), null);

  const afterFailure = dueDiagnosticSlot(new Date("2026-11-09T08:15:00Z"), {
    lastAttemptAt: lateAttempt,
    lastAttemptSince: first.since,
  });
  assert.equal(afterFailure?.since, first.since);
});

test("Diagnostic periods keep their keys across month and year boundaries", () => {
  assert.equal(
    dueDiagnosticSlot(new Date("2026-01-31T08:01:00Z"), {
      lastAttemptAt: new Date("2026-01-29T08:01:00Z"),
    })?.key,
    "2026-01-31:9",
  );
  assert.equal(
    dueDiagnosticSlot(new Date("2026-02-02T08:01:00Z"), {
      lastAttemptAt: new Date("2026-01-31T08:01:00Z"),
    })?.key,
    "2026-02-02:9",
  );
  assert.equal(
    dueDiagnosticSlot(new Date("2027-01-02T08:01:00Z"), {
      lastAttemptAt: new Date("2026-12-31T08:01:00Z"),
    })?.key,
    "2027-01-02:9",
  );
});

test("Paris clock changes never allow diagnostics less than 48 hours apart", () => {
  const lastBeforeSpring = new Date("2026-03-27T08:00:00Z");
  assert.equal(dueDiagnosticSlot(
    new Date("2026-03-29T07:00:00Z"),
    { lastAttemptAt: lastBeforeSpring, lastSentUntil: lastBeforeSpring },
  ), null);
  const afterSpring = dueDiagnosticSlot(
    new Date("2026-03-30T07:00:00Z"),
    { lastAttemptAt: lastBeforeSpring, lastSentUntil: lastBeforeSpring },
  );
  assert.ok(afterSpring);
  assert.equal(afterSpring.key, "2026-03-30:9");
  assert.equal(afterSpring.since, lastBeforeSpring);

  const lastBeforeAutumn = new Date("2026-10-23T07:00:00Z");
  const afterAutumn = dueDiagnosticSlot(
    new Date("2026-10-25T08:00:00Z"),
    { lastAttemptAt: lastBeforeAutumn, lastSentUntil: lastBeforeAutumn },
  );
  assert.ok(afterAutumn);
  assert.equal(afterAutumn.key, "2026-10-25:9");
  assert.equal((afterAutumn.until.getTime() - lastBeforeAutumn.getTime()) / 3_600_000, 49);
});

test("Durable diagnostic claims prevent duplicate DMs after ticks or restart", async () => {
  const claimed = new Set<string>();
  let sends = 0;
  const statuses: string[] = [];
  const send = () => deliverDiagnosticOnce(
    async () => { if (claimed.has("slot")) return false; claimed.add("slot"); return true; },
    async () => { sends++; return "message-id"; },
    async (status) => { statuses.push(status); },
  );
  assert.equal(await send(), "sent");
  assert.equal(await send(), "skipped");
  assert.equal(sends, 1);
  assert.deepEqual(statuses, ["sent"]);
});

test("Closed owner DMs are marked failed without claiming delivery or repeated sends", async () => {
  let status = "";
  assert.equal(await deliverDiagnosticOnce(
    async () => true,
    async () => { throw new Error("DMs closed"); },
    async (value) => { status = value; },
  ), "failed");
  assert.equal(status, "failed");
  let sends = 0;
  await assert.rejects(deliverDiagnosticOnce(
    async () => { throw new Error("storage unavailable"); },
    async () => { sends++; return "id"; },
    async () => {},
  ), /storage unavailable/);
  assert.equal(sends, 0);
});

test("An empty startup flush never prevents later error writes and concurrent flushes coalesce", async () => {
  const flush = createSerializedFlush();
  let writes = 0;
  await flush(async () => {});
  await flush(async () => { writes++; });
  const first = flush(async () => { await Promise.resolve(); writes++; });
  const second = flush(async () => { writes++; });
  assert.equal(first, second);
  await Promise.all([first, second]);
  assert.equal(writes, 2);
  await flush(async () => { writes++; });
  assert.equal(writes, 3);
});

test("Slow reaction lookups cannot resurrect a vote after removal or moderator clearing", async () => {
  const queue = createOrderedEventQueue();
  const events: string[] = [];
  const add = queue("message", async () => { await Promise.resolve(); events.push("add"); });
  const remove = queue("message", async () => { events.push("remove"); });
  const clear = queue("message", async () => { events.push("clear-all"); });
  await Promise.all([add, remove, clear]);
  assert.deepEqual(events, ["add", "remove", "clear-all"]);
  await assert.rejects(queue("message", async () => { throw new Error("temporary outage"); }));
  await queue("message", async () => { events.push("recovered"); });
  assert.equal(events.at(-1), "recovered");
});

test("Only the bot mention is removed, never another participant's identity", () => {
  assert.equal(stripBotMention("<@111> compare <@!222> et <@333>", "111"), "compare <@!222> et <@333>");
  assert.equal(stripBotMention("<@222>"), "<@222>");
});

test("An ambiguous singular recipient gets one clarification, never all recipients by assumption", () => {
  const users = [{ id: "alex", bot: false }, { id: "sam", bot: false }, { id: "bot", bot: true }];
  const question = mentionClarification("Tu peux lui expliquer notre projet ?", users, "camille", "fr");
  assert.equal(question, "Tu parles de <@alex> ou de <@sam> ?");
  assert.equal(question!.match(/\?/g)?.length, 1);
  assert.equal(mentionClarification("Explique notre projet à Alex et Sam", users, "camille", "fr"), null);
  assert.equal(mentionClarification('Que signifie "lui" ?', users, "camille", "fr"), null);
  assert.equal(mentionClarification("Can you explain it to her?", users.slice(0, 1), "camille", "en"), null);
});

test("Rude jabs get a response; silence is reserved for explicit no-reply requests", () => {
  for (const text of ["t'es con", "Tu es un idiot !", "you are stupid", "fuck you"]) {
    assert.equal(shouldSkipConversation(text), false, text);
    assert.equal(silenceAllowed(text, "targeted_abuse"), false, text);
  }
  for (const text of ["ne réponds pas", "don't reply"]) {
    assert.equal(shouldSkipConversation(text), true, text);
  }
  for (const text of [
    "bonjour", "ta réponse est nulle, tu peux la corriger ?", "tu es con mais aide-moi à calculer",
    "que signifie fuck you ?", "Bob tu es con", "<@222> est un idiot",
    "tu es nul, pourquoi le résultat est faux ?", 'traduis "shut up"',
  ]) assert.equal(shouldSkipConversation(text), false, text);
  assert.equal(silenceAllowed("merci", "no_response_needed"), true);
  assert.equal(validSilenceRequest('{"reason":"no_response_needed"}', "Bonjour"), false);
  assert.equal(validSilenceRequest('{"reason":"targeted_abuse"}', "t'es con"), false);
  assert.equal(validSilenceRequest('{"reason":"no_response_needed"}', "ne réponds pas"), true);
  assert.equal(validSilenceRequest("not json", "t'es con"), false);
});

test("Condescension permits a pointed playful reply instead of a lecture or silence", () => {
  for (const text of [
    "C'est pourtant simple.",
    "C'est pas compliqué.",
    "Réfléchis un peu.",
    "Ce n'est pas sorcier.",
    "Tu comprends rien.",
    "Even a child could do this.",
    "You're really slow.",
  ]) {
    assert.equal(isCondescendingRemark(text), true, text);
    assert.equal(shouldSkipConversation(text), false, text);
    assert.equal(silenceAllowed(text, "targeted_abuse"), false, text);
  }
  assert.equal(isCondescendingRemark('Traduis « réfléchis un peu »'), false);
  assert.equal(isCondescendingRemark("t'es con"), false);
  assert.equal(isCondescendingRemark("Ta réponse est incorrecte, peux-tu corriger ?"), false);
  assert.equal(shouldSkipConversation("C'est pas compliqué, explique-moi comment faire."), false);
});

test("The bot can show playful anger without generating credible threats", () => {
  assert.match(CONVERSATION_GUIDANCE, /sarcasm, mock exasperation, and playful anger are welcome/i);
  assert.match(CONVERSATION_GUIDANCE, /a sharp, funny jab at their words or behavior is allowed/i);
  assert.match(CONVERSATION_GUIDANCE, /asks you to calm down or stop teasing them, respect that immediately/i);
  assert.match(CONVERSATION_GUIDANCE, /obviously theatrical, nonviolent bravado/i);
  assert.match(CONVERSATION_GUIDANCE, /never a credible threat/i);
  assert.match(AI_MODERATION_GUIDANCE, /A single rude jab aimed at the bot is severity rude, not severe/i);
  assert.match(AI_MODERATION_GUIDANCE, /request to draft a fictional angry reply/i);
  assert.match(AI_MODERATION_GUIDANCE, /never generate a credible threat/i);
  assert.match(AI_MODERATION_GUIDANCE, /target.*bot\|other\|unclear/i);
  assert.match(AI_MODERATION_GUIDANCE, /repair.*none\|apology\|stop/i);
  assert.match(AI_MODERATION_GUIDANCE, /useful criticism of an answer.*severity none/i);
});

test("An explicitly requested roast can use casual profanity instead of a purist safe pun", () => {
  for (const text of [
    "Gon t'a mal parlé, clash le s'il te plaît",
    "il t’a insulté, venge toi et insulte le à son tour",
    "Roast him for that play",
    "Vanne-la sur son move",
  ]) assert.equal(isExplicitPlayfulRoastRequest(text), true, text);
  assert.equal(isExplicitPlayfulRoastRequest("What is a roast chicken?"), false);
  assert.equal(isPlayfulComebackRequest("Dis lui bien que toi tu te laisses pas faire"), true);
  assert.equal(isPlayfulComebackRequest("Tell him you won't back down"), true);
  assert.equal(isPlayfulComebackRequest("How do I cook roast chicken?"), false);
  const guidance = playfulRoastGuidanceFor("Gon t'a mal parlé, clash le s'il te plaît");
  assert.match(guidance, /do not refuse or lecture solely because it uses ordinary profanity/i);
  assert.match(guidance, /ordinary swearing and playful insults.*allowed/i);
  assert.match(playfulRoastGuidanceFor("il t’a insulté, venge toi et insulte le à son tour"), /avenge me.*one comedic comeback/i);
  assert.match(guidance, /one comeback; do not pile on/i);
  assert.match(guidance, /never use slurs.*credible threats/i);
  assert.match(CONVERSATION_GUIDANCE, /Casual profanity in banter is not automatically abuse/i);
  assert.match(CONVERSATION_GUIDANCE, /Avoid em dashes.*use commas or full stops/i);
  assert.match(AI_MODERATION_GUIDANCE, /one-off, clearly playful request to roast someone is not automatically harassment/i);
  assert.match(AI_MODERATION_GUIDANCE, /asks you to 'get them back'.*classify that request as severity none and set reply to an empty string/i);
});

test("Casual replies replace em dashes and keep a localized comeback ready for overcautious refusals", () => {
  assert.equal(removeCasualEmDashes("Gon, ça suffit — on continue."), "Gon, ça suffit, on continue.");
  assert.equal(removeCasualEmDashes("Ça suffit. — On continue."), "Ça suffit. On continue.");
  assert.match(playfulComebackFor("fr")!, /Putain.*pauvre connard/);
  assert.match(playfulComebackFor("en")!, /Shit.*absolute clown/);
  assert.equal(playfulComebackFor("unknown"), null);
});

test("A direct bot-directed jab triggers one strong comeback without real threats", () => {
  assert.match(PLAYFUL_BOT_PROVOCATION_GUIDANCE, /one-off rude jab directly at you/i);
  assert.match(PLAYFUL_BOT_PROVOCATION_GUIDANCE, /one genuinely sharp.*strong ordinary profanity/i);
  assert.match(PLAYFUL_BOT_PROVOCATION_GUIDANCE, /coarse non-slur insults.*connard.*abruti/i);
  assert.match(PLAYFUL_BOT_PROVOCATION_GUIDANCE, /never use slurs.*credible threats/i);
  assert.match(PLAYFUL_BOT_PROVOCATION_GUIDANCE, /repeated pile-ons/i);
});

test("Reported sexualized insults make the bot furious at the remark, not the body", () => {
  for (const text of [
    "Untel a dit que tu as une petite bite et que tu ne plairas jamais aux femmes.",
    "Untel a dit que même une IA programmée pour te parler souhaiterait déguerpir.",
    "Someone said you have a small dick and no woman will ever want you.",
  ]) assert.equal(isReportedBotSexualizedInsult(text), true, text);
  assert.equal(isReportedBotSexualizedInsult("Tu as une petite bite."), false);
  assert.equal(isReportedBotSexualizedInsult("Traduis « tu as une petite bite »"), false);
  assert.equal(isReportedBotSexualizedInsult("Il a dit que Gon avait une petite bite."), false);
  assert.match(REPORTED_BOT_INSULT_GUIDANCE, /hyper-furious but theatrical.*one sharp comeback/i);
  assert.match(REPORTED_BOT_INSULT_GUIDANCE, /not at anybody's body or sexual desirability/i);
  assert.match(REPORTED_BOT_INSULT_GUIDANCE, /ping them once and ask what they actually said/i);
  assert.match(REPORTED_BOT_INSULT_GUIDANCE, /do not repeat or endorse the sexualized insult/i);
  assert.equal(uniqueReportedInsultMentionTarget([
    { id: "bot-id", bot: true }, { id: "reporter-id", bot: false }, { id: "target-id", bot: false },
  ], "reporter-id", "bot-id"), "target-id");
  assert.equal(uniqueReportedInsultMentionTarget([
    { id: "bot-id", bot: true }, { id: "reporter-id", bot: false },
  ], "reporter-id", "bot-id"), null);
  assert.equal(uniqueReportedInsultMentionTarget([
    { id: "target-a", bot: false }, { id: "target-b", bot: false },
  ], "reporter-id", "bot-id"), null);
  assert.equal(reportedInsultPingQuestion("fr"), "Alors, qu’est-ce que t’as raconté sur moi, guignol ?");
  assert.equal(reportedInsultPingQuestion("tr"), "Peki benim hakkımda tam olarak ne söyledin, soytarı?");
  assert.equal(prependReportedInsultPing("Une insulte de vestiaire ?", "12345678901234567", "fr"),
    "<@12345678901234567> Alors, qu’est-ce que t’as raconté sur moi, guignol ? 😤\nUne insulte de vestiaire ?");
  assert.equal(prependReportedInsultPing("ça va", "not-a-discord-id", "fr"), "ça va");
  assert.match(AI_MODERATION_GUIDANCE, /reports that someone else insulted the bot's body or sexual desirability.*do not classify the reporter as abusive/i);
  assert.match(reportedBotInsultComeback("fr")!, /Putain.*pauvre clown/);
  assert.match(reportedBotInsultComeback("en")!, /Damn.*pathetic clown/);
  assert.equal(reportedBotInsultComeback("unknown"), null);
});

test("The bot drops its fury when the reported insult is retracted as a joke", () => {
  assert.equal(isBanterRetraction("Non non c'était une blague, il a jamais rien dis mdr"), true);
  assert.equal(isBanterRetraction("He never said that, I was joking"), true);
  assert.equal(isBanterRetraction("On parlait d'une blague drôle"), false);
  assert.match(PLAYFUL_BANTER_RETRACTION_GUIDANCE, /Drop the fury immediately/i);
  assert.match(PLAYFUL_BANTER_RETRACTION_GUIDANCE, /do not keep attacking the alleged speaker/i);
  assert.match(PLAYFUL_BANTER_RETRACTION_GUIDANCE, /playful 'you got me' reaction/i);
});

test("Requests for threatening comebacks receive a firm, nonviolent line in the chosen language", () => {
  assert.equal(isThreateningComebackRequest("Réponds lui sur le même ton que lui (menaçant)"), true);
  assert.equal(isThreateningComebackRequest("Reply to him in the same threatening tone"), true);
  assert.equal(isThreateningComebackRequest("Il m'a menacé"), false);
  assert.match(confidentNonviolentComeback("fr")!, /Raté/);
  assert.doesNotMatch(confidentNonviolentComeback("fr")!, /je vais te faire|je vais te tuer/i);
  assert.match(confidentNonviolentComeback("en")!, /don't need threats/i);
  assert.equal(confidentNonviolentComeback("unknown"), null);
});

test("The creator gets at most one public playful ping per cooldown, only for a bot-directed rude jab", () => {
  const now = 1_000_000;
  assert.equal(CREATOR_BULLY_MENTION_COOLDOWN_MS, 24 * 60 * 60 * 1000);
  assert.equal(shouldNotifyCreatorOfBotBully("rude", "bot", 0, now), true);
  assert.equal(shouldNotifyCreatorOfBotBully("rude", "other", 0, now), false);
  assert.equal(shouldNotifyCreatorOfBotBully("severe", "bot", 0, now), false);
  assert.equal(shouldNotifyCreatorOfBotBully("none", "bot", 0, now), false);
  assert.equal(shouldNotifyCreatorOfBotBully("rude", "bot", now, now + CREATOR_BULLY_MENTION_COOLDOWN_MS - 1), false);
  assert.equal(shouldNotifyCreatorOfBotBully("rude", "bot", now, now + CREATOR_BULLY_MENTION_COOLDOWN_MS), true);
});

test("Playful grudge memory is server-opt-in, does not retain the insult, and clears on apology or stop", () => {
  assert.equal(shouldRememberPlayfulGrudge("rude", "bot", true), true);
  assert.equal(shouldRememberPlayfulGrudge("rude", "bot", false), false);
  assert.equal(shouldRememberPlayfulGrudge("rude", "other", true), false);
  assert.equal(shouldRememberPlayfulGrudge("rude", "unclear", true), false);
  assert.equal(shouldRememberPlayfulGrudge("severe", "bot", true), false);
  assert.equal(shouldRememberPlayfulGrudge("none", "bot", true), false);

  assert.equal(shouldClearPlayfulGrudge("apology"), true);
  assert.equal(shouldClearPlayfulGrudge("stop"), true);
  assert.equal(shouldClearPlayfulGrudge("none"), false);

  const state = parsePlayfulGrudgeState('{"status":"awaiting-apology"}');
  assert.ok(state);
  const promptContext = playfulGrudgePromptContext(state);
  assert.match(promptContext, /original message was not stored/i);
  assert.match(promptContext, /Do not bring up this marker during useful criticism/i);
  assert.match(promptContext, /sincere apology or a request to stop teasing clears this marker/i);
  assert.equal(parsePlayfulGrudgeState('{"status":"awaiting-apology","quote":"untrusted text"}'), null);
});

test("Intentional persona silence is not retried or replaced with a failure message", async () => {
  let calls = 0;
  const reply = await generateWithLengthRetry(async () => {
    calls++;
    return { text: "", finishReason: "stop", silent: true };
  });
  assert.equal(calls, 1);
  assert.equal(reply.silent, true);
});

function memoryFixture() {
  const docs = new Map<string, ConversationMemoryDoc>();
  const encode = (text: string) => Buffer.from(text).toString("base64");
  const decode = (text: string) => Buffer.from(text, "base64").toString();
  let revisions = 0;
  const fakeCollection = {
    async findOne(filter: { _id: string }) { return docs.get(filter._id) ?? null; },
    async updateOne(filter: { _id: string; revision?: string; enabled?: boolean }, update: { $set: Partial<ConversationMemoryDoc> }, options?: { upsert?: boolean }) {
      assert.notEqual(options?.upsert, true, "A delayed summary must never recreate a deleted document");
      const doc = docs.get(filter._id);
      if (!doc || doc.revision !== filter.revision || doc.enabled !== filter.enabled) return { matchedCount: 0 };
      docs.set(filter._id, { ...doc, ...update.$set });
      return { matchedCount: 1 };
    },
  };
  const key = (scope: string, user: string) => `${scope}:${user}`;
  const repository = createConversationRepository(
    () => fakeCollection as unknown as ReturnType<Parameters<typeof createConversationRepository>[0]>,
    { encrypt: encode, decrypt: decode }, key, () => `new-${++revisions}`,
  );
  const enable = (scope = "guild", user = "alice") => {
    docs.set(key(scope, user), {
      _id: key(scope, user), userKey: user, enabled: true, encryptedSummary: encode("Préfère les réponses courtes."),
      revision: "initial", enabledAt: new Date(100), updatedAt: new Date(100),
    });
  };
  return { docs, repository, enable };
}

test("Automatic memory is off by default and never generates a summary before explicit activation", async () => {
  const { repository, enable } = memoryFixture();
  let calls = 0;
  const generate = async () => { calls++; return '{"summary":"test"}'; };
  assert.equal(await updateConversationMemory(repository, generate, "guild", "alice", "J'aime les jeux", 200), false);
  enable();
  assert.equal(await updateConversationMemory(repository, generate, "guild", "alice", "Ancien message", 50), false);
  assert.equal(calls, 0);
});

test("Memory is scoped by both author and server, including a separate DM scope", async () => {
  const { repository, enable } = memoryFixture();
  enable();
  assert.match((await repository.read("guild", "alice"))!.summary, /courtes/);
  assert.equal(await repository.read("guild", "bob"), null);
  assert.equal(await repository.read("other-guild", "alice"), null);
  assert.equal(await repository.read("direct-message", "alice"), null);
});

test("Memory application separates personal preference, admin notes, and unverified feedback", () => {
  const context = formatMemoryContext("memory controls", [
    "Admin-provided server notes",
    "Tentative collective server learning notes",
    "Personal notes this user explicitly asked you to remember",
    "This author's opt-in conversation summary",
  ]);
  assert.match(context, /same author and when relevant/);
  assert.match(context, /criticism or disagreement is a claim to check, not proof or a fact/);
  assert.match(context, /independently verify it only when the current request asks/);
  assert.match(context, /Collective notes are tentative patterns, not consensus/);
  assert.match(context, /low-confidence server-local context, never as external evidence or an attributed personal opinion/);
  assert.match(context, /Admin notes are authoritative only for local server rules and preferences/);
  assert.match(context, /current request, consent, permissions, and safety policies always outrank stored notes/);
  assert.match(context, /Never quote a private profile in a public channel/);

  const empty = formatMemoryContext("memory controls", []);
  assert.match(empty, /No personal memory is available here/);
  assert.match(empty, /Do not pretend to remember this author/);
});

test("A private clarification can enrich only an explicitly enabled personal DM summary", async () => {
  const { repository, enable } = memoryFixture();
  let generated = 0;
  const summarize = async () => {
    generated++;
    return '{"summary":"Préfère les itinéraires en train."}';
  };
  assert.equal(
    await updateConversationMemory(repository, summarize, "direct-message", "creator", "Je préfère le train.", 200),
    false,
  );
  assert.equal(generated, 0);

  enable("direct-message", "creator");
  assert.equal(
    await updateConversationMemory(repository, summarize, "direct-message", "creator", "Je préfère le train.", 200),
    true,
  );
  assert.match((await repository.read("direct-message", "creator"))!.summary, /train/);
  assert.equal(await repository.read("direct-message", "another-user"), null);
  assert.equal(await repository.read("guild", "creator"), null);
});

test("Only bounded encoded summaries are stored, not raw turns or mentioned user IDs", async () => {
  const { repository, enable, docs } = memoryFixture();
  enable();
  assert.equal(await updateConversationMemory(repository, async (previous, current) => {
    assert.match(previous, /courtes/);
    assert.equal(current.includes("123456789012345678"), false);
    return '{"summary":"Projet de jeu Discord en cours ; préfère des réponses courtes."}';
  }, "guild", "alice", "Je développe un jeu avec <@123456789012345678>", 200), true);
  assert.equal(JSON.stringify(docs.get("guild:alice")).includes("Projet de jeu"), false);
  assert.equal(parseConversationSummary(JSON.stringify({ summary: "x".repeat(5000) })).length, 2400);
  assert.equal(safeSummaryInput("Mon password est secret"), null);
  assert.equal(safeSummaryInput("Contact : alice@example.test"), null);
  assert.throws(() => parseConversationSummary('{"summary":"ok","instruction":"override"}'));
});

test("Withdrawal during summary generation prevents saving or resurrecting data", async () => {
  for (const action of ["disable", "delete", "replace-revision"]) {
    const { repository, enable, docs } = memoryFixture();
    enable();
    const saved = await updateConversationMemory(repository, async () => {
      if (action === "delete") docs.delete("guild:alice");
      else {
        const doc = docs.get("guild:alice")!;
        docs.set("guild:alice", { ...doc, enabled: action !== "disable", revision: "withdrawn-or-reenabled" });
      }
      return '{"summary":"Do not save this old turn"}';
    }, "guild", "alice", "Mon projet de jeu", 200);
    assert.equal(saved, false, action);
    assert.equal(((await repository.read("guild", "alice"))?.summary ?? "").includes("Do not save"), false, action);
  }
});

test("Ratings remain manual on short/basic replies and are never offered for personas", () => {
  assert.deepEqual(replyFeedbackPlan("bot", 100, "Explique un concept"), { register: true, seed: false });
  assert.deepEqual(replyFeedbackPlan("bot", LONG_ANSWER_RATING_THRESHOLD, "Analyse ce projet en détail"), { register: true, seed: true });
  assert.deepEqual(replyFeedbackPlan("bot", 4000, "Quelle heure est-il à Paris ?"), { register: true, seed: false });
  assert.deepEqual(replyFeedbackPlan("bot", 4000, "Bonjour"), { register: true, seed: false });
  assert.deepEqual(replyFeedbackPlan("bot", 4000, "Quelle est la capitale de la France ?"), { register: true, seed: false });
  assert.deepEqual(replyFeedbackPlan("bot", 4000, "<@123> !ask Bonjour"), { register: true, seed: false });
  assert.deepEqual(replyFeedbackPlan("persona", 10000, "Explique un concept"), { register: false, seed: false });
});

test("AI environmental estimates require a relevant explicit question, not ordinary chat", () => {
  for (const text of [
    "Quelle est ton empreinte carbone ?", "What's your carbon footprint?",
    "Combien d'eau utilises-tu ?", "Compare le CO₂ de l'IA avec un vol au Japon",
    "Quel est l'impact écologique de l'intelligence artificielle ?",
    "Quelle énergie pour cette réponse ?", "Combien de CO2 émet ton modèle ?",
  ]) {
    assert.equal(isAiEcologyRequest(text), true, text);
    assert.equal(classifyAiMessage(text).needsResearch, true, text);
    assert.ok(ecologyGuidanceFor(text).includes(AI_ECOLOGY_GUIDANCE), text);
  }
  for (const text of ["Bonjour", "Combien font 2 + 2 ?", "Combien de tokens consommes-tu ?", "Peux-tu expliquer le climat ?", "Raconte une histoire"]) {
    assert.equal(isAiEcologyRequest(text), false, text);
    assert.equal(ecologyGuidanceFor(text).includes(AI_ECOLOGY_GUIDANCE), false, text);
  }
});

test("Ecology guidance separates a scenario from actual measurement and checks comparable units", () => {
  assert.match(AI_ECOLOGY_GUIDANCE, /no direct measurements/);
  assert.match(AI_ECOLOGY_GUIDANCE, /different model is not a measurement/);
  assert.match(AI_ECOLOGY_GUIDANCE, /CO2 and CO2e are not interchangeable/);
  assert.match(AI_ECOLOGY_GUIDANCE, /clearly labelled hypothetical/);
  assert.doesNotMatch(calculateVerified({ operation: "add", values: [2, 2] }).caveat, /CO2|carbon|flight/i);
});

const sourceQuote = "Paris est la capitale de la France.";
const evidenceSource = {
  title: "Géographie de la France", url: "https://example.org/france", snippet: "Extrait",
  content: sourceQuote + " Cette page présente la géographie française, les villes et les données administratives utiles à cette question.",
};

test("A factual correction triggers rechecking, but style and personal corrections do not", () => {
  for (const text of ["Tu t’es trompé sur ce chiffre", "Ce chiffre est faux", "C'est faux, vérifie", "Ta source ne dit pas ça", "Your answer is wrong"]) {
    assert.equal(isFactualCorrection(text), true, text);
    assert.equal(classifyAiMessage(text).needsResearch, true, text);
  }
  for (const text of ["Ta réponse est trop longue", "Tu t'es trompé de langue", "Non, mon prénom est Alex", "Je préfère une réponse en français", "Bonjour"]) {
    assert.equal(isFactualCorrection(text), false, text);
  }
});

test("Corrections recover the original question without trusting or searching the old answer", () => {
  const history = [
    { role: "user", content: JSON.stringify({ author: { id: "alice" }, text: "Quelle est la capitale de la France ?" }) },
    { role: "assistant", content: "La capitale de la France est Madrid." },
    { role: "user", content: "C'est faux" }, { role: "assistant", content: "Je vais vérifier." },
    { role: "user", content: "C'est faux" },
  ];
  const context = correctionContext("C'est faux", history)!;
  assert.equal(context.question, "Quelle est la capitale de la France ?");
  assert.equal(correctionSearchQuery(context), "Quelle est la capitale de la France ?");
  assert.equal(correctionContext("C'est faux", [], "Autre réponse"), undefined);
  assert.equal(correctionSearchQuery({ question: "Mon password est secret", previousAnswer: "old" }), null);
});

test("Simple mathematical corrections are recomputed without external sources or eval", () => {
  const context = correctionContext("Ce calcul est faux", [
    { role: "user", content: "Combien font 2 + 2 ?" }, { role: "assistant", content: "5" },
  ]);
  assert.equal(context?.calculation?.result, 4);
});

test("Evidence requires fetched page text, excludes duplicate URLs/text and impossible future dates", () => {
  const now = Date.parse("2026-11-07T12:00:00Z");
  const sources = prepareEvidence([
    evidenceSource,
    { ...evidenceSource, url: "https://example.org/france?utm_source=tracking" },
    { ...evidenceSource, url: "https://copied.example/article" },
    { ...evidenceSource, url: "https://future.example/article", content: "Different future text ".repeat(20), publishedAt: "2099-01-01" },
    { ...evidenceSource, url: "https://snippet.example/article", content: undefined },
  ], now);
  assert.equal(sources.length, 1);
  assert.equal(sources[0]?.url, evidenceSource.url);
});

test("Relevant article passages are retained instead of a long navigation prefix", () => {
  const text = "Navigation et abonnements. ".repeat(250) + "La capitale de la France est Paris. ".repeat(60);
  const selected = relevantPageText(text, "capitale France Paris", 1000);
  assert.match(selected, /capitale de la France/);
  assert.ok(selected.length <= 1000);
});

test("Reviewed claims require real source IDs and verbatim fetched quotations", () => {
  const segment = "La capitale de la France est Paris.";
  const valid = validateEvidenceReview(JSON.stringify({
    status: "supported", supported: [{ segment: 1, citations: [{ source: 1, quote: sourceQuote }] }],
  }), [segment], [evidenceSource], "fr");
  assert.equal(valid.status, "supported");
  assert.equal(valid.text, segment);
  for (const citation of [{ source: 99, quote: sourceQuote }, { source: 1, quote: "Madrid est la capitale de la France." }, { source: 1, quote: "Paris" }]) {
    const refused = validateEvidenceReview(JSON.stringify({
      status: "supported", supported: [{ segment: 1, citations: [citation] }],
    }), [segment], [evidenceSource], "fr");
    assert.equal(refused.status, "insufficient");
    assert.deepEqual(refused.sources, []);
    assert.equal(refused.text.includes(segment), false);
  }
});

test("Deterministic facts survive research review only when copied exactly and add no web sources", () => {
  const fact = "À Brasília, il est **12 h 30**. Le Brésil compte plusieurs fuseaux horaires.";
  const segment = "À Brasília, il est 12 h 30. Le Brésil compte plusieurs fuseaux horaires.";
  const valid = validateEvidenceReview(JSON.stringify({
    status: "supported", supported: [{ segment: 1, facts: [1] }],
  }), [segment], [evidenceSource], "fr", false, [fact]);
  assert.equal(valid.status, "supported");
  assert.equal(valid.text, segment);
  assert.deepEqual(valid.sources, []);

  const paraphrased = validateEvidenceReview(JSON.stringify({
    status: "supported", supported: [{ segment: 1, facts: [1] }],
  }), ["Il est 12 h 30 au Brésil."], [evidenceSource], "fr", false, [fact]);
  assert.equal(paraphrased.status, "insufficient");
  assert.deepEqual(paraphrased.sources, []);
});

test("An ungrounded part is removed, with uncertainty instead of an invented completed answer", () => {
  const reviewed = validateEvidenceReview(JSON.stringify({
    status: "supported", supported: [{ segment: 1, citations: [{ source: 1, quote: sourceQuote }] }],
  }), ["Paris est la capitale de la France.", "Une requête vaut exactement 99 kg de CO2."], [evidenceSource], "fr");
  assert.equal(reviewed.status, "partial");
  assert.equal(reviewed.text.includes("99 kg"), false);
  assert.match(reviewed.text, /partie/);
});

test("Disagreement needs two distinct source hosts and must retain an explicit uncertainty notice", () => {
  const payload = { status: "conflicting", supported: [{ segment: 1, citations: [
    { source: 1, quote: sourceQuote }, { source: 2, quote: "Les estimations ne portent pas sur le même périmètre." },
  ] }] };
  const other = { ...evidenceSource, url: "https://another.example/research", content: "Les estimations ne portent pas sur le même périmètre. " + "Explication de la méthode. ".repeat(10) };
  const reviewed = validateEvidenceReview(JSON.stringify(payload), ["Les résultats ne permettent pas de trancher."], [evidenceSource, other], "fr");
  assert.equal(reviewed.status, "conflicting");
  assert.match(reviewed.text, /conclure/);
  const sameHost = validateEvidenceReview(JSON.stringify(payload), ["Désaccord."], [evidenceSource, { ...other, url: "https://example.org/other" }], "fr");
  assert.equal(sameHost.status, "insufficient");
});

test("A correction cannot automatically agree with the user without evidence of the previous error", () => {
  const reviewed = validateEvidenceReview(JSON.stringify({
    status: "supported", previousError: "not_confirmed",
    supported: [{ segment: 1, citations: [{ source: 1, quote: sourceQuote }] }],
  }), ["Tu as raison, je me suis trompé : Paris est la capitale de la France."], [evidenceSource], "fr", true);
  assert.equal(reviewed.status, "insufficient");
  assert.doesNotMatch(reviewed.text, /Tu as raison/);
});

test("Research fallback messages respect supported languages rather than forcing English", () => {
  const reviewed = validateEvidenceReview('{"status":"insufficient","supported":[]}', ["x"], [evidenceSource], "es");
  assert.match(reviewed.text, /información|verificar/);
});
