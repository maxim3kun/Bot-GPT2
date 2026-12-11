import OpenAI from "openai";
import {
  speakText, setVoiceChatTurnHandler, sendVoiceChatResponse, voiceSubtitlesEnabled, shouldShowVoiceReplyText,
  isVoiceChatEnabledForUser, interruptVoiceReply, voiceTextChannel,
} from "./voice";
import {
  isSpokenStopCommand, isVoiceConversationFollowUp, isVoiceOperationalError, isVoiceQuestion, prepareVoiceInput,
  sanitizeSpeechText, spokenRadioStationCommand,
} from "./voice-audio-policy.js";
import { playRadio, RADIO_STATIONS, customStations } from "./radio";
import { getPrefix } from "./prefix-store";
import { getEffectiveLanguage } from "./effective-language.js";
import { checkCommandBlock, sendBlockedMessage } from "./command-suggest";
import { getPrivateAgendaTimezone, handlePrivateTimerCommand } from "./private-agenda.js";
import {
  handleExplicitConversationReminder, parseConversationAgendaEvent, parseConversationAgendaManagement,
  parseConversationReminder, parseConversationReminderManagement,
} from "./ai-conversation-reminders.js";
import { getConsent, requireConsent } from "./ai-consent.js";
import { isFeatureEnabled } from "../bootstrap/feature-flags.js";
import { getGuildFeatures } from "../lib/features-store.js";
import { type CommandOptions } from "./ai-command-dispatch.js";
import { createFirstAudibleLatencyRecorder, measureVoiceLatency } from "../lib/voice-latency.js";
import { handleTransportVoiceInput } from "./transport-menu.js";
import { handleVoiceDirectMessageRequest } from "./direct-message-request.js";
import { parseVoiceMessageIntent, parseVoiceTimerIntent } from "./voice-action-intent.js";
import { handleVoiceMessageAction } from "./voice-message-actions.js";
import {
  conversationKey, getAiResponseLanguage, pendingVoiceAgendaClarifications, rememberVoiceConversationTurn,
  voiceConversationLastTurn,
} from "./ai-conversation-history.js";
import { type AnswerAiQuestion } from "./ai-question-answerer.js";

// ── Voice chat turn handler ──────────────────────────────────────────────────
// Handles one spoken turn end to end: consent and feature gates, radio and
// agenda intents, voice message actions, then the AI answer spoken back.
// Extracted from bot.ts without behaviour changes; the shared runtime
// dependencies are injected by the bot entry point. The bot user is read
// through an accessor because this handler is registered before the Discord
// client is created, exactly as in bot.ts.

export interface VoiceChatTurnHandlerDeps {
  openai: OpenAI | null;
  answerAiQuestion: AnswerAiQuestion;
  getBotUser: () => { id: string; username: string } | null | undefined;
}

export function registerVoiceChatTurnHandler(deps: VoiceChatTurnHandlerDeps): void {
  const { openai, answerAiQuestion, getBotUser } = deps;

  let voiceTurnSequence = 0;
  setVoiceChatTurnHandler(async ({ guildId, userId, transcript, message: contextMessage, speechEndedAt, interruptOnly = false }) => {
    const language = getEffectiveLanguage(guildId, userId);
    const voiceInput = prepareVoiceInput(transcript);
    const voicePrompt = voiceInput.transcript;
    const recordFirstAudible = createFirstAudibleLatencyRecorder(speechEndedAt);
    const voiceResponseLanguage = getAiResponseLanguage(userId, voicePrompt || transcript, language);
    const voiceConversationKey = conversationKey(contextMessage);
    const recentFollowUp = isVoiceConversationFollowUp(voiceConversationLastTurn.get(voiceConversationKey));
    const availableVoiceStations = [
      ...Object.entries(RADIO_STATIONS).map(([key, station]) => ({ key, name: station.name })),
      ...Array.from(customStations.entries()).map(([key, station]) => ({ key, name: station.name })),
    ];
    const requestedStation = spokenRadioStationCommand(voicePrompt, availableVoiceStations);
    if (!voiceInput.shouldProcess && !interruptOnly && !recentFollowUp && !isVoiceQuestion(voicePrompt)
      && !isSpokenStopCommand(voicePrompt) && !requestedStation) return true;

    if (!await requireConsent(contextMessage, language) || await getConsent(userId) !== "accepted") return false;

    const block = checkCommandBlock(userId);
    if (block.blocked) {
      await sendBlockedMessage(contextMessage, block, await getPrefix(guildId));
      return false;
    }

    let guildFeatures;
    try {
      guildFeatures = await getGuildFeatures(guildId, { failClosed: true });
    } catch {
      await (contextMessage.channel as import("discord.js").TextChannel).send(
        "🔒 Je ne peux pas vérifier les réglages IA de ce serveur; le chat vocal est arrêté.",
      ).catch(() => null);
      return false;
    }
    const aiEnabled = isFeatureEnabled("ai") && isFeatureEnabled("voice")
      && guildFeatures.find(feature => feature.name === "ai_chat")?.enabled === true;
    if (!aiEnabled) {
      await (contextMessage.channel as import("discord.js").TextChannel).send(
        "Le chat vocal IA est désactivé sur ce serveur. Ta voix ne sera plus écoutée.",
      ).catch(() => null);
      return false;
    }
    if (isSpokenStopCommand(voicePrompt)) {
      interruptVoiceReply(guildId);
      rememberVoiceConversationTurn(voiceConversationKey);
      return true;
    }
    if (requestedStation) {
      interruptVoiceReply(guildId);
      await playRadio(contextMessage, requestedStation);
      return true;
    }
    const base = contextMessage;
    // Written replies follow the current subtitle channel (latest
    // !voice chat on / !subtitles), not the possibly stale opt-in channel.
    const textChannel = voiceTextChannel(guildId)
      ?? base.channel as import("discord.js").TextChannel;
    const voiceRepliesEnabled = isFeatureEnabled("voice")
      && guildFeatures.find(feature => feature.name === "voice_tts")?.enabled === true;
    const voiceChannel = new Proxy(base.channel, {
      get(target, property, receiver) {
        if (property === "sendTyping") return async () => {};
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const voiceMessage = new Proxy(base, {
      get(target, property, receiver) {
        if (property === "content") return voicePrompt;
        if (property === "id") return `${target.id}:voice:${Date.now()}:${++voiceTurnSequence}`;
        if (property === "reference") return null;
        if (property === "channel") return voiceChannel;
        if (property === "reply") {
          return async (payload: string | Record<string, unknown>) => {
            const outgoing = typeof payload === "string"
              ? { content: payload, allowedMentions: { parse: [] } }
              : { ...payload, allowedMentions: { parse: [] } };
            const text = typeof payload === "string"
              ? payload
              : typeof payload.content === "string" ? payload.content : "";
            const result = await sendVoiceChatResponse(
              () => textChannel.send(outgoing as Parameters<typeof textChannel.send>[0]),
              text && voiceRepliesEnabled && !isVoiceOperationalError(text)
                ? () => speakText(guildId, text, voiceResponseLanguage, getBotUser()?.username, false, undefined, true, recordFirstAudible)
                : null,
              shouldShowVoiceReplyText(
                voiceSubtitlesEnabled(guildId),
                typeof payload !== "string" && Array.isArray(payload.components) && payload.components.length > 0,
              ),
            );
            rememberVoiceConversationTurn(voiceConversationKey);
            return result;
          };
        }
        return Reflect.get(target, property, receiver);
      },
    });
    const voiceActionMessage = new Proxy(voiceMessage, {
      get(target, property, receiver) {
        if (property !== "reply") return Reflect.get(target, property, receiver);
        return async (payload: string | Record<string, unknown>) => {
          const outgoing = typeof payload === "string"
            ? { content: payload, allowedMentions: { parse: [] } }
            : { ...payload, allowedMentions: { parse: [] } };
          const text = typeof payload === "string"
            ? payload
            : typeof payload.content === "string" ? payload.content : "";
          const result = await sendVoiceChatResponse(
            () => textChannel.send(outgoing as Parameters<typeof textChannel.send>[0]),
            text && voiceRepliesEnabled && !isVoiceOperationalError(text)
              ? () => speakText(guildId, text, voiceResponseLanguage, getBotUser()?.username, false, undefined, true, recordFirstAudible)
              : null,
            true,
          );
          rememberVoiceConversationTurn(voiceConversationKey);
          return result;
        };
      },
    });

    if (voiceInput.wakeWordDetected && !voicePrompt) {
      await voiceMessage.reply(voiceResponseLanguage === "fr" ? "Oui, je t’écoute." : "Yes, I'm listening.");
      return true;
    }
    if (await handleTransportVoiceInput(voiceMessage, voicePrompt)) return true;

    const timerIntent = parseVoiceTimerIntent(voicePrompt);
    if (timerIntent) {
      if (timerIntent.kind === "create") {
        await handlePrivateTimerCommand(voiceActionMessage, [timerIntent.duration, timerIntent.title], await getPrefix(guildId));
      } else if (timerIntent.kind === "cancel") {
        await handlePrivateTimerCommand(voiceActionMessage, ["cancel", timerIntent.id], await getPrefix(guildId));
      } else {
        await voiceActionMessage.reply(voiceResponseLanguage === "fr"
          ? "Je n’ai rien changé. Dis par exemple « lance un minuteur de 20 minutes pour le four » ou donne l’ID du minuteur à annuler."
          : "I didn't change anything. Say, for example, “start a 20-minute timer for the oven,” or give the timer ID to cancel.");
      }
      return true;
    }

    const messageIntent = parseVoiceMessageIntent(voicePrompt);
    if (messageIntent) {
      if (messageIntent.kind === "member-dm") {
        const authorizedVoiceChannelId = contextMessage.member?.voice.channelId ?? null;
        const authorizeVoiceDm = async () => {
          try {
            if (await getConsent(userId) !== "accepted" || !isFeatureEnabled("ai") || !isFeatureEnabled("voice")
              || !isVoiceChatEnabledForUser(guildId, userId) || checkCommandBlock(userId).blocked) return false;
            const features = await getGuildFeatures(guildId, { failClosed: true });
            if (features.find(feature => feature.name === "ai_chat")?.enabled !== true) return false;
            const currentMember = await contextMessage.guild?.members.fetch({ user: userId, force: true });
            return Boolean(currentMember && authorizedVoiceChannelId
              && currentMember.voice.channelId === authorizedVoiceChannelId);
          } catch { return false; }
        };
        await handleVoiceDirectMessageRequest(
          voiceActionMessage,
          messageIntent,
          await getPrefix(guildId),
          getBotUser()?.id ?? "",
          voiceResponseLanguage,
          authorizeVoiceDm,
        );
      } else {
        await handleVoiceMessageAction(voiceActionMessage, messageIntent, voiceResponseLanguage);
      }
      return true;
    }

    const agendaParse = async (text: string) => {
      const timezone = await getPrivateAgendaTimezone(userId).catch(() => "Europe/Paris");
      const now = Date.now();
      const results = [
        parseConversationAgendaManagement(text, now, timezone),
        parseConversationReminderManagement(text, now, timezone),
        parseConversationAgendaEvent(text, now, timezone),
        parseConversationReminder(text, now, timezone, "explicit"),
      ];
      return {
        handled: results.some(result => result.kind !== "none"),
        needsClarification: results.some(result => result.kind === "clarify"),
      };
    };
    const voiceAgendaKey = `${guildId}:${voiceConversationKey}`;
    const pendingVoiceAgenda = pendingVoiceAgendaClarifications.get(voiceAgendaKey);
    for (const [key, pending] of pendingVoiceAgendaClarifications) {
      if (pending.expiresAt <= Date.now()) pendingVoiceAgendaClarifications.delete(key);
    }
    let agendaText = voicePrompt;
    const startsNewAgendaAction = /\b(?:rappels?|rappelle|reminders?|remind|agenda|calendrier|timer|minuteur)\b/i.test(voicePrompt)
      || /\b(?:annule|annuler|supprime|supprimer|decale|decaler|reporte|repousser|modifie|modifier|cancel|delete|reschedule)\b/i.test(voicePrompt);
    let agendaState = startsNewAgendaAction
      ? await agendaParse(agendaText)
      : { handled: false, needsClarification: false };
    if (!agendaState.handled && pendingVoiceAgenda && pendingVoiceAgenda.expiresAt > Date.now()
      && recentFollowUp && !startsNewAgendaAction && !isVoiceQuestion(voicePrompt)) {
      const combined = `${pendingVoiceAgenda.requestText} ${voicePrompt}`.trim();
      const combinedState = await agendaParse(combined);
      if (combinedState.handled) {
        agendaText = combined;
        agendaState = combinedState;
      }
    }
    if (agendaState.handled) {
      if (agendaState.needsClarification) {
        pendingVoiceAgendaClarifications.set(voiceAgendaKey, {
          requestText: agendaText,
          expiresAt: Date.now() + 5 * 60_000,
        });
      } else {
        pendingVoiceAgendaClarifications.delete(voiceAgendaKey);
      }
      await handleExplicitConversationReminder(voiceActionMessage, agendaText, voiceResponseLanguage);
      return true;
    }

    if (!openai) {
      await voiceMessage.reply("Les réponses IA ne sont pas configurées. Ta voix ne sera plus écoutée.");
      return false;
    }
    const commandOptions: CommandOptions = { voiceInput: true, voiceInterruption: interruptOnly };
    if (voiceRepliesEnabled) {
      commandOptions.voiceReply = async text => {
        const speech = sanitizeSpeechText(text);
        if (speech) {
          await speakText(
            guildId, speech, voiceResponseLanguage, getBotUser()?.username, false, undefined, true, recordFirstAudible,
          );
        }
      };
    }
    const voicePrefix = await getPrefix(guildId);
    await measureVoiceLatency("generation", () =>
      answerAiQuestion(voiceMessage, voicePrompt, language, voicePrefix, commandOptions));
    return true;
  });
}
