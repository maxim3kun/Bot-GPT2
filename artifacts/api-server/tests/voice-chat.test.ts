import assert from "node:assert/strict";
import test from "node:test";
import { disableVoiceChat, enableVoiceChat, isInVoice, isVoiceChatEnabledForUser, joinVoice, playVoiceActivationChime, sendVoiceChatResponse, setVoiceChatTurnHandler, shouldShowVoiceReplyText, speakText, toggleSubtitles, voiceSubtitlesEnabled, isSubtitlesListeningForUser } from "../src/discord/voice.js";
import { buildRadioSpeechMixArgs, createVoiceActivationChime, isSpokenStopCommand, isVoiceConversationFollowUp, isVoiceOperationalError, isVoiceQuestion, prepareVoiceInput, RADIO_DUCK_VOLUME, sanitizeSpeechText, spokenRadioStationCommand, VOICE_END_OF_SPEECH_MS, VOICE_FOLLOW_UP_WINDOW_MS } from "../src/discord/voice-audio-policy.js";
import { parseWhisperVerboseTranscript, voiceWhisperPrompt } from "../src/discord/voice-transcription-policy.js";
import { frenchMultiplicationSpeech, multiplicationTableReply, simpleArithmeticReply } from "../src/discord/ai-calculator.js";
import { fixture } from "./fixtures/voice-chat.js";

function makeMessage(guildId = "guild") {
  const replies: any[] = [];
  const sent: any[] = [];
  const voiceChannel = {
    id: "voice",
    name: "Test Voice",
    permissionsFor: () => ({ has: () => true }),
    guild: { voiceAdapterCreator: {} },
  };
  const member = { user: { id: "member", bot: false }, voice: { channelId: "voice", channel: voiceChannel } };
  const channel: any = {
    client: { user: { id: "bot" } },
    send: async (payload: any) => { sent.push(payload); return payload; },
    sendTyping: async () => {},
  };
  const message: any = {
    id: "command-id",
    guildId,
    author: { id: "member" },
    member,
    guild: { members: { me: { displayName: "Bot", user: { id: "bot" } } } },
    channel,
    reply: async (payload: any) => { replies.push(payload); return payload; },
  };
  return { message, replies, sent };
}

function nextTick() {
  return new Promise(resolve => setTimeout(resolve, 0));
}

test.beforeEach(() => {
  fixture.reset();
  process.env["GROQ_API_KEY"] = "test-only";
  setVoiceChatTurnHandler(async () => true);
});

test("Joining a voice channel does not start listening until a member opts in", async () => {
  const x = makeMessage("no-auto-listen");
  await joinVoice(x.message);
  fixture.connection.emit("ready");
  assert.equal(fixture.connection.receiver.speaking.listenerCount("start"), 0);
  assert.equal(fixture.subscriptions, 0);
  assert.equal(fixture.playerPlayCount, 0);
  assert.equal(voiceSubtitlesEnabled("no-auto-listen"), true, "subtitles are on by default");
  assert.match(x.replies[0], /désactivée/);
});

test("Voice chat joins the member's channel directly when the bot is not connected", async () => {
  const x = makeMessage("direct-voice-chat-join");
  assert.equal(fixture.connection, null);
  assert.equal(await enableVoiceChat(x.message), true);
  assert.equal(fixture.joinCalls, 1);
  assert.equal(fixture.connection.joinConfig.channelId, "voice");
  assert.equal(fixture.connection.receiver.speaking.listenerCount("start"), 1);
  assert.equal(fixture.playerPlayCount, 0, "idle voice chat stays silent");
  assert.equal(isVoiceChatEnabledForUser(x.message.guildId, x.message.author.id), true);
  assert.match(x.replies[0], /Chat vocal activé dans Test Voice/);
  assert.match(x.replies[0], /MaximeGPT/);
  assert.match(x.replies[0], /Sous-titres \*\*activés\*\*/);
  await disableVoiceChat(x.message);
  assert.equal(isVoiceChatEnabledForUser(x.message.guildId, x.message.author.id), false);
});

test("Voice replies show source and action buttons even when subtitles are off", () => {
  assert.equal(shouldShowVoiceReplyText(false, false), false);
  assert.equal(shouldShowVoiceReplyText(false, true), true);
  assert.equal(shouldShowVoiceReplyText(true, false), true);
});

test("Voice-chat opt-in reuses an active radio connection without stopping playback", async () => {
  const x = makeMessage("radio-voice-chat-join");
  await joinVoice(x.message);
  fixture.voiceCleanupHook?.(x.message.guildId);
  fixture.radioStates.set(x.message.guildId, { stationKey: "nrj", paused: false });
  const joinsBefore = fixture.joinCalls;
  const stopsBefore = fixture.radioStopCalls;
  const subscriptionsBefore = fixture.subscriptions;

  assert.equal(await enableVoiceChat(x.message), true);
  assert.equal(fixture.joinCalls, joinsBefore);
  assert.equal(fixture.radioStopCalls, stopsBefore);
  assert.equal(fixture.subscriptions, subscriptionsBefore);
  assert.equal(fixture.radioStates.has(x.message.guildId), true);
  assert.equal(fixture.connection.receiver.speaking.listenerCount("start"), 1);
  assert.equal(fixture.playerPlayCount, 0, "voice chat does not add background audio over radio");
  await disableVoiceChat(x.message);
});

test("Radio playback skips the activation chime to avoid a needless stream handoff", async () => {
  const x = makeMessage("radio-activation-chime");
  await joinVoice(x.message);
  assert.equal(await enableVoiceChat(x.message), true);
  fixture.radioStates.set(x.message.guildId, { stationKey: "nrj", paused: false });
  const mixesBefore = fixture.radioMixCalls;

  assert.equal(await playVoiceActivationChime(x.message.guildId), false);
  assert.equal(fixture.radioMixCalls, mixesBefore);
  await disableVoiceChat(x.message);
});

test("Starting radio preserves each member's explicit voice-chat opt-in", async () => {
  const x = makeMessage("radio-preserves-chat");
  await joinVoice(x.message);
  assert.equal(await enableVoiceChat(x.message), true);
  assert.equal(fixture.connection.receiver.speaking.listenerCount("start"), 1);
  fixture.voiceCleanupHook?.(x.message.guildId);
  assert.equal(isInVoice(x.message.guildId), true);
  assert.equal(fixture.connection.receiver.speaking.listenerCount("start"), 1);
  await disableVoiceChat(x.message);
});

test("Speech playback strips emoji and stage directions without changing the written answer", () => {
  assert.equal(sanitizeSpeechText("Je vais bien, merci 😊 ! *sourit*"), "Je vais bien, merci !");
  assert.equal(sanitizeSpeechText("Bonjour 👋 — voici la réponse."), "Bonjour — voici la réponse.");
});

test("The first audible voice response and full playback duration are measured separately", async () => {
  const x = makeMessage("voice-first-audible-metric");
  await joinVoice(x.message);
  let firstAudibleCalls = 0;
  const result = await speakText(
    x.message.guildId, "Réponse vocale de test.", "fr", undefined, false, undefined, true,
    () => { firstAudibleCalls += 1; },
  );

  assert.equal(result, true);
  assert.equal(firstAudibleCalls, 1);
  assert.ok(fixture.voiceMetrics.some(metric => metric.stage === "synthesis"));
  assert.ok(fixture.voiceMetrics.some(metric => metric.stage === "playback"));
  assert.doesNotMatch(JSON.stringify(fixture.voiceMetrics), /Réponse vocale de test|member|guild/);
});

test("The configured cloned voice speaks Japanese and English replies", async () => {
  fixture.elevenLabsFails = false;
  const x = makeMessage("multilingual-cloned-voice");
  await joinVoice(x.message);

  assert.equal(await speakText(x.message.guildId, "こんにちは。", "ja", undefined, false), true);
  assert.equal(await speakText(x.message.guildId, "Hello there.", "en", undefined, false), true);
  assert.deepEqual(fixture.elevenLabsCalls, ["こんにちは。", "Hello there."]);
});

test("Google TTS takes over for Japanese if cloned synthesis fails", async () => {
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = async input => {
    requests.push(String(input));
    return new Response(Buffer.from("google audio"), { status: 200, headers: { "content-type": "audio/mpeg" } });
  };
  try {
    const x = makeMessage("multilingual-voice-fallback");
    await joinVoice(x.message);
    assert.equal(await speakText(x.message.guildId, "こんにちは。", "ja", undefined, false), true);
    assert.deepEqual(fixture.elevenLabsCalls, ["こんにちは。"]);
    assert.equal(requests.length, 1);
    assert.match(requests[0]!, /tl=ja/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("French multiplication equations are spoken as natural number words", () => {
  assert.equal(
    frenchMultiplicationSpeech("Table de 10 :\n10 × 1 = 10\n10 × 7 = 70\n10 × 10 = 100"),
    "table de dix :\ndix fois un égale dix\n dix fois sept égale soixante-dix\n dix fois dix égale cent".replace(/\n /g, "\n"),
  );
});

test("Short French questions, calculations, numbers and abbreviations stay intact", () => {
  assert.equal(isVoiceQuestion("Combien font 5 x 5"), true);
  assert.equal(simpleArithmeticReply("Combien font 5 x 5 ?", "fr"), "5 × 5 = 25.");
  assert.match(multiplicationTableReply("Table de 10", "fr") ?? "", /10 × 10 = 100/);

  const transcript = parseWhisperVerboseTranscript({
    text: "Maxime GPT, dans 5 min je pars.",
    segments: [{
      text: "Maxime GPT, dans 5 min je pars.",
      avg_logprob: -0.2,
      no_speech_prob: 0.01,
      compression_ratio: 1.1,
    }],
  });
  assert.equal(transcript, "Maxime GPT, dans 5 min je pars.");
  assert.equal(prepareVoiceInput(transcript ?? "").transcript, "dans 5 min je pars.");
  assert.equal(voiceWhisperPrompt("fr"), "MaximeGPT, Maxime Duquette.");
  assert.equal(voiceWhisperPrompt("en"), "MaximeGPT.");
});

test("Voice controls recognize stop and explicitly requested radio stations", () => {
  assert.equal(isSpokenStopCommand("Stop !"), true);
  assert.equal(isSpokenStopCommand("Arrête de parler"), true);
  assert.equal(isSpokenStopCommand("On va s'arrêter bientôt"), false);
  const stations = [{ key: "nrj", name: "NRJ" }, { key: "franceinter", name: "France Inter" }];
  assert.equal(spokenRadioStationCommand("Mets NRJ", stations), "nrj");
  assert.equal(spokenRadioStationCommand("Mets la radio France Inter s'il te plaît", stations), "franceinter");
  assert.equal(spokenRadioStationCommand("Parle-moi d'énergie", stations), null);
});

test("Voice input needs a wake phrase or clear direct request", () => {
  assert.equal(VOICE_END_OF_SPEECH_MS, 1_000);
  assert.deepEqual(prepareVoiceInput("MaximeGPT, tu peux m'aider ?"), {
    transcript: "tu peux m'aider ?",
    wakeWordDetected: true,
    directlyAddressed: true,
    shouldProcess: true,
  });
  assert.deepEqual(prepareVoiceInput("Maxime G P T, quelle heure est-il ?"), {
    transcript: "quelle heure est-il ?",
    wakeWordDetected: true,
    directlyAddressed: true,
    shouldProcess: true,
  });
  const shortQuestion = prepareVoiceInput("Ça va, Maxime ?");
  assert.equal(shortQuestion.wakeWordDetected, true);
  assert.equal(shortQuestion.transcript, "Ça va?");
  assert.equal(isVoiceQuestion(shortQuestion.transcript), true);
  for (const text of [
    "MaximeGPT4, tu peux m'aider ?",
    "Maxime GPD, tu peux m'aider ?",
    "Maxime, GPT, quelle heure est-il ?",
    "Maxim GPT, quelle heure est-il ?",
    "Salut Maxime GPT 4, réponds-moi.",
  ]) {
    const prepared = prepareVoiceInput(text);
    assert.equal(prepared.wakeWordDetected, true, text);
    assert.equal(prepared.shouldProcess, true, text);
    assert.doesNotMatch(prepared.transcript, /maxime/i, text);
  }
  for (const text of ["Dis MaximeGPT", "Dis MaximeGPT, combien font 5 x 5 ?"]) {
    const prepared = prepareVoiceInput(text);
    assert.equal(prepared.wakeWordDetected, true, text);
    assert.equal(prepared.shouldProcess, true, text);
  }
  for (const text of [
    "Comment ça va, Massime Duquette ?",
    "Maxime, tu peux me dire l'heure ?",
    "Maxime tu peux me dire l'heure",
    "What time is it, Maxime?",
  ]) {
    const prepared = prepareVoiceInput(text);
    assert.equal(prepared.wakeWordDetected, true, text);
    assert.equal(prepared.shouldProcess, true, text);
    assert.doesNotMatch(prepared.transcript, /maxime|massime|duquette/i, text);
  }
  assert.equal(prepareVoiceInput("Massime Duquette est arrivé hier.").shouldProcess, false);
  assert.equal(prepareVoiceInput("Pourquoi Maxime est parti ?").wakeWordDetected, false);
  assert.equal(prepareVoiceInput("Pourquoi Maxime est parti ?").transcript, "Pourquoi Maxime est parti ?");
  assert.equal(isVoiceQuestion(prepareVoiceInput("Pourquoi Maxime est parti ?").transcript), true);
  assert.equal(prepareVoiceInput("Maxime est-il parti ?").wakeWordDetected, false);
  assert.equal(prepareVoiceInput("Maxime est-il parti ?").transcript, "Maxime est-il parti ?");
  assert.equal(prepareVoiceInput("Comment va Maxime aujourd’hui ?").transcript, "Comment va Maxime aujourd’hui ?");
  assert.equal(prepareVoiceInput("Salut Maxime, GPT4, réponds-moi.").transcript, "réponds-moi.");
  assert.equal(prepareVoiceInput("Hey bot, réponds-moi").shouldProcess, true);
  assert.equal(prepareVoiceInput("Tu peux me dire l'heure ?").shouldProcess, true);
  assert.equal(prepareVoiceInput("Can you help me?").shouldProcess, true);
  assert.equal(prepareVoiceInput("Lance un minuteur de 20 minutes").shouldProcess, true);
  assert.equal(prepareVoiceInput("Envoie un message dans le salon vocal : Le test commence").shouldProcess, true);
  assert.equal(prepareVoiceInput("On parlait du match hier").shouldProcess, false);
  assert.equal(prepareVoiceInput("On parlait de MaximeGPT hier").shouldProcess, false);
  assert.equal(prepareVoiceInput("On parlait de MaximeGPD hier").shouldProcess, false);
  assert.equal(prepareVoiceInput("Maxime était au match").wakeWordDetected, false);
  assert.deepEqual(prepareVoiceInput("MaximeGPT"), {
    transcript: "",
    wakeWordDetected: true,
    directlyAddressed: true,
    shouldProcess: true,
  });
});

test("Voice follow-ups stay in context briefly and then require a fresh call", () => {
  const startedAt = 10_000;
  assert.equal(VOICE_FOLLOW_UP_WINDOW_MS, 120_000);
  assert.equal(isVoiceConversationFollowUp(startedAt, startedAt + 119_999), true);
  assert.equal(isVoiceConversationFollowUp(startedAt, startedAt + 120_001), false);
  assert.equal(isVoiceConversationFollowUp(undefined, startedAt), false);
  assert.equal(isVoiceConversationFollowUp(startedAt, startedAt - 1), false);
});

test("Any clearly spoken question may address the bot without its wake word", () => {
  for (const question of [
    "Comment ça va ?",
    "Et après ?",
    "Tu en penses quoi",
    "What time is it",
    "¿Qué hora es?",
  ]) {
    assert.equal(isVoiceQuestion(question), true, question);
  }
  for (const statement of [
    "Je vais bien.",
    "On parlait du match hier.",
    "Maxime était au match.",
  ]) {
    assert.equal(isVoiceQuestion(statement), false, statement);
  }
});

test("Whisper confidence metadata removes low-confidence and silence-like segments", () => {
  assert.equal(parseWhisperVerboseTranscript({
    text: "MaximeGPT répond.",
    segments: [{
      text: "MaximeGPT répond.",
      avg_logprob: -1.4,
      no_speech_prob: 0.87,
      compression_ratio: 1.2,
    }],
  }), null);
  assert.equal(parseWhisperVerboseTranscript({
    text: "MaximeGPT répond. Bonjour.",
    segments: [
      { text: "MaximeGPT répond.", avg_logprob: -1.4, no_speech_prob: 0.87, compression_ratio: 1.2 },
      { text: "Bonjour.", avg_logprob: -0.2, no_speech_prob: 0.01, compression_ratio: 1.1 },
    ],
  }), null, "uncertain speech beyond the wake word should ask the user to repeat");
  assert.equal(parseWhisperVerboseTranscript({
    text: "MaximeGPT4, quelle heure est-il ?",
    segments: [
      { text: "MaximeGPT4,", avg_logprob: -1.4, no_speech_prob: 0.87, compression_ratio: 1.2 },
      { text: "quelle heure est-il ?", avg_logprob: -0.2, no_speech_prob: 0.01, compression_ratio: 1.1 },
    ],
  }), "MaximeGPT4 quelle heure est-il?");
  assert.equal(parseWhisperVerboseTranscript({
    text: "Maxime GPT, comment tu vois ?",
    segments: [
      { text: "Maxime GPT, comment tu vois ?", avg_logprob: -1.3, no_speech_prob: 0.72, compression_ratio: 1.1 },
      { text: "?", avg_logprob: -0.1, no_speech_prob: 0.01, compression_ratio: 1.0 },
    ],
  }), null, "uncertain sentence content should not be silently rewritten");
  assert.equal(parseWhisperVerboseTranscript({ text: "Bonjour.", segments: [] }), "Bonjour.");
});

test("Voice chat does not speak warning or AI failure notices over the radio", () => {
  assert.equal(isVoiceOperationalError("⚠️ **IA** n’a pas pu terminer la demande. Réessaie plus tard."), true);
  assert.equal(isVoiceOperationalError("Désolé, une erreur m’empêche de répondre."), true);
  assert.equal(isVoiceOperationalError("Sorry, something went wrong. Try again in a moment."), true);
  assert.equal(isVoiceOperationalError("Je vais très bien, merci !"), false);
});

test("A failed radio mix skips TTS instead of pausing the music", async () => {
  const x = makeMessage("radio-mix-failure");
  await joinVoice(x.message);
  fixture.radioMixResult = false;
  assert.equal(await speakText(x.message.guildId, "Une réponse vocale."), false);
  assert.equal(fixture.radioPauseCalls, 0);
});

test("Activation sound is a short valid WAV and live-radio mixing keeps music under speech", () => {
  const chime = createVoiceActivationChime();
  assert.equal(chime.toString("ascii", 0, 4), "RIFF");
  assert.equal(chime.toString("ascii", 8, 12), "WAVE");
  assert.ok(chime.length < 30_000);
  const chimePeak = Math.max(...Array.from({ length: (chime.length - 44) / 2 }, (_, i) => Math.abs(chime.readInt16LE(44 + i * 2))));
  assert.ok(chimePeak < 1_000, "activation chime should stay quiet");

  const args = buildRadioSpeechMixArgs("https://radio.example/live.mp3", 1);
  const filter = args[args.indexOf("-filter_complex") + 1]!;
  assert.match(filter, new RegExp(`volume=${RADIO_DUCK_VOLUME}`));
  assert.match(filter, /amix=inputs=2:duration=shortest/);
  assert.equal(args.at(-1), "pipe:1");
  assert.throws(() => buildRadioSpeechMixArgs("file:///etc/passwd"));
});

test("Declined or unknown AI consent never activates voice capture", async () => {
  const x = makeMessage("no-consent");
  await joinVoice(x.message);
  fixture.requireConsentResult = false;
  fixture.consent = "declined";
  assert.equal(await enableVoiceChat(x.message), false);
  assert.equal(fixture.connection.receiver.speaking.listenerCount("start"), 0);
  assert.equal(fixture.subscriptions, 0);
  assert.deepEqual(x.replies.slice(1), []);
});

test("Only the opted-in speaker is subscribed, and opting out cancels their stream", async () => {
  const x = makeMessage("per-user-opt-in");
  await joinVoice(x.message);
  assert.equal(await enableVoiceChat(x.message), true);
  fixture.connection.receiver.speaking.emit("start", "another-member");
  await nextTick();
  assert.equal(fixture.subscriptions, 0);

  fixture.connection.receiver.speaking.emit("start", "member");
  await nextTick();
  assert.equal(fixture.subscriptions, 1);
  await disableVoiceChat(x.message);
  assert.equal(fixture.destroyedStreams, 1);
  assert.equal(isInVoice("per-user-opt-in"), true);
});

test("Disabled AI features, missing transcription configuration and unavailable permissions fail closed", async () => {
  const x = makeMessage("disabled-ai");
  await joinVoice(x.message);
  fixture.guildAi = false;
  assert.equal(await enableVoiceChat(x.message), false);
  assert.equal(fixture.subscriptions, 0);

  const noKey = makeMessage("no-groq");
  await joinVoice(noKey.message);
  delete process.env["GROQ_API_KEY"];
  assert.equal(await enableVoiceChat(noKey.message), false);
  assert.equal(fixture.subscriptions, 0);

  process.env["GROQ_API_KEY"] = "test-only";
  const outsider = makeMessage("wrong-channel");
  await joinVoice(outsider.message);
  outsider.message.member.voice.channelId = "other";
  assert.equal(await enableVoiceChat(outsider.message), false);
  assert.equal(fixture.subscriptions, 0);
});

test("Voice replies follow the subtitle setting and show text before speech", async () => {
  const events: string[] = [];
  const hidden = await sendVoiceChatResponse(
    async () => { events.push("hidden-text"); return "sent-message"; },
    async () => { events.push("hidden-voice"); },
    false,
  );
  assert.equal(hidden, null);
  assert.deepEqual(events, ["hidden-voice"]);

  events.length = 0;
  const shown = await sendVoiceChatResponse(
    async () => { events.push("shown-text"); return "sent-message"; },
    async () => { events.push("shown-voice"); throw new Error("TTS unavailable"); },
    true,
  );
  assert.equal(shown, "sent-message");
  assert.deepEqual(events, ["shown-text", "shown-voice"]);
});

test("An opted-in speaker's clip is transcribed and only its text reaches the AI handler", async () => {
  const previousFetch = globalThis.fetch;
  const x = makeMessage("transcription-routing");
  const turns: any[] = [];
  globalThis.fetch = (async (input: any, init?: any) => {
    assert.equal(String(input), "https://api.groq.com/openai/v1/audio/transcriptions");
    assert.equal(init?.headers?.Authorization, "Bearer test-only");
    const form = init?.body as FormData;
    assert.equal(form.get("language"), "fr");
    assert.equal(form.get("prompt"), "MaximeGPT, Maxime Duquette.");
    assert.equal(form.get("temperature"), "0");
    assert.equal(form.get("response_format"), "verbose_json");
    return {
      ok: true,
      json: async () => ({
        text: "Est-ce qu'il pleut ?",
        language: "french",
        segments: [{
          text: "Est-ce qu'il pleut ?",
          avg_logprob: -0.2,
          no_speech_prob: 0.01,
          compression_ratio: 1.1,
        }],
      }),
    } as Response;
  }) as typeof fetch;
  try {
    setVoiceChatTurnHandler(async context => { turns.push(context); return true; });
    await joinVoice(x.message);
    assert.equal(await enableVoiceChat(x.message), true);
    assert.equal(fixture.playerPlayCount, 0, "voice chat stays silent between replies");
    fixture.connection.receiver.speaking.emit("start", "member");
    await nextTick();
    assert.equal(fixture.playerStopCount, 0, "voice chat does not start audio before a reply");
    fixture.decoder.emit("data", Buffer.alloc(288_000));
    fixture.decoder.emit("end");
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(turns.length, 1);
    assert.equal(fixture.playerPlayCount, 0, "voice chat does not add audio after a reply");
    assert.equal(turns[0].transcript, "Est-ce qu'il pleut?");
    assert.equal(turns[0].userId, "member");
    assert.equal(typeof turns[0].speechEndedAt, "number");
    assert.deepEqual(Object.keys(turns[0]).sort(), ["guildId", "message", "speechEndedAt", "transcript", "userId"]);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("Uncertain Whisper speech asks for a repeat instead of reaching the AI", async () => {
  const previousFetch = globalThis.fetch;
  const x = makeMessage("uncertain-transcription-repeat");
  let turns = 0;
  globalThis.fetch = (async () => ({
    ok: true,
    json: async () => ({
      text: "MaximeGPT, combien font cinq fois cinq ?",
      segments: [{
        text: "MaximeGPT, combien font cinq fois cinq ?",
        avg_logprob: -1.4,
        no_speech_prob: 0.87,
        compression_ratio: 1.2,
      }],
    }),
  }) as Response) as typeof fetch;
  try {
    setVoiceChatTurnHandler(async () => { turns += 1; return true; });
    await joinVoice(x.message);
    assert.equal(await enableVoiceChat(x.message), true);
    fixture.connection.receiver.speaking.emit("start", "member");
    await nextTick();
    fixture.decoder.emit("data", Buffer.alloc(288_000));
    fixture.decoder.emit("end");
    await new Promise(resolve => setTimeout(resolve, 20));

    assert.equal(turns, 0);
    assert.ok(x.sent.some(payload => String(payload?.content ?? payload).includes("Je n’ai pas compris cet extrait")));
  } finally {
    await disableVoiceChat(x.message);
    globalThis.fetch = previousFetch;
  }
});

test("A clearly spoken stop interrupts the current reply without sending it to the AI", async () => {
  const previousFetch = globalThis.fetch;
  const x = makeMessage("voice-interrupt");
  let turns = 0;
  globalThis.fetch = (async () => ({ ok: true, text: async () => "stop" }) as Response) as typeof fetch;
  try {
    fixture.speechPlaybackMs = 500;
    setVoiceChatTurnHandler(async () => { turns++; return true; });
    await joinVoice(x.message);
    assert.equal(await enableVoiceChat(x.message), true);
    const speech = speakText(x.message.guildId, "Une réponse en cours.", "fr");
    await nextTick();
    fixture.connection.receiver.speaking.emit("start", "member");
    await nextTick();
    fixture.decoder.emit("data", Buffer.alloc(288_000));
    fixture.decoder.emit("end");
    assert.equal(await speech, false);
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(turns, 0);
  } finally {
    fixture.speechPlaybackMs = 2;
    globalThis.fetch = previousFetch;
  }
});

test("Speaking over a voice reply stops its playback before transcription ends", async () => {
  const x = makeMessage("voice-fast-barge-in");
  fixture.speechPlaybackMs = 5_000;
  let turns = 0;
  setVoiceChatTurnHandler(async () => { turns++; return true; });
  await joinVoice(x.message);
  assert.equal(await enableVoiceChat(x.message), true);

  const speech = speakText(x.message.guildId, "Une réponse vocale qui devrait s'arrêter vite.", "fr");
  await nextTick();
  fixture.connection.receiver.speaking.emit("start", "member");
  await nextTick();
  fixture.decoder.emit("data", Buffer.alloc(8_000));
  assert.equal(fixture.radioSpeechInterruptCalls, 0);
  fixture.decoder.emit("data", Buffer.alloc(8_000));

  assert.equal(await speech, false);
  assert.equal(fixture.radioSpeechInterruptCalls, 1);
  assert.equal(turns, 0);
  await disableVoiceChat(x.message);
});

test("An interruption is delivered as the next conversational voice turn", async () => {
  const previousFetch = globalThis.fetch;
  const x = makeMessage("voice-interruption-turn");
  const turns: any[] = [];
  fixture.speechPlaybackMs = 5_000;
  globalThis.fetch = (async () => ({
    ok: true,
    json: async () => ({
      text: "Et ensuite ?",
      segments: [{ text: "Et ensuite ?", avg_logprob: -0.2, no_speech_prob: 0.01, compression_ratio: 1.1 }],
    }),
  }) as Response) as typeof fetch;
  try {
    setVoiceChatTurnHandler(async context => { turns.push(context); return true; });
    await joinVoice(x.message);
    assert.equal(await enableVoiceChat(x.message), true);
    const speech = speakText(x.message.guildId, "Une réponse qui peut être interrompue.", "fr");
    await nextTick();
    fixture.connection.receiver.speaking.emit("start", "member");
    await nextTick();
    fixture.decoder.emit("data", Buffer.alloc(16_000));
    assert.equal(await speech, false, "the bot stops speaking as soon as the interruption is detected");
    fixture.decoder.emit("end");
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(turns.length, 1);
    assert.equal(turns[0].transcript, "Et ensuite?");
    assert.equal(turns[0].interruptOnly, true);
  } finally {
    fixture.speechPlaybackMs = 2;
    globalThis.fetch = previousFetch;
  }
});

test("An interruption during radio-mix preparation cancels the pending voice handoff", async () => {
  const x = makeMessage("voice-radio-mix-barge-in");
  fixture.radioMixWaitsForAbort = true;
  await joinVoice(x.message);
  assert.equal(await enableVoiceChat(x.message), true);
  const radioStopsBefore = fixture.radioStopCalls;

  const speech = speakText(x.message.guildId, "Une réponse préparée sur la radio.", "fr");
  for (let attempt = 0; attempt < 10 && fixture.radioMixCalls === 0; attempt++) await nextTick();
  assert.equal(fixture.radioMixCalls, 1);
  fixture.connection.receiver.speaking.emit("start", "member");
  await nextTick();
  fixture.decoder.emit("data", Buffer.alloc(288_000));

  assert.equal(await speech, false);
  assert.equal(fixture.radioMixAbortSignals, 1);
  assert.equal(fixture.radioStopCalls, radioStopsBefore);
  await disableVoiceChat(x.message);
});

test("Subtitles follow the latest command channel and a send failure never aborts the turn", async () => {
  const previousFetch = globalThis.fetch;
  const x = makeMessage("subtitle-channel-follow");
  const turns: any[] = [];
  globalThis.fetch = (async () => ({
    ok: true,
    json: async () => ({
      text: "MaximeGPT, quelle heure est-il ?",
      segments: [{ text: "MaximeGPT, quelle heure est-il ?", avg_logprob: -0.2, no_speech_prob: 0.01, compression_ratio: 1.1 }],
    }),
  }) as Response) as typeof fetch;
  try {
    setVoiceChatTurnHandler(async context => { turns.push(context); return true; });
    await joinVoice(x.message);
    assert.equal(await enableVoiceChat(x.message), true);
    assert.equal(voiceSubtitlesEnabled(x.message.guildId), true);

    // Toggle off then on from another text channel: subtitles move there.
    const otherSent: any[] = [];
    const otherMessage: any = {
      ...x.message,
      channel: {
        client: { user: { id: "bot" } },
        guildId: x.message.guildId,
        send: async (payload: any) => { otherSent.push(payload); return payload; },
        sendTyping: async () => {},
      },
      reply: async (payload: any) => payload,
    };
    await toggleSubtitles(otherMessage);
    assert.equal(voiceSubtitlesEnabled(x.message.guildId), false);
    await toggleSubtitles(otherMessage);
    assert.equal(voiceSubtitlesEnabled(x.message.guildId), true);

    fixture.connection.receiver.speaking.emit("start", "member");
    await nextTick();
    fixture.decoder.emit("data", Buffer.alloc(288_000));
    fixture.decoder.emit("end");
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(turns.length, 1);
    assert.ok(otherSent.some(payload => String(payload?.content ?? payload).includes("quelle heure est-il")),
      "transcript subtitle lands in the latest command channel");
    assert.ok(!x.sent.some(payload => String(payload?.content ?? payload).includes("quelle heure est-il")),
      "no subtitle in the stale channel");

    // Now the subtitle channel refuses sends (missing permission): the
    // AI turn must still run instead of dying on the subtitle.
    otherMessage.channel.send = async () => { throw new Error("Missing Permissions"); };
    fixture.connection.receiver.speaking.emit("start", "member");
    await nextTick();
    fixture.decoder.emit("data", Buffer.alloc(288_000));
    fixture.decoder.emit("end");
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(turns.length, 2, "subtitle failure does not abort the voice turn");
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("Toggling subtitles on without send permission warns clearly", async () => {
  const x = makeMessage("subtitle-no-permission");
  await joinVoice(x.message);
  assert.equal(await enableVoiceChat(x.message), true);
  await toggleSubtitles(x.message); // off
  x.message.channel.permissionsFor = () => ({ has: () => false });
  const replies: any[] = [];
  x.message.reply = async (payload: any) => { replies.push(payload); return payload; };
  await toggleSubtitles(x.message); // on, but bot cannot post here
  assert.equal(voiceSubtitlesEnabled(x.message.guildId), true);
  assert.match(String(replies[0]), /Sous-titres ON/);
  assert.match(String(replies[0]), /permission/);
});

test("A failed written reply still gets spoken", async () => {
  const events: string[] = [];
  const result = await sendVoiceChatResponse(
    async () => { events.push("text"); throw new Error("Missing Permissions"); },
    async () => { events.push("voice"); },
    true,
  );
  assert.equal(result, null);
  assert.deepEqual(events, ["text", "voice"]);
});

test("!subtitles alone listens and transcribes when the bot is already in voice, without voice chat", async () => {
  const previousFetch = globalThis.fetch;
  const x = makeMessage("subtitles-only-in-voice");
  const turns: any[] = [];
  globalThis.fetch = (async () => ({
    ok: true,
    json: async () => ({
      text: "Bonjour tout le monde, ça va ?",
      segments: [{ text: "Bonjour tout le monde, ça va ?", avg_logprob: -0.2, no_speech_prob: 0.01, compression_ratio: 1.1 }],
    }),
  }) as Response) as typeof fetch;
  try {
    setVoiceChatTurnHandler(async context => { turns.push(context); return true; });
    await joinVoice(x.message);
    assert.equal(fixture.connection.receiver.speaking.listenerCount("start"), 0, "nobody listened to yet");

    await toggleSubtitles(x.message);
    assert.equal(isSubtitlesListeningForUser(x.message.guildId, x.message.author.id), true);
    assert.equal(isVoiceChatEnabledForUser(x.message.guildId, x.message.author.id), false, "no voice chat needed");
    assert.equal(voiceSubtitlesEnabled(x.message.guildId), true);
    assert.equal(fixture.connection.receiver.speaking.listenerCount("start"), 1, "receiver started by !subtitles alone");
    assert.match(String(x.replies.at(-1)), /Sous-titres ON/);
    assert.match(String(x.replies.at(-1)), /Pas besoin de `!voice chat on`/);

    fixture.connection.receiver.speaking.emit("start", "member");
    await nextTick();
    fixture.decoder.emit("data", Buffer.alloc(288_000));
    fixture.decoder.emit("end");
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(x.sent.some(payload => String(payload?.content ?? payload).includes("Bonjour tout le monde")),
      "transcript shown as subtitle");
    assert.equal(turns.length, 0, "subtitles-only never triggers an AI reply");

    // Second !subtitles stops this member's listening cleanly.
    await toggleSubtitles(x.message);
    assert.equal(isSubtitlesListeningForUser(x.message.guildId, x.message.author.id), false);
    assert.match(String(x.replies.at(-1)), /Sous-titres OFF/);
    fixture.connection.receiver.speaking.emit("start", "member");
    await nextTick();
    assert.equal(fixture.subscriptions, 1, "no new capture after switching off");
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("!subtitles alone joins the member's voice channel when the bot is not connected", async () => {
  const x = makeMessage("subtitles-only-join");
  assert.equal(fixture.connection, null);
  await toggleSubtitles(x.message);
  assert.equal(fixture.joinCalls, 1, "bot joined the member's channel");
  assert.equal(isSubtitlesListeningForUser(x.message.guildId, x.message.author.id), true);
  assert.equal(fixture.connection.receiver.speaking.listenerCount("start"), 1);
  await toggleSubtitles(x.message);
  assert.equal(isSubtitlesListeningForUser(x.message.guildId, x.message.author.id), false);
});

test("!subtitles without consent or without a voice channel explains clearly and does not listen", async () => {
  const x = makeMessage("subtitles-no-consent");
  fixture.consent = "unknown";
  fixture.requireConsentResult = false;
  await toggleSubtitles(x.message);
  assert.equal(isSubtitlesListeningForUser(x.message.guildId, x.message.author.id), false);
  assert.equal(fixture.joinCalls, 0, "no join before consent");

  fixture.consent = "accepted";
  fixture.requireConsentResult = true;
  const y = makeMessage("subtitles-not-in-voice");
  y.message.member.voice = { channelId: null, channel: null };
  await toggleSubtitles(y.message);
  assert.equal(isSubtitlesListeningForUser(y.message.guildId, y.message.author.id), false);
  assert.match(String(y.replies.at(-1)), /Rejoins d’abord un salon vocal/);
});
