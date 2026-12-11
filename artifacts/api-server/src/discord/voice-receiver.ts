// Récepteur vocal : capture autorisée par membre, transcription et dispatch des tours de chat.
import { EndBehaviorType, type VoiceConnection } from "@discordjs/voice";
import prism from "prism-media";
import { logger } from "../lib/logger";
import { isSpokenStopCommand, VOICE_END_OF_SPEECH_MS } from "./voice-audio-policy.js";
import { getEffectiveLanguage } from "./effective-language.js";
import { publishActivityAvatarMode } from "./discord-activity-events.js";
import { measureVoiceLatency, recordVoiceLatency } from "../lib/voice-latency.js";
import { pcmToWav, transcribeGroq, isHallucination } from "./voice-transcription.js";
import { guildStates, activationChimeTimers, INTERRUPTION_PCM_THRESHOLD_BYTES, voiceChatTurnHandler } from "./voice-state.js";
import { userStillInVoiceChat, voiceChatAccessAllowed, disableVoiceChatForUser, disableListeningForUser } from "./voice-chat-access.js";
import { interruptVoiceReply } from "./voice-playback.js";
import { sendSubtitle, sendNotUnderstoodSubtitle } from "./voice-subtitles.js";

// ── Subtitle receiver setup ───────────────────────────────────────────────────

export function setupReceiverForGuild(
  guildId: string,
  connection: VoiceConnection,
  groqKey: string,
): void {
  // Register once per connection. Audio is captured only for people who
  // explicitly opted in, via !voice chat on or !subtitles.
  const state0 = guildStates.get(guildId);
  if (!state0 || state0.receiverSetUp) return;
  state0.receiverSetUp = true;

  const receiver = connection.receiver;

  receiver.speaking.on("start", (userId) => {
    void (async () => {
    const state = guildStates.get(guildId);
    if (!state || userId === state.textChannel.client.user?.id
      || !userStillInVoiceChat(state, guildId, userId)
      || state.listeningUsers.has(userId)) return;
    const chatMessage = state.chatMessages.get(userId) ?? state.subtitleMessages.get(userId);
    if (!chatMessage || !await voiceChatAccessAllowed(chatMessage)) {
      await disableListeningForUser(guildId, userId);
      return;
    }
    state.listeningUsers.add(userId);
    const pendingChime = activationChimeTimers.get(guildId);
    if (pendingChime) {
      clearTimeout(pendingChime);
      activationChimeTimers.delete(guildId);
    }

    const captureStartedAt = performance.now();
    const opusStream = receiver.subscribe(userId, {
      end: { behavior: EndBehaviorType.AfterSilence, duration: VOICE_END_OF_SPEECH_MS },
    });
    const capture = {
      stream: opusStream,
      abortController: null as AbortController | null,
      // Only voice-chat members can barge in; subtitles-only speech is
      // simply transcribed, even while the bot is talking.
      interruptOnly: state.chatUsers.has(userId)
        && (state.botSpeaking || Date.now() < state.botSpeakingUntil),
      interruptedPlayback: false,
      interruptionPcmBytes: 0,
    };
    state.activeCaptures.set(userId, capture);

    const decoder = new prism.opus.Decoder({ frameSize: 960, channels: 2, rate: 48000 });
    const pcmChunks: Buffer[] = [];

    opusStream.pipe(decoder);
    decoder.on("data", (chunk: Buffer) => {
      const current = guildStates.get(guildId);
      if (current?.botSpeaking && current.chatUsers.has(userId)) capture.interruptOnly = true;
      if (capture.interruptOnly && !capture.interruptedPlayback && current?.botSpeaking) {
        capture.interruptionPcmBytes += chunk.length;
      }
      if (capture.interruptionPcmBytes >= INTERRUPTION_PCM_THRESHOLD_BYTES
        && !capture.interruptedPlayback && current?.botSpeaking) {
        capture.interruptedPlayback = interruptVoiceReply(guildId);
      }
      pcmChunks.push(chunk);
    });

    decoder.on("end", async () => {
      const speechEndedAt = performance.now();
      const pcm = pcmChunks.length > 0 ? Buffer.concat(pcmChunks) : Buffer.alloc(0);
      const tooShort = pcm.length > 0
        && pcm.length < (capture.interruptOnly ? 16_000 : 115_200);
      recordVoiceLatency(
        "capture",
        performance.now() - captureStartedAt,
        pcm.length === 0 ? "empty" : tooShort ? "short" : "ok",
      );
      try {
        const s = guildStates.get(guildId);
        if (!s || s.activeCaptures.get(userId) !== capture
          || !userStillInVoiceChat(s, guildId, userId) || pcm.length === 0) return;
        if (tooShort) {
          await sendNotUnderstoodSubtitle(s);
          return;
        }
        if (s.chatUsers.has(userId) && !capture.interruptOnly
          && (s.botSpeaking || Date.now() < s.botSpeakingUntil)) return;
        const optedInMessage = s.chatMessages.get(userId) ?? s.subtitleMessages.get(userId);
        if (!optedInMessage || !userStillInVoiceChat(s, guildId, userId)
          || !await voiceChatAccessAllowed(optedInMessage)) {
          await disableListeningForUser(guildId, userId);
          return;
        }

        const wav = pcmToWav(pcm);
        const controller = new AbortController();
        capture.abortController = controller;
        const transcript = await measureVoiceLatency("transcription", () => transcribeGroq(
          wav,
          groqKey,
          getEffectiveLanguage(guildId, userId),
          controller.signal,
        ));
        if (!transcript) {
          await sendNotUnderstoodSubtitle(s);
          return;
        }
        const accessMessage = s.chatMessages.get(userId) ?? s.subtitleMessages.get(userId);
        if (!accessMessage || !userStillInVoiceChat(s, guildId, userId)
          || !await voiceChatAccessAllowed(accessMessage)) {
          await disableListeningForUser(guildId, userId);
          return;
        }

        // Drop known Whisper hallucinations
        if (isHallucination(transcript)) {
          logger.debug({ guildId }, "Voice: dropping known Whisper hallucination");
          return;
        }

        if (capture.interruptOnly) {
          if (isSpokenStopCommand(transcript)) {
            interruptVoiceReply(guildId);
            return;
          }
          const turnMessage = s.chatMessages.get(userId);
          if (turnMessage && voiceChatTurnHandler) {
            await voiceChatTurnHandler({
              guildId, userId, transcript, message: turnMessage, speechEndedAt, interruptOnly: true,
            });
          }
          return;
        }

        // Never let a subtitle failure (permission, long transcript)
        // abort the AI turn that follows.
        await sendSubtitle(s, `👤 <@${userId}>: *${transcript}*`);
        // Subtitles-only (!subtitles without !voice chat on): the
        // transcript above is the whole feature — no AI reply.
        if (!s.chatUsers.has(userId)) return;
        const turnMessage = s.chatMessages.get(userId);
        if (turnMessage && voiceChatTurnHandler) {
          publishActivityAvatarMode(guildId, "thinking");
          try {
            const keepListening = await voiceChatTurnHandler({
              guildId, userId, transcript, message: turnMessage, speechEndedAt,
            });
            if (!keepListening) await disableVoiceChatForUser(guildId, userId);
          } finally {
            const current = guildStates.get(guildId);
            publishActivityAvatarMode(
              guildId,
              !current?.chatUsers.size ? "idle" : current.active ? "listening" : "paused",
            );
          }
        }
      } catch (err) {
        if (!(err instanceof Error && err.name === "AbortError")) {
          logger.warn({ err }, "Voice chat transcription failed");
          const current = guildStates.get(guildId);
          if (current?.chatUsers.has(userId) || current?.subtitleUsers.has(userId)) {
            await current.textChannel.send("⚠️ Je n’ai pas pu traiter ta voix. La transcription a échoué; tu peux réessayer ou utiliser le chat écrit.").catch(() => null);
          }
        }
      } finally {
        const current = guildStates.get(guildId);
        current?.listeningUsers.delete(userId);
        if (current?.activeCaptures.get(userId) === capture) current.activeCaptures.delete(userId);
      }
    });

    decoder.on("error", () => {
      recordVoiceLatency("capture", performance.now() - captureStartedAt, "error");
      const s = guildStates.get(guildId);
      if (s) {
        s.listeningUsers.delete(userId);
        if (s.activeCaptures.get(userId) === capture) s.activeCaptures.delete(userId);
      }
    });
    })().catch(err => logger.warn({ err, guildId }, "Unable to start authorized voice capture"));
  });
}
