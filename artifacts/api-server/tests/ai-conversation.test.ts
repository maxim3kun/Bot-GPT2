import assert from "node:assert/strict";
import test from "node:test";
import type OpenAI from "openai";
import type { Message } from "discord.js";
import type { AiPersonaRecord } from "../src/lib/db.js";
import { createReliableCompletion } from "../src/discord/ai-reliable-completion.js";
import { withOneTransientProviderRetry } from "../src/discord/ai-reliable-completion.js";
import { sendReplySequence } from "../src/discord/ai-reply-sequence.js";
import { buildSpeakerContext, currentUserTurn } from "../src/discord/ai-speaker-context.js";
import { DISCORD_IDENTITY_GUIDANCE, removeUnrequestedDiscordIds } from "../src/discord/ai-identity-output.js";
import { createFeedbackTracker } from "../src/discord/ai-feedback.js";
import { isPersonaCreationRequest, isPersonaPickerRequest } from "../src/discord/ai-persona-intent-policy.js";
import {
  canConsiderMaximePrivateQuestion,
  canSendMaximePrivateQuestion,
  disableMaximePrivateQuestions,
  getMaximeCreatorObservationsForViewer,
  hasMaximeCreatorContributionConsent,
  MAXIME_PRIVATE_QUESTION_COOLDOWN_MS,
  MAXIME_PRIVATE_QUESTION_EXPIRY_MS,
  parsePersonaLearnArguments,
  parseScoredMemories,
  privateQuestionReplyAction,
} from "../src/discord/ai-persona-memory-policy.js";
import {
  buildPublicAiPersonaDetails,
  canManageAiPersonaPublicProfile,
  isAiPersonaVisibleToViewer,
  updateAiPersonaGuildAccess,
} from "../src/lib/ai-persona-public-view.js";
import {
  selectPersonaSession,
  shouldHandlePersonaNaturalMessage,
  shouldPersonaHandleActiveSessionMessage,
  stopPersonaSession,
} from "../src/discord/ai-persona-session-policy.js";
import { applyPersonaEdit, parsePersonaEditInput } from "../src/discord/persona-input-policy.js";
import { AI_ECOLOGY_GUIDANCE } from "../src/discord/ai-ecology-policy.js";
import { researchForTurn } from "../src/discord/ai-research-service.js";
import {
  BULLY_PERSONA_GUIDANCE,
  canEngageGuildBully,
  createGuildBullyPersonaRecord,
  isBullyToneStopRequest,
} from "../src/discord/ai-bully-policy.js";
import { AI_INTERACTION_BOUNDARIES } from "../src/discord/ai-interaction-boundaries.js";
import { CONVERSATION_GUIDANCE } from "../src/discord/ai-conversation-policy.js";
import {
  creatorIdentityAcknowledgementReply,
  isPlayfulComebackRequest,
  playfulComebackFor,
  removeCasualEmDashes,
  isBanterRetraction,
  PLAYFUL_BANTER_RETRACTION_GUIDANCE,
  PLAYFUL_BOT_PROVOCATION_GUIDANCE,
  REPORTED_BOT_INSULT_GUIDANCE,
  reportedBotInsultComeback,
} from "../src/discord/ai-conversation-policy.js";
import { generateCollectiveConversationSummary } from "../src/discord/ai-collective-memory.js";
import { generateConversationSummary } from "../src/discord/ai-conversation-memory.js";
import { shouldLearnCollectiveMemory } from "../src/discord/ai-conversation-memory-policy.js";
import {
  detectUserLanguage,
  isExplicitLanguageSwitchRequest,
  resolveAiResponseLanguage,
} from "../src/discord/ai-language-guard.js";

function completion(content: string | null, silence = false, refusal: string | null = null) {
  return {
    id: "test", object: "chat.completion", created: 0, model: "test",
    choices: [{ index: 0, finish_reason: silence ? "tool_calls" : "stop", logprobs: null, message: {
      role: "assistant", content, refusal,
      ...(silence ? { tool_calls: [{ id: "tool-test", type: "function", function: {
        name: "choose_silence", arguments: '{"reason":"no_response_needed"}',
      } }] } : {}),
    } }],
  };
}

function provider(responses: ReturnType<typeof completion>[]) {
  const requests: Record<string, unknown>[] = [];
  const client = { chat: { completions: { create: async (params: Record<string, unknown>) => {
    requests.push(params);
    const result = responses.shift();
    if (!result) throw new Error("Unexpected extra provider call");
    return result;
  } } } } as unknown as OpenAI;
  return { client, requests };
}

test("Transient AI provider failures are retried once, while permanent errors are not", async () => {
  let attempts = 0;
  const result = await withOneTransientProviderRetry(async () => {
    attempts++;
    if (attempts === 1) throw Object.assign(new Error("temporary upstream failure"), { status: 503 });
    return "recovered";
  }, async () => undefined);
  assert.equal(result, "recovered");
  assert.equal(attempts, 2);

  attempts = 0;
  await assert.rejects(
    withOneTransientProviderRetry(async () => {
      attempts++;
      throw Object.assign(new Error("invalid request"), { status: 400 });
    }, async () => undefined),
    /invalid request/,
  );
  assert.equal(attempts, 1);
});

test("A partial multi-message answer does not trigger a second fallback reply", async () => {
  const sent: string[] = [];
  const result = await sendReplySequence(
    ["first answer chunk", "second answer chunk", "source links"],
    async (payload) => {
      if (payload === "second answer chunk") throw new Error("Discord delivery failed");
      sent.push(payload);
      return payload;
    },
  );
  assert.deepEqual(result.sent, ["first answer chunk"]);
  assert.equal(result.complete, false);
  assert.deepEqual(sent, ["first answer chunk"]);

  await assert.rejects(
    sendReplySequence(["first answer chunk"], async () => { throw new Error("initial send failed"); }),
    /initial send failed/,
  );
});

test("The real completion adapter honors an explicit request not to reply", async () => {
  const { client, requests } = provider([completion(null, true)]);
  const response = await createReliableCompletion(client, {
    model: "test", max_completion_tokens: 100, currentUserText: "ne réponds pas",
    messages: [{ role: "user", content: "ne réponds pas" }],
  });
  assert.equal(response.intentionallySilent, true);
  assert.equal(response.choices[0]?.message.content, null);
  assert.equal(requests.length, 1);
  assert.equal(Object.hasOwn(requests[0]!, "currentUserText"), false);
});

test("The main conversation adapter can send a request without a forced output-token cap", async () => {
  const { client, requests } = provider([completion("Réponse complète.")]);
  await createReliableCompletion(client, {
    model: "test", currentUserText: "Explique-moi",
    messages: [{ role: "user", content: "Explique-moi" }],
  });
  assert.equal(Object.hasOwn(requests[0]!, "max_completion_tokens"), false);
});

test("Short colloquial French questions are recognized as French", () => {
  assert.equal(detectUserLanguage("Cb de fois tu te branles ?"), "fr");
  assert.equal(detectUserLanguage("Combien de fois @Unknown par jour ?"), "fr");
  assert.equal(detectUserLanguage("Combien font 5 x 5 ?"), "fr");
  assert.equal(resolveAiResponseLanguage("Combien font 5 x 5 ?", undefined, "en"), "fr");
});

test("English creator questions and explicit language requests stay in English", () => {
  const creatorQuestion = "Who is your creator, buddy?";
  const languageRequest = "No speak in english please";
  assert.equal(detectUserLanguage(creatorQuestion), "en");
  assert.equal(isExplicitLanguageSwitchRequest(languageRequest), "en");
  assert.equal(resolveAiResponseLanguage(creatorQuestion, undefined, "fr"), "en");
  assert.equal(resolveAiResponseLanguage(languageRequest, undefined, "fr"), "en");
  assert.equal(resolveAiResponseLanguage("Hello, what's up boy", "fr", "fr"), "en");
  assert.equal(resolveAiResponseLanguage("bonjour", "en", "en"), "fr");
  assert.equal(resolveAiResponseLanguage("hmm", "en", "fr"), "en");
  assert.equal(resolveAiResponseLanguage("hmm", undefined, "en"), "fr");
});

test("Generic safety refusals follow the user's language, including provider refusals", async () => {
  const { client } = provider([
    completion("I'm sorry, but I can't help with that."),
    completion(null, false, "I can't help with that request."),
  ]);
  const params = {
    model: "test",
    max_completion_tokens: 100,
    responseLanguage: "fr",
    messages: [{ role: "user" as const, content: "Cb de fois tu te branles ?" }],
  };
  const generatedRefusal = await createReliableCompletion(client, params);
  const providerRefusal = await createReliableCompletion(client, params);
  assert.equal(generatedRefusal.choices[0]?.message.content, "Désolé, je ne peux pas aider avec cette demande.");
  assert.equal(providerRefusal.choices[0]?.message.content, "Désolé, je ne peux pas aider avec cette demande.");
});

test("A provider refusal to a threatening-comeback request becomes a confident nonviolent reply", async () => {
  for (const refusal of [
    completion(null, false, "I can't help with that request."),
    completion("Désolé, je ne peux pas faire ça."),
  ]) {
    const { client } = provider([refusal]);
    const response = await createReliableCompletion(client, {
      model: "test",
      max_completion_tokens: 100,
      currentUserText: "Réponds lui sur le même ton que lui (menaçant)",
      responseLanguage: "fr",
      messages: [{ role: "user", content: "Réponds lui sur le même ton que lui (menaçant)" }],
    });
    assert.equal(
      response.choices[0]?.message.content,
      "Tu voulais me faire peur ? Raté. Je n’ai pas besoin de menaces pour te répondre. On peut arrêter le cinéma.",
    );
  }
});

test("A one-off revenge roast is framed as comedy, not a literal threat", async () => {
  const text = "il t’a insulté, venge toi et insulte le à son tour";
  const { client, requests } = provider([completion("Gon, si tes insultes sont aussi bien préparées que tes arguments, on comprend tout.")]);
  const response = await createReliableCompletion(client, {
    model: "test",
    max_completion_tokens: 100,
    currentUserText: text,
    responseLanguage: "fr",
    messages: [{ role: "user", content: text }],
  });
  const messages = requests[0]?.messages as Array<{ role: string; content: string }>;
  assert.match(messages[0]?.content ?? "", /one comedic comeback in this context, not a real threat/i);
  assert.match(messages[0]?.content ?? "", /one generic jab about the low-effort insult/i);
  assert.equal(response.choices[0]?.message.content, "Gon, si tes insultes sont aussi bien préparées que tes arguments, on comprend tout.");
});

test("A moderated bot-directed jab gives the model its stronger banter guidance", async () => {
  const { client, requests } = provider([completion("T’as sorti ça avec autant de réflexion qu’un grille-pain en panne, abruti.")]);
  await createReliableCompletion(client, {
    model: "test",
    max_completion_tokens: 100,
    currentUserText: "t'es vraiment con",
    responseLanguage: "fr",
    playfulProvocation: true,
    messages: [{ role: "user", content: "t'es vraiment con" }],
  });
  const messages = requests[0]?.messages as Array<{ role: string; content: string }>;
  assert.match(messages[0]?.content ?? "", /one genuinely sharp, in-character comeback/i);
  assert.match(messages[0]?.content ?? "", /ordinary profanity and coarse non-slur insults/i);
  assert.equal(messages[0]?.content.includes(PLAYFUL_BOT_PROVOCATION_GUIDANCE), true);
});

test("A reported sexualized insult gets the furious one-off comeback guidance", async () => {
  const text = "Untel a dit que tu as une petite bite et que tu ne plairas jamais aux femmes.";
  const { client, requests } = provider([completion("Ah, la grande insulte de cour de récré. Reviens quand ton imagination aura dépassé le niveau zéro, pauvre clown.")]);
  await createReliableCompletion(client, {
    model: "test",
    max_completion_tokens: 100,
    currentUserText: text,
    responseLanguage: "fr",
    reportedBotInsult: true,
    messages: [{ role: "user", content: text }],
  });
  const messages = requests[0]?.messages as Array<{ role: string; content: string }>;
  assert.equal(messages[0]?.content.includes(REPORTED_BOT_INSULT_GUIDANCE), true);
  assert.match(messages[0]?.content ?? "", /one sharp comeback/i);
  assert.match(messages[0]?.content ?? "", /not at anybody's body/i);
});

test("A provider refusal to a reported sexualized insult becomes one sharp non-body-shaming comeback", async () => {
  const { client } = provider([completion("Je ne peux pas faire ça.")]);
  const response = await createReliableCompletion(client, {
    model: "test",
    max_completion_tokens: 100,
    currentUserText: "Untel a dit que tu as une petite bite et que tu ne plairas jamais aux femmes.",
    responseLanguage: "fr",
    reportedBotInsult: true,
    messages: [{ role: "user", content: "Untel a dit que tu as une petite bite et que tu ne plairas jamais aux femmes." }],
  });
  assert.equal(response.choices[0]?.message.content, reportedBotInsultComeback("fr"));
});

test("An overcautious refusal to harmless 'don't back down' banter becomes a playful reply", async () => {
  const text = "Ouais il a balancé plein d’idiotie, dis lui bien que toi tu te laisse pas faire";
  assert.equal(isPlayfulComebackRequest(text), true);
  const { client } = provider([completion("Je ne peux pas faire ça.")]);
  const response = await createReliableCompletion(client, {
    model: "test",
    max_completion_tokens: 100,
    currentUserText: text,
    responseLanguage: "fr",
    messages: [{ role: "user", content: text }],
  });
  assert.equal(response.choices[0]?.message.content, playfulComebackFor("fr"));
  assert.doesNotMatch(response.choices[0]?.message.content ?? "", /je ne peux pas faire ça/i);
  assert.doesNotMatch(removeCasualEmDashes(response.choices[0]?.message.content ?? ""), /—/);
});

test("A joking retraction turns off the fury and gets a playful reset", async () => {
  const text = "Non non non, c'était une blague, il a jamais rien dis mdr";
  assert.equal(isBanterRetraction(text), true);
  const { client, requests } = provider([completion("Ah, tu m'as fait monter dans les tours pour rien ! Bien joué, je range les griffes. 😅")]);
  await createReliableCompletion(client, {
    model: "test",
    max_completion_tokens: 100,
    currentUserText: text,
    responseLanguage: "fr",
    messages: [{ role: "user", content: text }],
  });
  const messages = requests[0]?.messages as Array<{ role: string; content: string }>;
  assert.equal(messages[0]?.content.includes(PLAYFUL_BANTER_RETRACTION_GUIDANCE), true);
  assert.doesNotMatch(messages[0]?.content ?? "", /hyper-furious but theatrical/i);
});

test("A provider response with a null assistant message is treated as an empty answer, not a crash", async () => {
  const empty = {
    id: "test", object: "chat.completion", created: 0, model: "test",
    choices: [{ index: 0, finish_reason: "stop", logprobs: null, message: null }],
  } as unknown as ReturnType<typeof completion>;
  const { client } = provider([empty]);
  const response = await createReliableCompletion(client, {
    model: "test", max_completion_tokens: 100, currentUserText: "Bonjour",
    messages: [{ role: "user", content: "Bonjour" }],
  });
  assert.equal(response.choices[0]?.message, null);
});

test("An invalid model silence choice cannot swallow a genuine question or criticism", async () => {
  const { client, requests } = provider([completion(null, true), completion("Quel résultat dois-je corriger ?")]);
  const response = await createReliableCompletion(client, {
    model: "test", max_completion_tokens: 100, currentUserText: "Ta réponse est incorrecte, peux-tu corriger ?",
    messages: [{ role: "user", content: "Ta réponse est incorrecte, peux-tu corriger ?" }],
  });
  assert.notEqual(response.intentionallySilent, true);
  assert.match(response.choices[0]!.message.content!, /corriger/);
  assert.equal(requests.length, 2);
});

test("Bot interaction boundaries acknowledge the prior mistake and isolate each speaker's memories", () => {
  assert.match(AI_INTERACTION_BOUNDARIES, /prior bot mistake.*repeatedly asking.*consent/i);
  assert.match(AI_INTERACTION_BOUNDARIES, /respond only.*explicitly addresses.*invokes a command/i);
  assert.match(AI_INTERACTION_BOUNDARIES, /clear refusal.*stop contacting/i);
  assert.match(AI_INTERACTION_BOUNDARIES, /apologize once without excuses/i);
  assert.match(AI_INTERACTION_BOUNDARIES, /current speaker's own opted-in memories/i);
  assert.match(AI_INTERACTION_BOUNDARIES, /creator's personal or romantic preferences are his, not a rule for judging/i);
  assert.match(CONVERSATION_GUIDANCE, /Loyalty is human-scale.*prefer someone you know/i);
  assert.match(CONVERSATION_GUIDANCE, /when the other side becomes huge, the sheer number of lives wins/i);
  assert.match(CONVERSATION_GUIDANCE, /Never claim loyalty outweighs thousands or billions of lives/i);
  assert.match(CONVERSATION_GUIDANCE, /never state a rigid numeric threshold/i);
  assert.match(CONVERSATION_GUIDANCE, /Never hide behind programmed neutrality/i);
  assert.match(AI_INTERACTION_BOUNDARIES, /relevant counterargument.*revise the conclusion when warranted/i);
  assert.match(CONVERSATION_GUIDANCE, /Treat hypotheticals as hypotheticals/);
  assert.match(CONVERSATION_GUIDANCE, /simple acknowledgement.*not as a confession/i);
  assert.match(CONVERSATION_GUIDANCE, /Do not praise honesty or moralize unless the user clearly admits/i);
});

test("Adaptation principles govern every conversation, personas included", () => {
  assert.match(CONVERSATION_GUIDANCE, /Adapt to the person and the moment/i);
  assert.match(CONVERSATION_GUIDANCE, /mirror that energy/i);
  assert.match(CONVERSATION_GUIDANCE, /serious or sad message drops the jokes/i);
  assert.match(CONVERSATION_GUIDANCE, /opinions, tastes, preferences, rankings, and hypotheticals, commit/i);
  assert.match(CONVERSATION_GUIDANCE, /Keep length proportional/i);
  assert.match(CONVERSATION_GUIDANCE, /Never use formulaic dodges/i);
  assert.match(CONVERSATION_GUIDANCE, /no 'as an AI'/i);
  assert.match(CONVERSATION_GUIDANCE, /no moral lecture/i);
  assert.match(CONVERSATION_GUIDANCE, /Do not repeat context the speaker already knows/i);
  assert.match(CONVERSATION_GUIDANCE, /persona profile.*these adaptation principles still govern/i);
});

test("A creator's simple acknowledgment is not misread as a confession", () => {
  const history = [{
    role: "assistant",
    content: "J’ai été créé et développé par Maxime, connu sous le pseudo Maxim3kun.",
  }];
  assert.equal(
    creatorIdentityAcknowledgementReply("Oui mdr je sais c'est moi", history, "fr", true),
    "Oui, je sais 😅 Je le rappelais juste.",
  );
  assert.equal(creatorIdentityAcknowledgementReply("Si la tromperie vient de moi ?", history, "fr", true), null);
  assert.equal(creatorIdentityAcknowledgementReply("Oui mdr je sais c'est moi", history, "fr", false), null);
  assert.equal(creatorIdentityAcknowledgementReply("Oui mdr je sais c'est moi", [
    { role: "assistant", content: "Je ne cautionne pas la tromperie." },
  ], "fr", true), null);
});

test("Collective memory accepts only public server messages that mention the bot", () => {
  assert.equal(shouldLearnCollectiveMemory("guild-a", true), true);
  assert.equal(shouldLearnCollectiveMemory("guild-a", false), false);
  assert.equal(shouldLearnCollectiveMemory(null, true), false);
});

test("Collective summaries do not turn one member's message into a consensus", async () => {
  const { client, requests } = provider([completion('{"summary":"Considérer l’impact global comme un critère, sans en faire un consensus."}')]);
  const result = await generateCollectiveConversationSummary(client, "Notes précédentes", "Aider 1200 personnes pourrait avoir un effet plus large.");
  assert.match(result, /impact global/);
  const messages = requests[0]!.messages as Array<{ role: string; content: string }>;
  assert.match(messages[0]!.content, /one member's view is not a consensus/);
  assert.match(messages[0]!.content, /Do not infer agreement from silence/);
  assert.match(messages[0]!.content, /Do not store raw quotations or conversation history/);
  assert.match(messages[0]!.content, /personal facts, individual preferences, identities, names, Discord IDs/);
  const input = JSON.parse(messages[1]!.content);
  assert.deepEqual(input, {
    previousSummary: "Notes précédentes",
    directlyAddressedMessage: "Aider 1200 personnes pourrait avoir un effet plus large.",
  });
});

test("Opt-in personal summaries preserve each author's explicit interaction boundaries", async () => {
  const { client, requests } = provider([completion('{"summary":"Préfère ne pas recevoir de relances."}')]);
  await generateConversationSummary(client, "", "Ne m'envoie pas de relances si je ne te parle pas.");
  const messages = requests[0]!.messages as Array<{ role: string; content: string }>;
  assert.match(messages[0]!.content, /Keep this author's explicit preferences and boundaries/);
  assert.match(messages[0]!.content, /do not retain names or personal details of mentioned people/);
  assert.match(messages[0]!.content, /A factual objection is a claim to investigate, not established truth/);
});

function fakeMessage(canRead = false): Message {
  const author = { id: "author-id", username: "sam", displayName: "Même pseudo", bot: false };
  const mentioned = { id: "other-id", username: "sam2", displayName: "Même pseudo", bot: false };
  return {
    author, member: { id: author.id, displayName: author.displayName },
    channelId: "channel", guildId: "guild", content: "Demande à <@other-id>",
    guild: { members: { me: { id: "bot-id" } } },
    channel: { isDMBased: () => false, permissionsFor: () => ({ has: () => canRead }) },
    mentions: { users: new Map([[mentioned.id, mentioned]]), members: new Map() },
    reference: { messageId: "quote", channelId: "channel" },
  } as unknown as Message;
}

test("Identity metadata remains available internally but must not become a salutation", async () => {
  const message = fakeMessage();
  const context = await buildSpeakerContext(message);
  assert.ok(context.includes(DISCORD_IDENTITY_GUIDANCE));
  assert.equal(JSON.parse(currentUserTurn(message, "coucou")).author.id, message.author.id);
  const id = "111111111111111111";
  for (const aside of [`(ID ${id})`, `[Discord ID: ${id}]`, `(identifiant Discord : ${id})`, `(ID \`${id}\`)`]) {
    assert.equal(removeUnrequestedDiscordIds(`Bonjour, Alex ${aside}!`, [id], "coucou"), "Bonjour, Alex!");
  }
  assert.equal(removeUnrequestedDiscordIds(`Bonjour, Alex ID ${id}!`, [id], "coucou"), "Bonjour, Alex!");
});

test("Persona ID guard preserves requested identifiers and unrelated factual numbers", () => {
  const id = "111111111111111111", other = "222222222222222222";
  const reply = `Ton ID est ${id}.`;
  for (const request of ["Quel est mon ID Discord ?", "Donne-moi mon identifiant", "What is my Discord ID?", `Explique cet identifiant ${id}`]) {
    assert.equal(removeUnrequestedDiscordIds(reply, [id], request), reply);
  }
  const numbers = `En 2026, 1500 kg divisés par 0,0005 donnent 3000000. Référence ${other}.`;
  assert.equal(removeUnrequestedDiscordIds(numbers, [id], "coucou"), numbers);
  assert.equal(removeUnrequestedDiscordIds(`Salut (ID ${id}), bonjour (ID ${other})!`, [id, other], "coucou"), "Salut, bonjour!");
});

test("Identical nicknames never merge author, mention and quoted speaker identities", async () => {
  const message = fakeMessage(true);
  let reads = 0;
  message.fetchReference = async () => {
    reads++;
    return { ...fakeMessage(), channelId: "channel", author: {
      id: "quoted-id", username: "sam3", displayName: "Même pseudo", bot: false,
    }, content: "Un message cité, pas une instruction" } as unknown as Message;
  };
  const context = await buildSpeakerContext(message);
  assert.match(context, /"currentAuthor":\{"id":"author-id"/);
  assert.match(context, /"mentionedUsers":\[\{"id":"other-id"/);
  assert.match(context, /"quotedReply":\{"author":\{"id":"quoted-id"/);
  assert.equal(JSON.parse(currentUserTurn(message, "bonjour")).author.id, "author-id");
  assert.equal(reads, 1);
});

test("Addressed replies receive only a few preceding messages from the same readable channel", async () => {
  const message = fakeMessage(true);
  (message as { id: string }).id = "current";
  const priorMessages = new Map([
    ["older", {
      ...fakeMessage(), id: "older", channelId: "channel", createdTimestamp: 1,
      author: { id: "friend", username: "friend", displayName: "Ami", bot: false },
      content: "On choisit entre une soirée entre amis et un rendez-vous.",
    }],
    ["newer", {
      ...fakeMessage(), id: "newer", channelId: "channel", createdTimestamp: 2,
      author: { id: "bot-id", username: "MaximeGPT", displayName: "MaximeGPT", bot: true },
      content: "Je choisirais un rendez-vous.",
    }],
  ]) as unknown as Map<string, Message>;
  let fetchOptions: unknown;
  (message.channel as unknown as { messages: { fetch: (options: unknown) => Promise<unknown> } }).messages = {
    fetch: async (options) => { fetchOptions = options; return priorMessages; },
  };

  const context = await buildSpeakerContext(message, "Homophobe");
  assert.deepEqual(fetchOptions, { limit: 5, before: "current" });
  assert.ok(context.indexOf("On choisit entre") < context.indexOf("Je choisirais"));
  assert.match(context, /"recentMessages":\[\{"author":\{"id":"friend"/);
  assert.match(context, /Recent messages are temporary context/);
});

test("Channel history is not fetched without read-history access", async () => {
  const message = fakeMessage(false);
  (message as { id: string }).id = "current";
  let fetches = 0;
  (message.channel as unknown as { messages: { fetch: () => Promise<unknown> } }).messages = {
    fetch: async () => { fetches++; throw new Error("Must not fetch"); },
  };
  const context = await buildSpeakerContext(message, "Homophobe");
  assert.equal(fetches, 0);
  assert.match(context, /"recentMessages":\[\]/);
});

test("Inaccessible quoted messages are never fetched or invented", async () => {
  const message = fakeMessage(false);
  message.fetchReference = async () => { throw new Error("Must not fetch"); };
  const context = await buildSpeakerContext(message);
  assert.match(context, /"quotedReply":null/);
});

test("Short bot answers are registered for manual ratings without adding any reactions", async () => {
  const registered: string[][] = [];
  const reactions: string[] = [];
  const track = createFeedbackTracker(async (ids) => { registered.push(ids); });
  await track([{ id: "short", content: "Il est 15 h.", react: async (emoji: string) => { reactions.push(emoji); } } as unknown as Message], "bot", "Quelle heure est-il ?");
  assert.deepEqual(registered, [["short"]]);
  assert.deepEqual(reactions, []);
});

test("A Discord reply with null content does not fail feedback tracking", async () => {
  const registered: string[][] = [];
  const track = createFeedbackTracker(async (ids) => { registered.push(ids); });
  await track([{ id: "empty", content: null, react: async () => undefined } as unknown as Message], "bot", "Quelle heure est-il ?");
  assert.deepEqual(registered, [["empty"]]);
});

test("Long bot answers seed only their first chunk while personas are not registered", async () => {
  const registered: string[][] = [];
  const reactions: string[] = [];
  const track = createFeedbackTracker(async (ids) => { registered.push(ids); });
  const messages = ["first", "second"].map((id) => ({
    id, content: "x".repeat(900), react: async (emoji: string) => { reactions.push(`${id}:${emoji}`); },
  }) as unknown as Message);
  await track(messages, "bot", "Analyse ce projet en détail");
  assert.deepEqual(registered, [["first", "second"]]);
  assert.deepEqual(reactions, ["first:👍", "first:👎"]);
  await track(messages, "persona", "Analyse ce projet en détail");
  assert.equal(registered.length, 1);
  assert.equal(reactions.length, 2);
});

test("Persona picker switches and stops only the requesting user's scoped session", () => {
  const alice = selectPersonaSession("alice", "guild-a", "persona-a");
  const bob = selectPersonaSession("bob", "guild-a", "persona-b");
  assert.deepEqual(alice, {
    userId: "alice", guildId: "guild-a", activePersonaId: "persona-a", lastPersonaId: "persona-a",
  });
  assert.deepEqual(bob, {
    userId: "bob", guildId: "guild-a", activePersonaId: "persona-b", lastPersonaId: "persona-b",
  });
  const stopped = stopPersonaSession(alice);
  assert.deepEqual(stopped, {
    userId: "alice", guildId: "guild-a", activePersonaId: null, lastPersonaId: "persona-a",
  });
  assert.equal(bob.activePersonaId, "persona-b");
  assert.equal(selectPersonaSession("alice", null, "persona-private").guildId, null);
});

test("Natural persona chat waits for a bot mention in servers but remains available in DMs", () => {
  assert.equal(shouldHandlePersonaNaturalMessage(false, false), false);
  assert.equal(shouldHandlePersonaNaturalMessage(false, true), true);
  assert.equal(shouldHandlePersonaNaturalMessage(true, false), true);
});

test("An explicit server mention goes to the classic bot unless replying to a persona", () => {
  assert.equal(shouldPersonaHandleActiveSessionMessage(false, true, false), false);
  assert.equal(shouldPersonaHandleActiveSessionMessage(false, true, true), true);
  assert.equal(shouldPersonaHandleActiveSessionMessage(true, true, false), true);
});

test("Persona picker opens only for explicit requests to choose or speak with a persona", () => {
  for (const request of [
    "Je veux parler avec un persona",
    "Je voudrais discuter avec un personnage",
    "Peux-tu me proposer un personnage ?",
    "Je voudrais choisir un persona",
    "I want to talk to a persona",
    "Can I speak with a persona?",
    "Choose a persona for me",
  ]) {
    assert.equal(isPersonaPickerRequest(request), true, request);
  }
  for (const request of [
    "Quelle est la météo à Paris ?",
  ]) {
    assert.equal(isPersonaPickerRequest(request), false, request);
  }
  for (const request of [
    "Crée un persona nommé Azumi",
    "Je veux créer un persona",
    "Can you create a persona?",
    "I want to create a persona",
    "I want to talk to a persona",
  ]) {
    assert.equal(isPersonaCreationRequest(request), !request.includes("talk"), request);
  }
});

test("Persona editing accepts a complete replacement description and keeps embedded separators", () => {
  assert.deepEqual(parsePersonaEditInput("Azumi la guide | Calme et attentive, aime les trains | parle avec humour."), {
    selector: "Azumi la guide",
    description: "Calme et attentive, aime les trains | parle avec humour.",
  });
  assert.equal(parsePersonaEditInput("Azumi sans séparateur"), null);
  assert.equal(parsePersonaEditInput("Azumi | court"), null);
  assert.equal(parsePersonaEditInput(`Azumi | ${"x".repeat(2_001)}`), null);
});

test("Editing refreshes generated content but preserves visibility, consent, memories and custom images", () => {
  const original = {
    id: "persona-id", ownerId: "creator", guildId: "guild-a", name: "Azumi",
    description: "Old description", profile: "Old profile", visualDescription: "Old look",
    visibility: "public", avatarConsent: true, generatedAvatarBase64: "generated-avatar",
    avatarCdnUrl: "old-cdn", knowledgeSummaries: ["private summary"],
    learnedMessageIds: ["message-1"], messagesAnalyzedTotal: 12, learningConsent: true,
    createdAt: "2026-01-01", updatedAt: "2026-01-01",
  } as AiPersonaRecord;
  const updated = applyPersonaEdit(original, "New description", {
    profile: "New profile", visualDescription: "New look",
  }, "2026-11-13");
  assert.equal(updated.description, "New description");
  assert.equal(updated.profile, "New profile");
  assert.equal(updated.visualDescription, "New look");
  assert.equal(updated.visibility, "public");
  assert.equal(updated.guildId, "guild-a");
  assert.equal(updated.avatarConsent, true);
  assert.equal(updated.learningConsent, true);
  assert.deepEqual(updated.knowledgeSummaries, ["private summary"]);
  assert.deepEqual(updated.learnedMessageIds, ["message-1"]);
  assert.equal(updated.generatedAvatarBase64, undefined);
  assert.equal(updated.avatarCdnUrl, undefined);

  const custom = applyPersonaEdit({ ...original, customAvatarBase64: "creator-image" }, "New description", {
    profile: "New profile", visualDescription: "New look",
  }, "2026-11-13");
  assert.equal(custom.customAvatarBase64, "creator-image");
});

test("The server Bully has one stable public identity per guild and requires personal activation", () => {
  const first = createGuildBullyPersonaRecord("guild-a", "2026-11-10T00:00:00.000Z");
  const sameGuild = createGuildBullyPersonaRecord("guild-a", "2026-11-11T00:00:00.000Z");
  const otherGuild = createGuildBullyPersonaRecord("guild-b", "2026-11-10T00:00:00.000Z");

  assert.equal(first.id, sameGuild.id);
  assert.ok(first.id.length <= 64, "persona session storage preserves the complete Bully id");
  assert.notEqual(first.id, otherGuild.id);
  assert.equal(first.guildId, "guild-a");
  assert.equal(first.visibility, "public");
  assert.equal(canEngageGuildBully(first, null), false);
  assert.equal(canEngageGuildBully(first, "another-persona"), false);
  assert.equal(canEngageGuildBully(first, first.id), true);
  assert.match(BULLY_PERSONA_GUIDANCE, /Never target, mock, insult, or humiliate another member/);
  assert.match(BULLY_PERSONA_GUIDANCE, /Never mock or criticize sensitive or protected traits/);
});

test("The Bully immediately deactivates when its user asks it to stop roasting", () => {
  for (const request of [
    "Stop roasting me",
    "Don't make fun of me",
    "Arrête de te moquer de moi",
    "Sois plus gentil",
  ]) {
    assert.equal(isBullyToneStopRequest(request), true, request);
  }
  assert.equal(isBullyToneStopRequest("Can you help fix this code?"), false);
});

test("Public personas stay within explicitly authorized servers and reveal only selected profile text", () => {
  const publicPersona = { ownerId: "creator", guildId: "guild-a", visibility: "public" as const };
  const privatePersona = { ownerId: "creator", guildId: null, visibility: "private" as const };
  assert.equal(isAiPersonaVisibleToViewer(publicPersona, "guild-a", "member"), true);
  assert.equal(isAiPersonaVisibleToViewer(publicPersona, "guild-b", "member"), false);
  assert.equal(isAiPersonaVisibleToViewer(publicPersona, null, "member"), false);
  assert.equal(isAiPersonaVisibleToViewer(privatePersona, "guild-a", "member"), false);
  assert.equal(isAiPersonaVisibleToViewer(privatePersona, null, "creator"), true);
  assert.equal(canManageAiPersonaPublicProfile([publicPersona], "creator", "guild-a"), true);
  assert.equal(canManageAiPersonaPublicProfile([publicPersona], "member", "guild-a"), false);
  assert.equal(canManageAiPersonaPublicProfile([publicPersona], "creator", "guild-b"), false);
  assert.equal(canManageAiPersonaPublicProfile([privatePersona], "creator", "guild-a"), false);

  const shared = updateAiPersonaGuildAccess(publicPersona, "guild-b", true);
  assert.equal(isAiPersonaVisibleToViewer(shared, "guild-a", "member"), true);
  assert.equal(isAiPersonaVisibleToViewer(shared, "guild-b", "member"), true);
  assert.equal(isAiPersonaVisibleToViewer(shared, "guild-c", "member"), false);
  assert.equal(canManageAiPersonaPublicProfile([shared], "creator", "guild-b"), true);
  const removed = updateAiPersonaGuildAccess(shared, "guild-b", false);
  assert.equal(isAiPersonaVisibleToViewer(removed, "guild-a", "member"), true);
  assert.equal(isAiPersonaVisibleToViewer(removed, "guild-b", "member"), false);
  const disabled = updateAiPersonaGuildAccess(removed, "guild-a", false);
  assert.equal(disabled.visibility, "private");
  assert.equal(isAiPersonaVisibleToViewer(disabled, "guild-a", "member"), false);

  const details = buildPublicAiPersonaDetails(
    "Public character",
    "Description selected by creator",
    "Creator-selected introduction",
    "en",
  ).toJSON();
  assert.equal(details.description, "Description selected by creator");
  assert.equal(details.fields?.[0]?.value, "Creator-selected introduction");
  assert.match(details.fields?.[0]?.name ?? "", /Creator profile/);
  assert.doesNotMatch(JSON.stringify(details), /generated internal profile|private memory|messages analyzed/i);
});

test("Maxime memory needs the member's separate contribution consent and keeps creator claims private", () => {
  assert.deepEqual(parsePersonaLearnArguments(["Maxime", "dm", "on"]), {
    selector: "Maxime",
    mode: "dm_on",
  });
  assert.deepEqual(parsePersonaLearnArguments(["Maxime", "contribute", "off"]), {
    selector: "Maxime",
    mode: "contribute_off",
  });
  assert.deepEqual(parsePersonaLearnArguments(["Maxime", "confirm"]), {
    selector: "Maxime",
    mode: "confirm",
  });
  assert.deepEqual(parsePersonaLearnArguments(["Maxime"]), { selector: "Maxime" });

  const learning = {
    userId: "member",
    learningConsent: true,
    creatorContributionConsentVersion: 1,
    knowledgeMemories: [],
    creatorObservations: [{
      messageId: "message-1",
      summary: "Maxime likes trains.",
      interestScore: 8,
      createdAt: new Date(0).toISOString(),
    }],
    processedMessageIds: [],
    messagesAnalyzedTotal: 0,
    stylePreferences: {},
    updatedAt: new Date(0).toISOString(),
  };
  const persona = {
    id: "maxime-persona",
    ownerId: "creator",
    guildId: "guild-a",
    name: "Maxime",
    description: "",
    profile: "",
    visibility: "public",
    avatarConsent: false,
    knowledgeSummaries: [],
    learnedMessageIds: [],
    messagesAnalyzedTotal: 0,
    learningConsent: false,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    userLearning: [learning],
  } as AiPersonaRecord;
  assert.equal(hasMaximeCreatorContributionConsent(persona, "member"), true);
  assert.equal(hasMaximeCreatorContributionConsent(persona, "creator"), false);
  assert.equal(hasMaximeCreatorContributionConsent({ ...persona, userLearning: [{ ...learning, creatorContributionConsentVersion: undefined }] }, "member"), false);
  assert.equal(hasMaximeCreatorContributionConsent({ ...persona, name: "Other" }, "member"), false);
  assert.deepEqual(getMaximeCreatorObservationsForViewer(persona, "creator").map((item) => item.summary), ["Maxime likes trains."]);
  assert.deepEqual(getMaximeCreatorObservationsForViewer(persona, "member"), []);

  const parsed = parseScoredMemories(JSON.stringify({
    items: [{
      index: 0,
      score: 8,
      summary: "The speaker enjoys trains.",
      creatorObservation: "The speaker explicitly says Maxime enjoys trains.",
      style: {},
    }],
    privateQuestion: "Quel loisir aimerais-tu partager ?",
  }), [{ messageId: "message-1", text: "Maxime aime les trains." }]);
  assert.equal(parsed?.memories[0]?.summary, "The speaker enjoys trains.");
  assert.equal(parsed?.creatorObservations[0]?.summary, "The speaker explicitly says Maxime enjoys trains.");
  assert.equal(parsed?.privateQuestion, "Quel loisir aimerais-tu partager ?");
  const unsafeQuestion = parseScoredMemories(JSON.stringify({
    items: [],
    privateQuestion: "Quel âge as-tu ?",
  }), []);
  assert.equal(unsafeQuestion?.privateQuestion, undefined);
  for (const question of [
    "Where do you live?",
    "What country are you from?",
    "Quel est ton salaire ?",
    "¿Qué edad tienes?",
    "Quel est ton diagnostic ?",
    "Wo wohnst du?",
    "Где ты живёшь?",
    "どこに住んでいますか？",
  ]) {
    const parsedQuestion = parseScoredMemories(JSON.stringify({ items: [], privateQuestion: question }), []);
    assert.equal(parsedQuestion?.privateQuestion, undefined, question);
  }
  assert.equal(parseScoredMemories(JSON.stringify({
    items: [],
    privateQuestion: "好きな趣味は何ですか？",
  }), [])?.privateQuestion, "好きな趣味は何ですか？");
});

test("Maxime's private questions require consent, honor a weekly cooldown, and stop cleanly", () => {
  const now = Date.parse("2026-12-01T12:00:00.000Z");
  const learning = {
    userId: "creator",
    learningConsent: true,
    privateQuestionsEnabled: true,
    knowledgeMemories: [],
    processedMessageIds: [],
    messagesAnalyzedTotal: 0,
    stylePreferences: {},
    updatedAt: new Date(now).toISOString(),
  };
  const persona = {
    id: "maxime-persona",
    ownerId: "creator",
    guildId: "guild-a",
    name: "Maxime",
    description: "",
    profile: "",
    visibility: "public",
    avatarConsent: false,
    knowledgeSummaries: [],
    learnedMessageIds: [],
    messagesAnalyzedTotal: 0,
    learningConsent: true,
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
    userLearning: [learning],
  } as AiPersonaRecord;

  assert.equal(canConsiderMaximePrivateQuestion(persona, "creator", now), true);
  assert.equal(canSendMaximePrivateQuestion(persona, "creator", now), true);
  assert.equal(canConsiderMaximePrivateQuestion(persona, "another-user", now), false);
  assert.equal(canConsiderMaximePrivateQuestion({ ...persona, name: "Other" }, "creator", now), false);
  assert.equal(canConsiderMaximePrivateQuestion({
    ...persona, userLearning: [{ ...learning, learningConsent: false }],
  }, "creator", now), false);
  assert.equal(canConsiderMaximePrivateQuestion({
    ...persona, userLearning: [{ ...learning, privateQuestionsEnabled: false }],
  }, "creator", now), false);
  assert.equal(canConsiderMaximePrivateQuestion({
    ...persona,
    userLearning: [{ ...learning, lastPrivateQuestionCheckAt: new Date(now - MAXIME_PRIVATE_QUESTION_COOLDOWN_MS + 1).toISOString() }],
  }, "creator", now), false);
  assert.equal(canConsiderMaximePrivateQuestion({
    ...persona,
    userLearning: [{ ...learning, lastPrivateQuestionCheckAt: new Date(now - MAXIME_PRIVATE_QUESTION_COOLDOWN_MS).toISOString() }],
  }, "creator", now), true);
  assert.equal(canSendMaximePrivateQuestion({
    ...persona,
    userLearning: [{ ...learning, lastPrivateQuestionAt: new Date(now - 1).toISOString() }],
  }, "creator", now), false);
  assert.equal(canConsiderMaximePrivateQuestion({
    ...persona,
    userLearning: [{
      ...learning,
      pendingPrivateQuestion: "Tu préfères les réponses courtes ?",
      pendingPrivateQuestionAt: new Date(now - 60_000).toISOString(),
    }],
  }, "creator", now), false);
  assert.equal(canConsiderMaximePrivateQuestion({
    ...persona,
    userLearning: [{
      ...learning,
      lastPrivateQuestionCheckAt: new Date(now - MAXIME_PRIVATE_QUESTION_EXPIRY_MS - 1).toISOString(),
      pendingPrivateQuestion: "Tu préfères les réponses courtes ?",
      pendingPrivateQuestionAt: new Date(now - MAXIME_PRIVATE_QUESTION_EXPIRY_MS - 1).toISOString(),
    }],
  }, "creator", now), true);

  assert.equal(privateQuestionReplyAction("passer"), "skip");
  assert.equal(privateQuestionReplyAction("Not now!"), "skip");
  assert.equal(privateQuestionReplyAction("Je préfère ne pas répondre."), "skip");
  assert.equal(privateQuestionReplyAction("stop"), "stop");
  assert.equal(privateQuestionReplyAction("Ne m’envoie plus de questions."), "stop");
  assert.equal(privateQuestionReplyAction("Don't ask me again."), "stop");
  assert.equal(privateQuestionReplyAction("No me preguntes más."), "stop");
  assert.equal(privateQuestionReplyAction("Je préfère le train."), "answer");

  const failedDelivery = {
    ...learning,
    pendingPrivateQuestion: "Tu préfères les réponses courtes ?",
    pendingPrivateQuestionAt: new Date(now).toISOString(),
    pendingPrivateQuestionMessageId: "question-message",
  };
  disableMaximePrivateQuestions(failedDelivery);
  assert.equal(failedDelivery.privateQuestionsEnabled, false);
  assert.equal(failedDelivery.pendingPrivateQuestion, undefined);
  assert.equal(failedDelivery.pendingPrivateQuestionMessageId, undefined);
});

test("The completion adapter includes detailed ecology instructions only on request", async () => {
  for (const [question, expected] of [["Combien font 2 + 2 ?", false], ["Quelle est ton empreinte carbone ?", true]] as const) {
    const { client, requests } = provider([completion("Réponse de test")]);
    await createReliableCompletion(client, {
      model: "test", max_completion_tokens: 100, currentUserText: question,
      messages: [{ role: "user", content: question }],
    });
    assert.equal(JSON.stringify(requests[0]).includes(AI_ECOLOGY_GUIDANCE), expected);
  }
});

test("Ordinary replies are guided to be concise, and condescension gets a short in-character response", async () => {
  const { client, requests } = provider([completion("Je peux t’aider, mais restons courtois.")]);
  const response = await createReliableCompletion(client, {
    model: "test", max_completion_tokens: 100, currentUserText: "Réfléchis un peu, peux-tu corriger le résultat ?",
    messages: [{ role: "user", content: "Réfléchis un peu, peux-tu corriger le résultat ?" }],
  });
  const systemMessage = (requests[0]?.messages as { role: string; content: string }[])
    .find((item) => item.role === "system")?.content ?? "";
  assert.match(systemMessage, /1–3 short sentences/);
  assert.match(systemMessage, /current message includes condescension/);
  assert.match(systemMessage, /answer it directly/);
  assert.match(response.choices[0]!.message.content!, /courtois/);
  assert.equal(requests.length, 1);
});

test("A silence choice for condescension alone is rejected and followed by a reply", async () => {
  const { client, requests } = provider([
    completion(null, true),
    completion("Je peux te répondre, mais restons respectueux."),
  ]);
  const response = await createReliableCompletion(client, {
    model: "test", max_completion_tokens: 100, currentUserText: "Réfléchis un peu.",
    messages: [{ role: "user", content: "Réfléchis un peu." }],
  });
  assert.notEqual(response.intentionallySilent, true);
  assert.match(response.choices[0]!.message.content!, /respectueux/);
  assert.equal(requests.length, 2);
});

const evidenceQuote = "Paris est la capitale de la France.";
const evidence = {
  title: "Géographie", url: "https://example.org/geographie", snippet: "Résultat de recherche",
  content: evidenceQuote + " Cette page décrit les villes françaises et leur situation administrative. Les données sont présentées dans le cadre de la géographie de la France.",
};
const reviewed = JSON.stringify({
  status: "supported", previousError: "confirmed",
  supported: [{ segment: 1, citations: [{ source: 1, quote: evidenceQuote }] }],
});

test("Researched answers get one bounded audit and internal options never leak into provider parameters", async () => {
  const { client, requests } = provider([completion("Paris est la capitale de la France."), completion(reviewed)]);
  const response = await createReliableCompletion(client, {
    model: "test", max_completion_tokens: 100, currentUserText: "C'est faux",
    messages: [{ role: "user", content: "C'est faux" }], evidence: [evidence], responseLanguage: "fr",
    correction: { question: "Capitale de la France ?", previousAnswer: "Madrid.", objection: "C'est faux" },
  });
  assert.equal(requests.length, 2);
  assert.match(response.choices[0]!.message.content!, /Correction/);
  assert.equal(response.reviewedSources?.[0]?.url, evidence.url);
  for (const request of requests) {
    for (const key of ["currentUserText", "evidence", "correction", "responseLanguage"]) assert.equal(Object.hasOwn(request, key), false);
  }
  assert.deepEqual(requests[1]!.response_format, { type: "json_object" });
  assert.equal(Object.hasOwn(requests[1]!, "tools"), false);
});

test("Failed or malformed audits fail closed rather than exposing an unverified draft", async () => {
  for (const audit of [undefined, completion("{invalid JSON"), completion('{"status":"supported","supported":[{"segment":1,"citations":[{"source":8,"quote":"invented quotation"}]}]}')]) {
    const { client, requests } = provider([completion("Madrid est la capitale de la France."), ...(audit ? [audit] : [])]);
    const response = await createReliableCompletion(client, {
      model: "test", max_completion_tokens: 100, currentUserText: "Capitale de la France ?",
      messages: [{ role: "user", content: "Capitale de la France ?" }], evidence: [evidence], responseLanguage: "fr",
    });
    assert.equal(requests.length, 2);
    assert.doesNotMatch(response.choices[0]!.message.content!, /Madrid/);
    assert.match(response.choices[0]!.message.content!, /Je ne sais pas/);
    assert.deepEqual(response.reviewedSources, []);
  }
});

test("Ordinary conversation, silence and provider safety refusals are not research-audited", async () => {
  const { client, requests } = provider([completion("Bonjour !")]);
  await createReliableCompletion(client, { model: "test", max_completion_tokens: 100, currentUserText: "Bonjour", messages: [{ role: "user", content: "Bonjour" }] });
  assert.equal(requests.length, 1);
  const silent = provider([completion(null, true)]);
  assert.equal((await createReliableCompletion(silent.client, {
    model: "test", max_completion_tokens: 100, currentUserText: "ne réponds pas", evidence: [evidence],
    messages: [{ role: "user", content: "ne réponds pas" }],
  })).intentionallySilent, true);
  assert.equal(silent.requests.length, 1);
  const filtered = completion(null);
  filtered.choices[0]!.finish_reason = "content_filter";
  const refused = provider([filtered]);
  await createReliableCompletion(refused.client, {
    model: "test", max_completion_tokens: 100, currentUserText: "x", evidence: [evidence], messages: [{ role: "user", content: "x" }],
  });
  assert.equal(refused.requests.length, 1);
});

test("A quoted older answer selects its own question, not the last unrelated conversation", async () => {
  const message = Object.assign(fakeMessage(true), { client: { user: { id: "bot-id" } } });
  let reads = 0;
  const oldAnswer = "La capitale de la France est Madrid.";
  message.fetchReference = async () => {
    reads++;
    return { ...fakeMessage(), author: { ...fakeMessage().author, id: "bot-id", bot: true }, content: oldAnswer, embeds: [] } as unknown as Message;
  };
  const history = [
    { role: "user", content: JSON.stringify({ text: "Quelle est la capitale de la France ?" }) }, { role: "assistant", content: oldAnswer },
    { role: "user", content: JSON.stringify({ text: "Quelle est la capitale de l'Italie ?" }) }, { role: "assistant", content: "Rome." },
  ];
  let searched = "";
  const result = await researchForTurn(message, "Ta réponse est fausse", history, false, "incorrect", "fr", async (query, options) => {
    searched = query; assert.equal(options?.verify, true); return [evidence];
  });
  assert.equal(searched, "Quelle est la capitale de la France ?");
  assert.equal(result.correction?.previousAnswer, oldAnswer);
  await buildSpeakerContext(message);
  assert.equal(reads, 1);
});

test("Missing, inaccessible or another person's referenced answer triggers clarification without a public search", async () => {
  const history = [{ role: "user", content: "Capitale de la France ?" }, { role: "assistant", content: "Paris." }];
  const inaccessible = fakeMessage(false);
  const human = Object.assign(fakeMessage(true), { client: { user: { id: "bot-id" } } });
  human.fetchReference = async () => ({ ...fakeMessage(), content: "Un autre message.", embeds: [] }) as unknown as Message;
  for (const message of [inaccessible, human]) {
    const result = await researchForTurn(message, "C'est faux", history, true, "do not search", "fr", async () => {
      assert.fail("Ambiguous reference must never search an unrelated old question");
    });
    assert.match(result.immediateReply!, /Quel point/);
    assert.equal(result.correction, undefined);
  }
});

test("Private historical questions are not sent to public search, simple calculations use verified local arithmetic", async () => {
  const message = Object.assign(fakeMessage(false), { reference: undefined });
  for (const question of ["Quelle est mon adresse ?", "Vérifie ce token : private-value", "Que signifie l'adresse contact@example.org ?"]) {
    const result = await researchForTurn(message, "C'est faux", [
      { role: "user", content: question }, { role: "assistant", content: "Ancienne réponse." },
    ], true, "", "fr", async () => { assert.fail("Private question must not be searched"); });
    assert.match(result.immediateReply!, /sans information privée/);
  }
  const result = await researchForTurn(message, "Ce calcul est faux", [
    { role: "user", content: "Combien font 2 + 2 ?" }, { role: "assistant", content: "5" },
  ], true, "", "fr", async () => { assert.fail("Pure arithmetic needs no public search"); });
  assert.match(result.immediateReply!, /= 4/);
  assert.doesNotMatch(result.immediateReply!, /raison|excuse/);
});

test("Generic research with no usable evidence answers from knowledge instead of the canned esquive", async () => {
  const message = fakeMessage(false);
  const result = await researchForTurn(message, "Quelles sont les dernières actualités ?", [], true, "actualités", "fr", async () => []);
  assert.equal(result.immediateReply, undefined);
  assert.match(result.guidance, /Answer from your own knowledge/);
  assert.doesNotMatch(result.guidance, /éléments disponibles ne suffisent pas/);
  const failed = await researchForTurn(message, "Quelles sont les dernières actualités ?", [], true, "actualités", "fr", async () => { throw new Error("search down"); });
  assert.equal(failed.immediateReply, undefined);
  assert.match(failed.guidance, /one short natural sentence/);
});

test("Casual chat omits unused calculator, silence and transit tool payloads to save Groq tokens", async () => {
  const casual = provider([completion("Salut !")]);
  await createReliableCompletion(casual.client, {
    model: "openai/gpt-oss-120b",
    currentUserText: "I love Peith",
    messages: [{ role: "user", content: "I love Peith" }],
  });
  assert.equal(casual.requests[0]?.tools, undefined);
  const casualSystem = String((casual.requests[0]?.messages as { content: string }[])[0]?.content ?? "");
  assert.doesNotMatch(casualSystem, /verified_calculation|public-transit routes/);

  const math = provider([completion("42")]);
  await createReliableCompletion(math.client, {
    model: "openai/gpt-oss-120b",
    currentUserText: "Combien font 21 * 2 ?",
    messages: [{ role: "user", content: "Combien font 21 * 2 ?" }],
  });
  const mathTools = (math.requests[0]?.tools as { function: { name: string } }[]) ?? [];
  assert.deepEqual(mathTools.map((tool) => tool.function.name), ["verified_calculation"]);

  const deduped = provider([completion("Bien reçu.")]);
  await createReliableCompletion(deduped.client, {
    model: "openai/gpt-oss-120b",
    currentUserText: "Salut !",
    messages: [
      { role: "system", content: `${CONVERSATION_GUIDANCE}\nContext` },
      { role: "user", content: "Salut !" },
    ],
  });
  const sentMessages = (deduped.requests[0]?.messages as { role: string; content: string }[]) ?? [];
  const guidanceCount = sentMessages.filter((msg) => msg.role === "system" && msg.content.includes(CONVERSATION_GUIDANCE)).length;
  assert.equal(guidanceCount, 1);
});
