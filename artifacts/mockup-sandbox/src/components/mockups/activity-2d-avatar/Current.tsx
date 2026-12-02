import { useEffect, useState, type CSSProperties } from 'react';
import './_group.css';
import './avatar-character.css';

type AvatarMode = 'idle' | 'listening' | 'thinking' | 'speaking' | 'paused';

const idlePortrait = '/__mockup/images/live-avatar-idle.webp';
const blinkPortrait = '/__mockup/images/live-avatar-blink.webp';
const speakingPortrait = '/__mockup/images/live-avatar-speaking.webp';
const modes: Array<{ mode: AvatarMode; label: string }> = [
  { mode: 'idle', label: 'Repos' },
  { mode: 'listening', label: 'Écoute' },
  { mode: 'thinking', label: 'Réflexion' },
  { mode: 'speaking', label: 'Parole' },
];
const labels: Record<AvatarMode, string> = {
  idle: 'prêt à discuter',
  listening: 'à ton écoute',
  thinking: 'en train de réfléchir',
  speaking: 'en train de parler',
  paused: 'en pause',
};

function AvatarCharacter({ mode, audioLevel }: { mode: AvatarMode; audioLevel?: number }) {
  const rawLevel = audioLevel ?? 0;
  const level = Number.isFinite(rawLevel) ? Math.min(1, Math.max(0, rawLevel)) : 0;
  const [blinking, setBlinking] = useState(false);
  useEffect(() => {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let active = true;
    let blinkTimer: number | undefined;
    let blinkEndTimer: number | undefined;
    const clearTimers = () => {
      if (blinkTimer !== undefined) window.clearTimeout(blinkTimer);
      if (blinkEndTimer !== undefined) window.clearTimeout(blinkEndTimer);
    };
    const scheduleBlink = () => {
      if (!active || reducedMotion.matches) return;
      blinkTimer = window.setTimeout(() => {
        if (document.visibilityState === 'visible') {
          setBlinking(true);
          blinkEndTimer = window.setTimeout(() => setBlinking(false), 135);
        }
        scheduleBlink();
      }, 2_800 + Math.random() * 2_600);
    };
    scheduleBlink();
    return () => {
      active = false;
      clearTimers();
    };
  }, []);
  const style = {
    '--avatar-mouth-opacity': Math.min(1, Math.max(0, (level - 0.015) * 2.8)),
    '--avatar-mouth-radius-x': `${2.8 + level * 1.6}%`,
    '--avatar-mouth-radius-y': `${1.25 + level * 1.7}%`,
    '--avatar-bob': `${level * -1.5}px`,
    '--avatar-glow-opacity': `${0.72 + level * 0.28}`,
    '--avatar-glow-scale': `${0.96 + level * 0.12}`,
    '--avatar-status-glow': `${7 + level * 7}px`,
  } as CSSProperties;

  return (
    <div className="avatar-character" data-mode={mode} data-audio-source={audioLevel === undefined ? 'voice-status' : 'audio-meter'} data-blinking={blinking && mode !== 'thinking'} role="img" aria-label={`MaximeGPT, ${labels[mode]}`} style={style}>
      <div className="avatar-character__halo" aria-hidden="true" />
      <div className="avatar-character__portrait" aria-hidden="true">
        <img className="avatar-character__art" src={idlePortrait} alt="" draggable={false} />
        <img className="avatar-character__expression avatar-character__expression--blink" src={blinkPortrait} alt="" draggable={false} />
        <img className="avatar-character__expression avatar-character__expression--speaking" src={speakingPortrait} alt="" draggable={false} />
        <span className="avatar-character__face-light" />
      </div>
      <span className="avatar-character__orbit avatar-character__orbit--one" aria-hidden="true" />
      <span className="avatar-character__orbit avatar-character__orbit--two" aria-hidden="true" />
      <span className="avatar-character__status" aria-hidden="true"><span className="avatar-character__status-dot" />{labels[mode]}</span>
      <span className="avatar-character__think-dots" aria-hidden="true"><i /><i /><i /></span>
    </div>
  );
}

export function Current() {
  const [mode, setMode] = useState<AvatarMode>('speaking');
  const [audioLevel, setAudioLevel] = useState(0.32);

  return (
    <main className="activity-avatar-preview">
      <section className="activity-avatar-preview__panel" aria-label="Aperçu de Maxime dans l’Activity">
        <AvatarCharacter mode={mode} audioLevel={mode === 'speaking' ? audioLevel : undefined} />
        <div className="activity-avatar-preview__heading">
          <strong>MaximeGPT</strong>
          <span>Avatar 2D dans l’Activity Discord</span>
        </div>
        <div className="activity-avatar-preview__controls">
          <div className="activity-avatar-preview__modes" role="group" aria-label="État de Maxime">
            {modes.map(({ mode: option, label }) => (
              <button key={option} type="button" aria-pressed={mode === option} onClick={() => setMode(option)}>{label}</button>
            ))}
          </div>
          <label className="activity-avatar-preview__volume">
            Intensité vocale simulée
            <input aria-label="Intensité vocale simulée" type="range" min="0" max="1" step="0.01" value={audioLevel} onChange={(event) => setAudioLevel(Number(event.target.value))} />
          </label>
        </div>
      </section>
    </main>
  );
}
