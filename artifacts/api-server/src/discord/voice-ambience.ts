export const VOICE_AMBIENCE_SAMPLE_RATE = 48_000;
export const VOICE_AMBIENCE_SECONDS = 8;
export const VOICE_AMBIENCE_CHANNELS = 2;
export const VOICE_AMBIENCE_VOLUME = 0.75;

/**
 * A quiet, seamless warm pad for opted-in voice chat. It is generated locally:
 * no audio provider or API credits are used.
 */
export function createVoiceAmbienceLoop(): Buffer {
  const frameCount = VOICE_AMBIENCE_SAMPLE_RATE * VOICE_AMBIENCE_SECONDS;
  const bytesPerFrame = VOICE_AMBIENCE_CHANNELS * 2;
  const pcm = Buffer.alloc(frameCount * bytesPerFrame);
  const tones = [
    { frequency: 110, amplitude: 0.008 },
    { frequency: 165, amplitude: 0.0045 },
    { frequency: 220, amplitude: 0.0025 },
  ];

  for (let frame = 0; frame < frameCount; frame++) {
    const time = frame / VOICE_AMBIENCE_SAMPLE_RATE;
    const swell = 0.88 + 0.08 * Math.sin(2 * Math.PI * 0.25 * time);
    for (let channel = 0; channel < VOICE_AMBIENCE_CHANNELS; channel++) {
      const stereoPhase = channel === 0 ? 0 : 0.035;
      const sample = tones.reduce((sum, tone) =>
        sum + tone.amplitude * Math.sin(2 * Math.PI * tone.frequency * time + stereoPhase), 0) * swell;
      const offset = frame * bytesPerFrame + channel * 2;
      pcm.writeInt16LE(Math.max(-32_768, Math.min(32_767, Math.round(sample * 32_767))), offset);
    }
  }

  return pcm;
}

export async function* loopVoiceAmbience(buffer: Buffer): AsyncGenerator<Buffer> {
  while (true) yield buffer;
}
