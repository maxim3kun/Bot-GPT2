import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Apple,
  CakeSlice,
  CircleHelp,
  Gamepad2,
  Hand,
  Heart,
  LoaderCircle,
  Mic,
  MicOff,
  Milk,
  Moon,
  MoreHorizontal,
  Pause,
  LocateFixed,
  RotateCcw,
  ShieldCheck,
  Soup,
  Sparkles,
  Sun,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import { AvatarCharacter, type AvatarMode } from './avatar-character';
import './live-avatar-call.css';

// The 3D bedroom avatar (three.js + VRM) is heavy: load it lazily so the
// companion UI paints instantly with the 2D portrait, then swap in the VRM.
const LiveVrmAvatar = lazy(() =>
  import('./live-vrm-avatar').then((module) => ({ default: module.LiveVrmAvatar })),
);

export type LiveVoiceStatus = 'ready' | 'listening' | 'thinking' | 'speaking' | 'error';

export interface LiveAvatarCallProps {
  status: LiveVoiceStatus;
  statusNote: string;
  transcript: string;
  answer: string;
  error: string;
  recording: boolean;
  listeningMode: boolean;
  starting: boolean;
  audioLevel: number;
  settingsOpen: boolean;
  inputs: MediaDeviceInfo[];
  selectedDevice: string;
  permission: string;
  onToggleListening: () => void;
  onReset: () => void;
  onStopSpeech: () => void;
  onToggleSettings: () => void;
  onCloseSettings: () => void;
  onSelectDevice: (deviceId: string) => void;
  onDismissError: () => void;
}

/* ------------------------------------------------------------------ */
/* Companion (Mii / Tamagotchi style) state, saved locally.            */
/* Gauges are 0-100 "fullness / mood / energy" and drift down slowly;  */
/* feeding, petting, playing and complimenting bring them back up.     */
/* ------------------------------------------------------------------ */

interface CompanionState {
  fullness: number;
  mood: number;
  energy: number;
  sleeping: boolean;
  updatedAt: number;
}

const STORAGE_KEY = 'maximegpt-companion-v1';
const clampGauge = (value: number) => Math.max(0, Math.min(100, Math.round(value)));

function loadCompanion(): CompanionState {
  const fallback: CompanionState = { fullness: 70, mood: 75, energy: 80, sleeping: false, updatedAt: Date.now() };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<CompanionState>;
    const state: CompanionState = {
      fullness: clampGauge(Number(parsed.fullness ?? fallback.fullness)),
      mood: clampGauge(Number(parsed.mood ?? fallback.mood)),
      energy: clampGauge(Number(parsed.energy ?? fallback.energy)),
      sleeping: Boolean(parsed.sleeping),
      updatedAt: Number(parsed.updatedAt ?? Date.now()),
    };
    // Gentle decay for the time away (per hour), sleep restores energy.
    const hours = Math.max(0, (Date.now() - state.updatedAt) / 3_600_000);
    state.fullness = clampGauge(state.fullness - hours * 4);
    state.mood = clampGauge(state.mood - hours * 2);
    state.energy = clampGauge(state.energy + (state.sleeping ? hours * 18 : -hours * 3));
    state.updatedAt = Date.now();
    return state;
  } catch {
    return fallback;
  }
}

type ReactionKind = 'feed' | 'pet' | 'play' | 'compliment' | 'sleep' | 'wake';

const FOODS = [
  { id: 'apple', icon: Apple, fr: 'Pomme', en: 'Apple', fullness: 14, mood: 4, emoji: '🍎' },
  { id: 'soup', icon: Soup, fr: 'Soupe', en: 'Soup', fullness: 24, mood: 6, emoji: '🍜' },
  { id: 'cake', icon: CakeSlice, fr: 'Gâteau', en: 'Cake', fullness: 12, mood: 12, emoji: '🍰' },
  { id: 'milk', icon: Milk, fr: 'Lait', en: 'Milk', fullness: 9, mood: 5, emoji: '🥛' },
] as const;

export function LiveAvatarCall({
  status,
  statusNote,
  transcript,
  answer,
  error,
  recording,
  listeningMode,
  starting,
  audioLevel,
  settingsOpen,
  inputs,
  selectedDevice,
  permission,
  onToggleListening,
  onReset,
  onStopSpeech,
  onToggleSettings,
  onCloseSettings,
  onSelectDevice,
  onDismissError,
}: LiveAvatarCallProps) {
  const [vrmLoaded, setVrmLoaded] = useState(false);
  const [companion, setCompanion] = useState<CompanionState>(loadCompanion);
  const [foodOpen, setFoodOpen] = useState(false);
  const [bubble, setBubble] = useState('');
  const [reaction, setReaction] = useState<{ kind: ReactionKind; at: number } | null>(null);
  const [floaters, setFloaters] = useState<{ id: number; emoji: string; left: number }[]>([]);
  const [moveRequest, setMoveRequest] = useState<{ xRatio: number; yRatio: number; at: number } | null>(null);
  const floaterId = useRef(0);
  const cameraOrbitRef = useRef({ azimuth: 0, elevation: 0, zoom: 1 });
  const [cameraMoved, setCameraMoved] = useState(false);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const gestureRef = useRef<{ startX: number; startY: number; at: number; dragged: boolean; pinch: number } | null>(null);
  const bubbleTimer = useRef<number | undefined>(undefined);

  const fr = useMemo(
    () => (typeof navigator !== 'undefined' ? navigator.language.toLowerCase().startsWith('fr') : true),
    [],
  );
  const t = useCallback((frText: string, enText: string) => (fr ? frText : enText), [fr]);

  const mode: AvatarMode = status === 'ready' || status === 'error' ? 'idle' : status;
  const safeLevel = Number.isFinite(audioLevel) ? Math.max(0, Math.min(1, audioLevel)) : 0;

  // Persist + slow drift while the page is open.
  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(companion));
    } catch {
      /* private mode: companion just won't persist */
    }
  }, [companion]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setCompanion((prev) => ({
        ...prev,
        fullness: clampGauge(prev.fullness - 0.4),
        mood: clampGauge(prev.mood - 0.2),
        energy: clampGauge(prev.energy + (prev.sleeping ? 2.5 : -0.3)),
        updatedAt: Date.now(),
      }));
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!settingsOpen) return;
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCloseSettings();
    };
    window.addEventListener('keydown', dismissOnEscape);
    return () => window.removeEventListener('keydown', dismissOnEscape);
  }, [settingsOpen, onCloseSettings]);

  const say = useCallback((frText: string, enText: string) => {
    setBubble(fr ? frText : enText);
    window.clearTimeout(bubbleTimer.current);
    bubbleTimer.current = window.setTimeout(() => setBubble(''), 4200);
  }, [fr]);

  const spawnFloaters = useCallback((emojis: string[]) => {
    const batch = emojis.map((emoji) => ({
      id: ++floaterId.current,
      emoji,
      left: 38 + Math.random() * 24,
    }));
    setFloaters((prev) => [...prev.slice(-8), ...batch]);
    window.setTimeout(() => {
      setFloaters((prev) => prev.filter((f) => !batch.some((b) => b.id === f.id)));
    }, 2400);
  }, []);

  const react = useCallback((kind: ReactionKind, emojis: string[]) => {
    setReaction({ kind, at: Date.now() });
    spawnFloaters(emojis);
    window.setTimeout(() => setReaction((prev) => (prev?.kind === kind ? null : prev)), 1600);
  }, [spawnFloaters]);

  const wakeIfSleeping = useCallback(() => {
    setCompanion((prev) => (prev.sleeping ? { ...prev, sleeping: false, updatedAt: Date.now() } : prev));
  }, []);

  const feed = (food: (typeof FOODS)[number]) => {
    wakeIfSleeping();
    setFoodOpen(false);
    setCompanion((prev) => ({
      ...prev,
      sleeping: false,
      fullness: clampGauge(prev.fullness + food.fullness),
      mood: clampGauge(prev.mood + food.mood),
      updatedAt: Date.now(),
    }));
    react('feed', [food.emoji, '💛', '✨']);
    say(
      companion.fullness > 85 ? 'Mmm… je suis déjà bien rempli, mais merci !' : `Miam, ${food.fr.toLowerCase()} ! Merci !`,
      companion.fullness > 85 ? "Mmm… I'm already quite full, but thank you!" : `Yum, ${food.en.toLowerCase()}! Thank you!`,
    );
  };

  const pet = () => {
    if (companion.sleeping) {
      say('Zzz… doucement, je dors…', 'Zzz… gently, I am sleeping…');
      spawnFloaters(['💤']);
      return;
    }
    setCompanion((prev) => ({ ...prev, mood: clampGauge(prev.mood + 6), updatedAt: Date.now() }));
    react('pet', ['💛', '💛', '✨']);
    say('Héhé, ça chatouille ! Encore ?', 'Hehe, that tickles! Again?');
  };

  const play = () => {
    wakeIfSleeping();
    setCompanion((prev) => ({
      ...prev,
      sleeping: false,
      mood: clampGauge(prev.mood + 10),
      energy: clampGauge(prev.energy - 5),
      fullness: clampGauge(prev.fullness - 3),
      updatedAt: Date.now(),
    }));
    react('play', ['⚽', '⭐', '💛']);
    say('Oui ! On joue ! Attrape !', "Yes! Let's play! Catch!");
  };

  const compliment = () => {
    wakeIfSleeping();
    setCompanion((prev) => ({ ...prev, sleeping: false, mood: clampGauge(prev.mood + 8), updatedAt: Date.now() }));
    react('compliment', ['💖', '✨', '💖']);
    say('Oh… merci, ça me fait trop plaisir !', 'Oh… thank you, that makes me so happy!');
  };

  const toggleSleep = () => {
    if (companion.sleeping) {
      setCompanion((prev) => ({ ...prev, sleeping: false, updatedAt: Date.now() }));
      react('wake', ['☀️', '✨']);
      say('Bonjour ! J’ai bien dormi.', 'Hello! I slept well.');
    } else {
      setCompanion((prev) => ({ ...prev, sleeping: true, updatedAt: Date.now() }));
      react('sleep', ['💤', '🌙']);
      say('Bonne nuit… à tout à l’heure.', 'Good night… see you soon.');
    }
  };

  const idleBubble = companion.sleeping
    ? t('Zzz…', 'Zzz…')
    : companion.fullness < 30
      ? t('J’ai un petit creux… tu me donnes à manger ?', "I'm a bit hungry… could you feed me?")
      : companion.energy < 30
        ? t('Je suis un peu fatigué… une sieste ?', "I'm a little tired… nap time?")
        : companion.mood < 35
          ? t('Tu me fais un câlin ?', 'Could I have a cuddle?')
          : t('Salut ! Nourris-moi, caresse-moi, ou parle-moi au micro.', 'Hi! Feed me, pet me, or talk to me with the mic.');

  const bubbleText = starting
    ? statusNote
    : recording
      ? t('Je t’écoute…', "I'm listening…")
      : mode === 'thinking'
        ? t('Hmm, je réfléchis…', 'Hmm, let me think…')
        : mode === 'speaking' && answer
          ? answer
          : bubble || idleBubble;

  const gauges = [
    { key: 'fullness', label: t('Faim', 'Food'), value: companion.fullness, icon: '🍽️' },
    { key: 'mood', label: t('Humeur', 'Mood'), value: companion.mood, icon: '💛' },
    { key: 'energy', label: t('Énergie', 'Energy'), value: companion.energy, icon: '⚡' },
  ] as const;

  return (
    <main className="live-call-page live-companion-page" data-status={status} data-testid="live-voice-page">
      <section
        className={`live-companion-stage${companion.sleeping ? ' live-companion-stage--sleeping' : ''}`}
        aria-label={t('Ton compagnon Maxime', 'Your companion Maxime')}
        data-testid="live-avatar-stage"
      >
        <div
          className={`live-avatar-scene live-avatar-scene--${mode}${reaction ? ` live-companion-reaction--${reaction.kind}` : ''}`}
          data-mode={mode}
          onPointerDown={(event) => {
            pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
            if (pointersRef.current.size === 1) {
              gestureRef.current = { startX: event.clientX, startY: event.clientY, at: Date.now(), dragged: false, pinch: 0 };
            } else if (pointersRef.current.size === 2) {
              const [a, b] = [...pointersRef.current.values()];
              if (gestureRef.current && a && b) {
                gestureRef.current.dragged = true;
                gestureRef.current.pinch = Math.hypot(a.x - b.x, a.y - b.y);
              }
            }
          }}
          onPointerMove={(event) => {
            const prev = pointersRef.current.get(event.pointerId);
            if (!prev || !gestureRef.current) return;
            const dx = event.clientX - prev.x;
            const dy = event.clientY - prev.y;
            pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
            if (pointersRef.current.size === 2) {
              const [a, b] = [...pointersRef.current.values()];
              if (a && b) {
                const dist = Math.hypot(a.x - b.x, a.y - b.y);
                if (gestureRef.current.pinch > 0) {
                  const orbit = cameraOrbitRef.current;
                  orbit.zoom = Math.max(0.65, Math.min(1.45, orbit.zoom * (gestureRef.current.pinch / Math.max(1, dist))));
                  setCameraMoved(true);
                }
                gestureRef.current.pinch = dist;
              }
              return;
            }
            if (Math.hypot(event.clientX - gestureRef.current.startX, event.clientY - gestureRef.current.startY) > 9) {
              gestureRef.current.dragged = true;
            }
            if (gestureRef.current.dragged) {
              const orbit = cameraOrbitRef.current;
              orbit.azimuth = Math.max(-0.8, Math.min(0.8, orbit.azimuth - dx * 0.005));
              orbit.elevation = Math.max(-0.12, Math.min(0.42, orbit.elevation + dy * 0.003));
              setCameraMoved(true);
            }
          }}
          onPointerUp={(event) => {
            const gesture = gestureRef.current;
            pointersRef.current.delete(event.pointerId);
            if (pointersRef.current.size > 0) return;
            gestureRef.current = null;
            // Short tap (not a camera drag): floor = stroll there, him = pet.
            if (!gesture || gesture.dragged || Date.now() - gesture.at > 500) return;
            const rect = event.currentTarget.getBoundingClientRect();
            const xRatio = ((event.clientX - rect.left) / rect.width) * 2 - 1;
            const yRatio = (event.clientY - rect.top) / rect.height;
            if (yRatio > 0.6 && !companion.sleeping) {
              setMoveRequest({ xRatio, yRatio, at: Date.now() });
              say('J’arrive !', "I'm coming!");
            } else {
              pet();
            }
          }}
          onPointerCancel={(event) => {
            pointersRef.current.delete(event.pointerId);
            if (pointersRef.current.size === 0) gestureRef.current = null;
          }}
          role="button"
          tabIndex={0}
          aria-label={t('Caresser Maxime', 'Pet Maxime')}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              pet();
            }
          }}
          data-testid="button-pet-companion"
        >
          <div className="live-avatar-aura" aria-hidden="true" />
          <div className="live-avatar-video" data-mode={mode}>
            <div className={`live-vrm-fallback${vrmLoaded ? ' live-vrm-fallback--hidden' : ''}`} aria-hidden="true">
              <AvatarCharacter mode={mode} audioLevel={safeLevel} accessibleLabel="Maxime" />
            </div>
            <Suspense fallback={null}>
              <LiveVrmAvatar
                mode={mode === 'idle' ? 'ready' : mode}
                audioLevel={safeLevel}
                blinking={companion.sleeping}
                happy={reaction !== null && reaction.kind !== 'sleep'}
                wanderingPaused={companion.sleeping || reaction !== null}
                moveRequest={moveRequest}
                cameraOrbitRef={cameraOrbitRef}
                onLoadedChange={setVrmLoaded}
              />
            </Suspense>
          </div>
          {companion.sleeping && <span className="live-companion-zzz" aria-hidden="true">Z z z</span>}
          {cameraMoved && (
            <button
              type="button"
              className="live-companion-recenter"
              aria-label={t('Recentrer la caméra', 'Recenter camera')}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                cameraOrbitRef.current = { azimuth: 0, elevation: 0, zoom: 1 };
                setCameraMoved(false);
              }}
              data-testid="button-recenter-camera"
            >
              <LocateFixed size={17} />
            </button>
          )}
          {floaters.map((floater) => (
            <span
              key={floater.id}
              className="live-companion-floater"
              style={{ left: `${floater.left}%` }}
              aria-hidden="true"
            >
              {floater.emoji}
            </span>
          ))}
        </div>

        <header className="live-companion-top">
          <a className="live-companion-home" href="/" aria-label={t('MaximeGPT, accueil', 'MaximeGPT, home')} data-testid="link-live-home">
            ← MaximeGPT
          </a>
          <div className="live-companion-gauges" aria-label={t('État de ton compagnon', "Your companion's state")}>
            {gauges.map((gauge) => (
              <span key={gauge.key} className="live-companion-gauge" title={`${gauge.label} ${gauge.value}%`}>
                <span aria-hidden="true">{gauge.icon}</span>
                <span className="live-companion-gauge-track">
                  <i style={{ width: `${gauge.value}%` }} data-low={gauge.value < 30 || undefined} />
                </span>
              </span>
            ))}
          </div>
          <div className="live-companion-top-actions">
            <span className="live-call-mode-pill" role="status" aria-live="polite" data-testid="status-live-state">
              {mode === 'thinking' && <LoaderCircle size={13} className="animate-spin" />}
              {starting
                ? t('Micro…', 'Mic…')
                : status === 'listening'
                  ? t('À ton écoute', 'Listening')
                  : status === 'thinking'
                    ? t('Il réfléchit', 'Thinking')
                    : status === 'speaking'
                      ? t('Il te répond', 'Replying')
                      : status === 'error'
                        ? t('Micro indisponible', 'Mic unavailable')
                        : companion.sleeping
                          ? t('Il dort', 'Sleeping')
                          : t('Disponible', 'Available')}
            </span>
            <button
              type="button"
              className="live-call-icon-button"
              aria-label={t('Réglages du microphone', 'Microphone settings')}
              aria-expanded={settingsOpen}
              aria-controls="live-microphone-settings"
              onClick={onToggleSettings}
              data-testid="button-microphone-settings"
            ><MoreHorizontal size={20} /></button>
            <button type="button" className="live-call-icon-button" aria-label={t('Effacer la conversation', 'Clear conversation')} onClick={onReset} data-testid="button-reset-conversation">
              <RotateCcw size={16} />
            </button>
          </div>
        </header>

        {settingsOpen && (
          <section className="live-call-settings live-companion-settings" id="live-microphone-settings" aria-label={t('Réglages du microphone', 'Microphone settings')} data-testid="panel-microphone-settings">
            <div className="live-call-settings-heading">
              <div><span>{t('ENTRÉE AUDIO', 'AUDIO INPUT')}</span><h2>{t('Réglages du micro', 'Microphone settings')}</h2></div>
              <button type="button" className="live-call-close" aria-label={t('Fermer les réglages', 'Close settings')} onClick={onCloseSettings} data-testid="button-close-settings"><X size={17} /></button>
            </div>
            <label htmlFor="live-input-device">{t('Microphone', 'Microphone')}</label>
            <select id="live-input-device" value={selectedDevice} onChange={(event) => onSelectDevice(event.target.value)} data-testid="select-microphone">
              {inputs.length === 0 && <option value="">{t('Microphone par défaut', 'Default microphone')}</option>}
              {inputs.map((device, index) => (
                <option key={device.deviceId || index} value={device.deviceId}>
                  {device.label || `Microphone ${index + 1}`}
                </option>
              ))}
            </select>
            <p className="live-call-permission"><i className={`permission-dot${permission === 'Autorisé' ? ' permission-dot--ok' : permission === 'Bloqué' ? ' permission-dot--blocked' : ''}`} /> {t('Autorisation', 'Permission')} : <strong>{permission}</strong></p>
            <p className="live-call-settings-note">{t('Le micro s’active après ton clic et reste ouvert jusqu’à ce que tu arrêtes l’écoute.', 'The mic turns on after your click and stays open until you stop listening.')}</p>
            <details className="live-call-privacy" data-testid="text-live-privacy">
              <summary><ShieldCheck size={14} /> {t('Confidentialité', 'Privacy')}</summary>
              <p>{t('Le micro reste ouvert uniquement après ton clic. Les phrases sont envoyées temporairement pour transcription et réponse, sans historique durable. La page n’utilise pas ta caméra.', 'The mic stays open only after your click. Phrases are sent temporarily for transcription and reply, with no lasting history. This page does not use your camera.')}</p>
            </details>
          </section>
        )}

        {error && (
          <div className="live-call-error live-companion-error" role="alert" data-testid="text-live-error">
            <CircleHelp size={17} /><span>{error}</span>
            <button type="button" onClick={onDismissError} aria-label={t('Fermer le message d’erreur', 'Dismiss error')} data-testid="button-dismiss-error"><X size={16} /></button>
          </div>
        )}

        <div className="live-companion-bottom">
          {foodOpen && (
            <div className="live-companion-foods" role="menu" aria-label={t('Choisir un aliment', 'Choose a food')}>
              {FOODS.map((food) => (
                <button
                  key={food.id}
                  type="button"
                  className="live-companion-food"
                  onClick={() => feed(food)}
                  data-testid={`button-feed-${food.id}`}
                >
                  <food.icon size={22} />
                  <span>{fr ? food.fr : food.en}</span>
                </button>
              ))}
            </div>
          )}

          <nav className="live-companion-actions" aria-label={t('Actions compagnon', 'Companion actions')}>
            <button type="button" onClick={() => setFoodOpen((open) => !open)} aria-expanded={foodOpen} data-testid="button-feed">
              <UtensilsCrossed size={20} /><span>{t('Nourrir', 'Feed')}</span>
            </button>
            <button type="button" onClick={pet} data-testid="button-pet">
              <Hand size={20} /><span>{t('Caresser', 'Pet')}</span>
            </button>
            <button type="button" onClick={play} data-testid="button-play">
              <Gamepad2 size={20} /><span>{t('Jouer', 'Play')}</span>
            </button>
            <button type="button" onClick={compliment} data-testid="button-compliment">
              <Heart size={20} /><span>{t('Compliment', 'Praise')}</span>
            </button>
            <button type="button" onClick={toggleSleep} data-testid="button-sleep">
              {companion.sleeping ? <Sun size={20} /> : <Moon size={20} />}
              <span>{companion.sleeping ? t('Réveiller', 'Wake') : t('Dodo', 'Sleep')}</span>
            </button>
            <button
              type="button"
              className={`live-companion-mic${listeningMode ? ' live-companion-mic--active' : ''}`}
              aria-label={starting ? t('Annuler l’activation du microphone', 'Cancel mic activation') : listeningMode ? t('Arrêter la conversation et couper le micro', 'Stop conversation and mute mic') : t('Parler à Maxime', 'Talk to Maxime')}
              aria-pressed={listeningMode}
              onClick={onToggleListening}
              data-testid="button-toggle-listening"
            >
              {listeningMode ? <MicOff size={20} /> : <Mic size={20} />}
              <span>{starting ? t('Annuler', 'Cancel') : listeningMode ? t('Arrêter', 'Stop') : t('Parler', 'Talk')}</span>
            </button>
          </nav>

          <div className="live-companion-bubble" aria-live="polite" data-testid="live-turn-content">
            {transcript && mode !== 'speaking' && <small>{t('Toi', 'You')} : {transcript}</small>}
            <p>{bubbleText}</p>
            {status === 'speaking' && (
              <button type="button" className="live-companion-stop" onClick={onStopSpeech} data-testid="button-stop-speech">
                <Pause size={13} /> {t('Arrêter sa voix', 'Stop his voice')}
              </button>
            )}
            <span className="live-companion-bubble-sparkle" aria-hidden="true"><Sparkles size={13} /></span>
          </div>
        </div>
      </section>
    </main>
  );
}
