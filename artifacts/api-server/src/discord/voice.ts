// Façade vocale : ré-exporte l’API publique des modules voice-* (voir README).
export { textToSpeech } from "./voice-synthesis.js";
export { transcribePublicLiveAudio } from "./voice-transcription.js";
export {
  type VoiceChatTurnContext,
  setVoiceChatTurnHandler,
  sendVoiceChatResponse,
  isInVoice,
  voiceSubtitlesEnabled,
  isVoiceChatEnabledForUser,
  isSubtitlesListeningForUser,
  shouldShowVoiceReplyText,
  voiceTextChannel,
  resubscribeVoicePlayer,
} from "./voice-state.js";
export { enableVoiceChat, disableVoiceChat } from "./voice-chat.js";
export { playVoiceActivationChime, interruptVoiceReply } from "./voice-playback.js";
export { joinVoice, leaveVoice, voiceStop, voiceResume, toggleSubtitles } from "./voice-connection.js";
export {
  speakText,
  synthesizeActivitySpeech,
  synthesizePublicLiveSpeech,
  speakPersonaReply,
} from "./voice-speech.js";
