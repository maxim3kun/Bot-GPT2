// Réponses parlées : speakText, synthèses Activity/live et réponses de persona.
import { getVoiceConnection } from "@discordjs/voice";
import { type Message } from "discord.js";
import { logger } from "../lib/logger";
import { DEFAULT_VOICE, isVoiceId } from "./piper-tts.js";
import { isElevenLabsConfigured } from "./elevenlabs-tts.js";
import { getBotTtsProvider, getBotVoice } from "./voice-settings.js";
import { sanitizeSpeechText } from "./voice-audio-policy.js";
import { publishActivityAvatarMode } from "./discord-activity-events.js";
import { measureVoiceLatency } from "../lib/voice-latency.js";
import { speechAudio } from "./voice-synthesis.js";
import { decodeSpeechMouthLevels, playAudioBufferInVoice } from "./voice-playback.js";
import { speakingGuilds, activeVoiceReplies, guildStates } from "./voice-state.js";
import { sendSubtitle } from "./voice-subtitles.js";

/**
 * Speak text in the guild's voice channel.
 * If subtitles are enabled, also posts the text to the text channel.
 * Returns true on success, false if bot is not in voice or is muted.
 */
export async function speakText(
  guildId: string,
  text: string,
  lang = "en",
  senderName?: string,
  includeSubtitle = true,
  voiceId?: string,
  measureVoiceChatLatency = false,
  onFirstAudible?: () => void,
): Promise<boolean> {
  const state = guildStates.get(guildId);
  const spokenText = sanitizeSpeechText(text);
  if (!state || !state.active || speakingGuilds.has(guildId) || !spokenText) return false;
  speakingGuilds.add(guildId);
  const speechSequence = ++state.speechSequence;
  const controller = new AbortController();
  activeVoiceReplies.set(guildId, controller);
  state.botSpeaking = true;
  publishActivityAvatarMode(guildId, "thinking");

  try {
    // Post subtitle first so it appears as the audio starts
    if (includeSubtitle) {
      const label = senderName ?? state.botName;
      await sendSubtitle(state, `🤖 **${label}**: *${text}*`);
    }

    const [selected, provider] = await Promise.all([
      isVoiceId(voiceId) ? Promise.resolve(voiceId) : getBotVoice(guildId).catch(() => DEFAULT_VOICE),
      voiceId === undefined
        ? getBotTtsProvider(guildId).catch(() => isElevenLabsConfigured() ? "elevenlabs" as const : "gilles" as const)
        : Promise.resolve("gilles" as const),
    ]);
    const audio = measureVoiceChatLatency
      ? await measureVoiceLatency("synthesis", () => speechAudio(spokenText, lang, selected, provider === "elevenlabs"))
      : await speechAudio(spokenText, lang, selected, provider === "elevenlabs");
    if (controller.signal.aborted || state.speechSequence !== speechSequence || !state.active) return false;
    const mouthLevels = decodeSpeechMouthLevels(guildId, audio);
    if (controller.signal.aborted || state.speechSequence !== speechSequence || !state.active) return false;
    publishActivityAvatarMode(guildId, "speaking");
    const play = () => playAudioBufferInVoice(guildId, audio, mouthLevels, controller.signal, onFirstAudible);
    const played = measureVoiceChatLatency
      ? await measureVoiceLatency("playback", play)
      : await play();
    return played && state.speechSequence === speechSequence;
  } catch (err) {
    logger.error({ err, guildId }, "TTS error");
    return false;
  } finally {
    if (activeVoiceReplies.get(guildId) === controller) activeVoiceReplies.delete(guildId);
    if (state.speechSequence === speechSequence) {
      // Brief echo guard after either a radio mix or direct voice playback.
      state.botSpeaking = false;
      state.botSpeakingUntil = Date.now() + 600;
      speakingGuilds.delete(guildId);
      publishActivityAvatarMode(
        guildId,
        state.chatUsers.size === 0 ? "idle" : state.active ? "listening" : "paused",
      );
    }
  }
}

export async function synthesizeActivitySpeech(
  guildId: string,
  text: string,
  lang = "fr",
): Promise<Buffer> {
  const spokenText = sanitizeSpeechText(text);
  if (!spokenText || spokenText.length > 1_500) throw new Error("invalid_activity_speech");
  const voice = await getBotVoice(guildId).catch(() => DEFAULT_VOICE);
  const provider = await getBotTtsProvider(guildId).catch(() => isElevenLabsConfigured() ? "elevenlabs" : "gilles");
  return speechAudio(spokenText, lang, voice, provider === "elevenlabs");
}

export async function synthesizePublicLiveSpeech(text: string, lang = "fr"): Promise<Buffer> {
  const spokenText = sanitizeSpeechText(text);
  if (!spokenText || spokenText.length > 1_800 || !/^[a-z]{2}(?:-[A-Z]{2})?$/i.test(lang)) {
    throw new Error("invalid_live_speech");
  }
  return speechAudio(spokenText, lang, DEFAULT_VOICE);
}

export async function speakPersonaReply(
  message: Message,
  text: string,
  lang: string,
  personaName: string,
  voiceId?: string,
): Promise<boolean> {
  const memberVoiceChannelId = message.member?.voice.channelId;
  if (!message.guildId || !memberVoiceChannelId) return false;
  const connection = getVoiceConnection(message.guildId);
  if (!connection || connection.joinConfig.channelId !== memberVoiceChannelId) return false;
  return speakText(message.guildId, text, lang, personaName, false, voiceId);
}
