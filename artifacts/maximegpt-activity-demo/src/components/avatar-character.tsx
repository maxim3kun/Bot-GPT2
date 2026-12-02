import { useEffect, useState, type CSSProperties } from 'react';
import idlePortrait from '../assets/maxime-avatar-idle.webp';
import blinkPortrait from '../assets/maxime-avatar-blink.webp';
import speakingPortrait from '../assets/maxime-avatar-speaking.webp';
import './avatar-character.css';

export type AvatarMode = 'idle' | 'listening' | 'thinking' | 'speaking' | 'paused';

export interface AvatarCharacterProps {
  mode: AvatarMode;
  audioLevel?: number;
  accessibleLabel?: string;
}

const modeLabels: Record<AvatarMode, string> = {
  idle: 'prêt à discuter',
  listening: 'à ton écoute',
  thinking: 'en train de réfléchir',
  speaking: 'en train de parler',
  paused: 'en pause',
};

export function AvatarCharacter({
  mode,
  audioLevel,
  accessibleLabel,
}: AvatarCharacterProps) {
  const rawLevel = audioLevel ?? 0;
  const level = Number.isFinite(rawLevel) ? Math.min(1, Math.max(0, rawLevel)) : 0;
  const audioSource = audioLevel === undefined ? 'voice-status' : 'audio-meter';
  const mouthOpacity = Math.min(1, Math.max(0, (level - 0.015) * 2.8));
  const [blinking, setBlinking] = useState(false);
  const label = accessibleLabel
    ? `${accessibleLabel} — ${modeLabels[mode]}`
    : `MaximeGPT, ${modeLabels[mode]}`;

  useEffect(() => {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let active = true;
    let blinkTimer: number | undefined;
    let blinkEndTimer: number | undefined;

    const clearBlinkTimers = () => {
      if (blinkTimer !== undefined) window.clearTimeout(blinkTimer);
      if (blinkEndTimer !== undefined) window.clearTimeout(blinkEndTimer);
      blinkTimer = undefined;
      blinkEndTimer = undefined;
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

    const syncMotionPreference = () => {
      clearBlinkTimers();
      setBlinking(false);
      if (!reducedMotion.matches) scheduleBlink();
    };

    reducedMotion.addEventListener('change', syncMotionPreference);
    scheduleBlink();
    return () => {
      active = false;
      clearBlinkTimers();
      reducedMotion.removeEventListener('change', syncMotionPreference);
    };
  }, []);

  const style = {
    '--avatar-mouth-opacity': mouthOpacity,
    '--avatar-mouth-radius-x': `${2.8 + level * 1.6}%`,
    '--avatar-mouth-radius-y': `${1.25 + level * 1.7}%`,
    '--avatar-bob': `${level * -1.5}px`,
    '--avatar-glow-opacity': `${0.72 + level * 0.28}`,
    '--avatar-glow-scale': `${0.96 + level * 0.12}`,
    '--avatar-status-glow': `${7 + level * 7}px`,
  } as CSSProperties;

  return (
    <div
      className="avatar-character"
      data-mode={mode}
      data-audio-source={audioSource}
      data-blinking={blinking && mode !== 'thinking'}
      data-testid="avatar-character"
      role="img"
      aria-label={label}
      style={style}
    >
      <div className="avatar-character__halo" aria-hidden="true" />
      <div className="avatar-character__portrait" aria-hidden="true">
        <img
          className="avatar-character__art"
          src={idlePortrait}
          alt=""
          data-testid="img-avatar-character"
          draggable={false}
        />
        <img className="avatar-character__expression avatar-character__expression--blink" src={blinkPortrait} alt="" draggable={false} />
        <img className="avatar-character__expression avatar-character__expression--speaking" src={speakingPortrait} alt="" draggable={false} />
        <span className="avatar-character__face-light" />
      </div>
      <span className="avatar-character__orbit avatar-character__orbit--one" aria-hidden="true" />
      <span className="avatar-character__orbit avatar-character__orbit--two" aria-hidden="true" />
      <span className="avatar-character__status" data-testid="status-avatar-mode" aria-hidden="true">
        <span className="avatar-character__status-dot" />
        <span>{modeLabels[mode]}</span>
      </span>
      <span className="avatar-character__think-dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
    </div>
  );
}
