export const fixture = {
  consent: "accepted" as "accepted" | "declined" | "unknown",
  requireConsentResult: true,
  globalAi: true,
  globalVoice: true,
  guildAi: true,
  featureReadFails: false,
  blocked: false,
  connection: null as any,
  radioStates: new Map<string, any>(),
  voiceCleanupHook: null as ((guildId: string) => void) | null,
  decoder: null as any,
  subscriptions: 0,
  playerPlayCount: 0,
  playerStopCount: 0,
  joinCalls: 0,
  radioStopCalls: 0,
  radioSpeechInterruptCalls: 0,
  radioMixCalls: 0,
  radioMixAbortSignals: 0,
  radioMixWaitsForAbort: false,
  destroyedStreams: 0,
  radioMixResult: null as boolean | null,
  radioPauseCalls: 0,
  speechPlaybackMs: 2,
  voiceMetrics: [] as Array<Record<string, unknown>>,
  elevenLabsCalls: [] as string[],
  elevenLabsFails: true,
  reset() {
    this.consent = "accepted";
    this.requireConsentResult = true;
    this.globalAi = true;
    this.globalVoice = true;
    this.guildAi = true;
    this.featureReadFails = false;
    this.blocked = false;
    this.connection = null;
    this.radioStates.clear();
    this.voiceCleanupHook = null;
    this.decoder = null;
    this.subscriptions = 0;
    this.playerPlayCount = 0;
    this.playerStopCount = 0;
    this.joinCalls = 0;
    this.radioStopCalls = 0;
    this.radioSpeechInterruptCalls = 0;
    this.radioMixCalls = 0;
    this.radioMixAbortSignals = 0;
    this.radioMixWaitsForAbort = false;
    this.destroyedStreams = 0;
    this.radioMixResult = null;
    this.radioPauseCalls = 0;
    this.speechPlaybackMs = 2;
    this.voiceMetrics = [];
    this.elevenLabsCalls = [];
    this.elevenLabsFails = true;
  },
};
