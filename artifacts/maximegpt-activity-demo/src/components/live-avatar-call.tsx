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
import { fetchLiveWeather, weatherThought, type LiveWeather } from './live-weather';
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
/* Companion (Mii / Tamagotchi style) state, SHARED on the server:     */
/* every visitor sees the same gauges, sleep, position and reactions. */
/* The client polls the shared state and posts its interactions; the  */
/* server answer is the truth for everyone.                            */
/* ------------------------------------------------------------------ */

const API_BASE = (import.meta.env.VITE_ACTIVITY_API_URL ?? '').trim().replace(/\/+$/, '');
const apiUrl = (path: string) => `${API_BASE}${path}`;

export interface SharedCompanionPosition {
  x: number;
  z: number;
  heading: number;
  moving: boolean;
  receivedAt: number;
  vx?: number;
  vz?: number;
  waypoint?: { x: number; z: number } | null;
  activity?: string;
  travelling?: boolean;
  sleeping?: boolean;
}

interface CompanionState {
  fullness: number;
  mood: number;
  energy: number;
  sleeping: boolean;
  updatedAt: number;
}

const clampGauge = (value: number) => Math.max(0, Math.min(100, Math.round(value)));
const DEFAULT_COMPANION: CompanionState = {
  fullness: 70, mood: 75, energy: 80, sleeping: false, updatedAt: Date.now(),
};

interface SharedCompanionResponse extends CompanionState {
  position: {
    x: number; z: number; heading: number; moving: boolean;
    vx?: number; vz?: number; waypoint?: { x: number; z: number } | null;
  };
  activity?: { kind: string; travelling: boolean; thoughtFr: string; thoughtEn: string };
  lastAction: { kind: ReactionKind | 'move'; food?: string; id: string; at: number; seq: number } | null;
  seq: number;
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
  const [companion, setCompanion] = useState<CompanionState>(DEFAULT_COMPANION);
  const [foodOpen, setFoodOpen] = useState(false);
  const [bubble, setBubble] = useState('');
  const [activityThought, setActivityThought] = useState<
    { fr: string; en: string; kind: string; travelling: boolean } | null
  >(null);
  const [weather, setWeather] = useState<LiveWeather | null>(null);
  const [reaction, setReaction] = useState<{ kind: ReactionKind; at: number } | null>(null);
  const [floaters, setFloaters] = useState<{ id: number; emoji: string; left: number }[]>([]);
  const sharedPositionRef = useRef<SharedCompanionPosition | null>(null);
  const lastSeenSeqRef = useRef(-1);
  const ownActionIdsRef = useRef(new Set<string>());
  const floaterId = useRef(0);
  // Default framing: portrait phones zoom out a little so the whole body
  // (head to feet) clears the top bar and the bubble/action bar below.
  const defaultOrbitRef = useRef((() => {
    const aspect = typeof window !== 'undefined' && window.innerHeight > 0
      ? window.innerWidth / window.innerHeight
      : 1;
    return { azimuth: 0, elevation: 0, zoom: aspect < 0.75 ? 1.18 : aspect < 1 ? 1.08 : 1 };
  })());
  const cameraOrbitRef = useRef({ ...defaultOrbitRef.current });
  const [cameraMoved, setCameraMoved] = useState(false);
  const userCameraRef = useRef(false);
  const sleepFramingRef = useRef(false);
  const orbitAnimationRef = useRef<number | undefined>(undefined);
  const [loadSlow, setLoadSlow] = useState(false);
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
      // While he sleeps his head is on the left (in the bed): floaters
      // rise from there instead of from the middle of the room.
      left: companion.sleeping ? 12 + Math.random() * 12 : 38 + Math.random() * 24,
    }));
    setFloaters((prev) => [...prev.slice(-8), ...batch]);
    window.setTimeout(() => {
      setFloaters((prev) => prev.filter((f) => !batch.some((b) => b.id === f.id)));
    }, 2400);
  }, [companion.sleeping]);

  const react = useCallback((kind: ReactionKind, emojis: string[]) => {
    setReaction({ kind, at: Date.now() });
    spawnFloaters(emojis);
    window.setTimeout(() => setReaction((prev) => (prev?.kind === kind ? null : prev)), 1600);
  }, [spawnFloaters]);

  const applyShared = useCallback((shared: SharedCompanionResponse) => {
    setCompanion({
      fullness: clampGauge(shared.fullness),
      mood: clampGauge(shared.mood),
      energy: clampGauge(shared.energy),
      sleeping: Boolean(shared.sleeping),
      updatedAt: shared.updatedAt,
    });
    if (shared.position) {
      sharedPositionRef.current = {
        ...shared.position,
        activity: shared.activity?.kind,
        travelling: shared.activity?.travelling,
        sleeping: Boolean(shared.sleeping),
        receivedAt: performance.now(),
      };
    }
    if (shared.activity) {
      setActivityThought({
        fr: shared.activity.thoughtFr,
        en: shared.activity.thoughtEn,
        kind: shared.activity.kind,
        travelling: Boolean(shared.activity.travelling),
      });
    }
    const action = shared.lastAction;
    if (action && action.seq > lastSeenSeqRef.current) {
      const firstSync = lastSeenSeqRef.current < 0;
      lastSeenSeqRef.current = action.seq;
      // Someone else just interacted: show the same reaction here.
      if (!firstSync && !ownActionIdsRef.current.has(action.id) && action.kind !== 'move') {
        const food = FOODS.find((item) => item.id === action.food);
        const emojis = action.kind === 'feed'
          ? [food?.emoji ?? '🍎', '💛', '✨']
          : action.kind === 'pet'
            ? ['💛', '💛', '✨']
            : action.kind === 'play'
              ? ['⚽', '⭐', '💛']
              : action.kind === 'compliment'
                ? ['💖', '✨', '💖']
                : action.kind === 'sleep'
                  ? ['💤', '🌙']
                  : ['☀️', '✨'];
        react(action.kind, emojis);
      }
    }
  }, [react]);

  const postAction = useCallback((action: string, extra: Record<string, unknown> = {}) => {
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
    ownActionIdsRef.current.add(id);
    void fetch(apiUrl('/api/live/companion/action'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, id, ...extra }),
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((shared) => { if (shared) applyShared(shared as SharedCompanionResponse); })
      .catch(() => { /* offline: optimistic local state stays until next poll */ });
  }, [applyShared]);

  // Poll the shared companion: everyone converges on the same state.
  useEffect(() => {
    let cancelled = false;
    const poll = () => {
      void fetch(apiUrl('/api/live/companion'))
        .then((response) => (response.ok ? response.json() : null))
        .then((shared) => { if (!cancelled && shared) applyShared(shared as SharedCompanionResponse); })
        .catch(() => { /* keep last known state */ });
    };
    poll();
    const timer = window.setInterval(poll, 2_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [applyShared]);

  // Real weather for the window bubble (shared cache with the 3D sky).
  useEffect(() => {
    let cancelled = false;
    const refresh = () => {
      void fetchLiveWeather().then((next) => { if (!cancelled) setWeather(next); });
    };
    refresh();
    const timer = window.setInterval(refresh, 15 * 60_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, []);

  const animateOrbitTo = useCallback((target: { azimuth: number; elevation: number; zoom: number }) => {
    window.cancelAnimationFrame(orbitAnimationRef.current ?? 0);
    const from = { ...cameraOrbitRef.current };
    const startedAt = performance.now();
    const duration = 1600;
    const step = (now: number) => {
      const t = Math.min(1, (now - startedAt) / duration);
      const eased = t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2;
      cameraOrbitRef.current = {
        azimuth: from.azimuth + (target.azimuth - from.azimuth) * eased,
        elevation: from.elevation + (target.elevation - from.elevation) * eased,
        zoom: from.zoom + (target.zoom - from.zoom) * eased,
      };
      if (t < 1) orbitAnimationRef.current = window.requestAnimationFrame(step);
    };
    orbitAnimationRef.current = window.requestAnimationFrame(step);
  }, []);

  const sleepOrbit = useCallback(() => {
    const aspect = window.innerHeight > 0 ? window.innerWidth / window.innerHeight : 1;
    // Orbit to the foot-right of the bed and pull back: the lying body
    // (head far left in the bed) fits whole, head included, even in
    // portrait where the horizontal field of view is very narrow.
    // Values stay inside the renderer's own orbit clamps (azimuth
    // +-0.8, zoom <= 1.45 in live-vrm-avatar). Checked by projecting the
    // head (-1.92h) and feet (-1.0h): in narrow portrait (aspect 0.46)
    // the head lands at ~4% from the left edge, feet at ~34%, both
    // around 42-46% height, clear of the bubble below.
    return {
      azimuth: 0.78,
      elevation: 0.24,
      zoom: aspect < 0.75 ? 1.45 : aspect < 1.2 ? 1.32 : 1.15,
    };
  }, []);

  // Gentle recentring on the bed when he falls asleep (unless the user
  // has framed the camera themselves), and back to default on waking.
  useEffect(() => {
    if (!vrmLoaded || userCameraRef.current) return;
    if (companion.sleeping) {
      sleepFramingRef.current = true;
      setCameraMoved(true);
      animateOrbitTo(sleepOrbit());
    } else if (sleepFramingRef.current) {
      // Keep the bed framing through the 3.4s get-up transition: returning
      // to default immediately cut his head off-frame while he was still
      // lying/sitting in the bed (verified by screenshot).
      const timer = window.setTimeout(() => {
        sleepFramingRef.current = false;
        setCameraMoved(false);
        animateOrbitTo({ ...defaultOrbitRef.current });
      }, 4_200);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [companion.sleeping, vrmLoaded, animateOrbitTo, sleepOrbit]);

  // If the 3D model is very slow (or fails), bring the UI back instead
  // of leaving the loading screen up forever.
  useEffect(() => {
    if (vrmLoaded) return;
    const timer = window.setTimeout(() => setLoadSlow(true), 12_000);
    return () => window.clearTimeout(timer);
  }, [vrmLoaded]);

  // Sleep hours (Europe/Paris, mirroring the server): poking him
  // does not wake him — he stays in bed and weakly asks not to be
  // disturbed; insisted upon, the server gets him up grumpy. Only
  // the Réveiller button wakes him cleanly at night.
  const nightDisturbancesRef = useRef<{ count: number; since: number }>({ count: 0, since: 0 });
  const disturbAtNight = useCallback((action: string, extra: Record<string, unknown> = {}) => {
    if (!companion.sleeping) return false;
    const hour = Number(new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Paris', hour: 'numeric', hourCycle: 'h23',
    }).format(new Date())) % 24;
    if (!(hour >= 23 || hour < 7)) return false;
    const now = Date.now();
    const track = nightDisturbancesRef.current;
    if (now - track.since > 10 * 60_000) { track.count = 0; track.since = now; }
    track.count += 1;
    postAction(action, extra);
    spawnFloaters(['💤']);
    if (track.count >= 3) {
      track.count = 0;
      say('Grr… d’accord, je me lève, mais je suis pas content…', "Grr… fine, I'm getting up, but I'm not happy about it…");
    } else {
      say('Mmm… ne me dérange pas, je dors…', "Mmm… please don't disturb me, I'm sleeping…");
    }
    return true;
  }, [companion.sleeping, postAction, say, spawnFloaters]);

  const wakeIfSleeping = useCallback(() => {
    setCompanion((prev) => (prev.sleeping ? { ...prev, sleeping: false, updatedAt: Date.now() } : prev));
  }, []);

  const feed = (food: (typeof FOODS)[number]) => {
    if (disturbAtNight('feed', { food: food.id })) { setFoodOpen(false); return; }
    wakeIfSleeping();
    setFoodOpen(false);
    setCompanion((prev) => ({
      ...prev,
      sleeping: false,
      fullness: clampGauge(prev.fullness + food.fullness),
      mood: clampGauge(prev.mood + food.mood),
      updatedAt: Date.now(),
    }));
    postAction('feed', { food: food.id });
    react('feed', [food.emoji, '💛', '✨']);
    say(
      companion.fullness > 85 ? 'Mmm… je suis déjà bien rempli, mais merci !' : `Miam, ${food.fr.toLowerCase()} ! Merci !`,
      companion.fullness > 85 ? "Mmm… I'm already quite full, but thank you!" : `Yum, ${food.en.toLowerCase()}! Thank you!`,
    );
  };

  const pet = () => {
    if (disturbAtNight('pet')) return;
    if (companion.sleeping) {
      say('Zzz… doucement, je dors…', 'Zzz… gently, I am sleeping…');
      spawnFloaters(['💤']);
      return;
    }
    setCompanion((prev) => ({ ...prev, mood: clampGauge(prev.mood + 6), updatedAt: Date.now() }));
    postAction('pet');
    react('pet', ['💛', '💛', '✨']);
    say('Héhé, ça chatouille ! Encore ?', 'Hehe, that tickles! Again?');
  };

  const play = () => {
    if (disturbAtNight('play')) return;
    wakeIfSleeping();
    setCompanion((prev) => ({
      ...prev,
      sleeping: false,
      mood: clampGauge(prev.mood + 10),
      energy: clampGauge(prev.energy - 5),
      fullness: clampGauge(prev.fullness - 3),
      updatedAt: Date.now(),
    }));
    postAction('play');
    react('play', ['⚽', '⭐', '💛']);
    say('Oui ! On joue ! Attrape !', "Yes! Let's play! Catch!");
  };

  const compliment = () => {
    if (disturbAtNight('compliment')) return;
    wakeIfSleeping();
    setCompanion((prev) => ({ ...prev, sleeping: false, mood: clampGauge(prev.mood + 8), updatedAt: Date.now() }));
    postAction('compliment');
    react('compliment', ['💖', '✨', '💖']);
    say('Oh… merci, ça me fait trop plaisir !', 'Oh… thank you, that makes me so happy!');
  };

  const toggleSleep = () => {
    if (companion.sleeping) {
      setCompanion((prev) => ({ ...prev, sleeping: false, updatedAt: Date.now() }));
      postAction('wake');
      react('wake', ['☀️', '✨']);
      say('Bonjour ! J’ai bien dormi.', 'Hello! I slept well.');
    } else {
      setCompanion((prev) => ({ ...prev, sleeping: true, updatedAt: Date.now() }));
      postAction('sleep');
      react('sleep', ['💤', '🌙']);
      say('Bonne nuit… à tout à l’heure.', 'Good night… see you soon.');
    }
  };

  const idleBubble = companion.sleeping
    ? (activityThought && !activityThought.fr.startsWith('Zzz')
      ? t(activityThought.fr, activityThought.en)
      : t('Zzz…', 'Zzz…'))
    : companion.fullness < 30
      ? t('J’ai un petit creux… tu me donnes à manger ?', "I'm a bit hungry… could you feed me?")
      : companion.energy < 30
        ? t('Je suis un peu fatigué… une sieste ?', "I'm a little tired… nap time?")
        : companion.mood < 35
          ? t('Tu me fais un câlin ?', 'Could I have a cuddle?')
          : activityThought
            ? activityThought.kind === 'window' && !activityThought.travelling && weather
              ? t(weatherThought(weather).fr, weatherThought(weather).en)
              : t(activityThought.fr, activityThought.en)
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

  const loading = !vrmLoaded && !loadSlow;

  return (
    <main className="live-call-page live-companion-page" data-status={status} data-testid="live-voice-page">
      <section
        className={`live-companion-stage${companion.sleeping ? ' live-companion-stage--sleeping' : ''}${loading ? ' live-companion-stage--loading' : ''}`}
        aria-busy={loading}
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
                  orbit.zoom = Math.max(0.8, Math.min(1.45, orbit.zoom * (gestureRef.current.pinch / Math.max(1, dist))));
                  userCameraRef.current = true;
                  window.cancelAnimationFrame(orbitAnimationRef.current ?? 0);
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
              // Limits keep the whole body in frame: no extreme close-up
              // or sideways orbit that loses him out of shot.
              orbit.azimuth = Math.max(-0.8, Math.min(0.8, orbit.azimuth - dx * 0.005));
              orbit.elevation = Math.max(-0.04, Math.min(0.4, orbit.elevation + dy * 0.003));
              userCameraRef.current = true;
              window.cancelAnimationFrame(orbitAnimationRef.current ?? 0);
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
              postAction('move', { xRatio, yRatio });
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
                sharedPositionRef={sharedPositionRef}
                cameraOrbitRef={cameraOrbitRef}
                onLoadedChange={setVrmLoaded}
              />
            </Suspense>
          </div>
          {/* Sleep "Z z z" lives in the 3D scene, anchored above his head
              in the bed (live-bedroom-scene), not floating in the UI. */}
          {cameraMoved && (
            <button
              type="button"
              className="live-companion-recenter"
              aria-label={t('Recentrer la caméra', 'Recenter camera')}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                userCameraRef.current = false;
                if (companion.sleeping) {
                  sleepFramingRef.current = true;
                  animateOrbitTo(sleepOrbit());
                } else {
                  sleepFramingRef.current = false;
                  animateOrbitTo({ ...defaultOrbitRef.current });
                  setCameraMoved(false);
                }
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
