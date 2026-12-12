// ── Shared companion state (one Maxime for every /live visitor) ─────────────
// Gauges, sleep, position, current activity and the last interaction live on
// the server so everyone sees the same companion living the same life.
// He is autonomous: he decides what to do from the time of day (Europe/Paris)
// and his gauges — stroll, window, desk, snack, play, stretch, bed — and
// visitor interactions politely interrupt whatever he was doing.
// Deliberately simple: one in-memory state, advanced lazily on each
// read/action, optionally persisted as a single Mongo document.
// Presence: every client poll/interaction timestamps a visitor, but
// visitor experience wins over saving compute (which is tiny anyway):
// by day he lives his normal life even unwatched, so arrivals never
// find him systematically asleep. He only parks dormant in bed at
// night (Europe/Paris) or after a very long absence; then there is no
// timer, no simulation loop and no decay computation while absent —
// the next visitor's read settles the absence in closed form and
// does NOT wake him at night: during sleep hours he stays in bed
// (the Réveiller button, or being disturbed repeatedly, gets him up);
// by day the next visitor wakes him immediately. The Discord bot
// process itself keeps running
// on Railway regardless; this only stops companion compute.

export type CompanionActionKind =
  | "feed" | "pet" | "play" | "compliment" | "sleep" | "wake" | "move"
  | "gift" | "chat";

export type CompanionGiftKind = "heart" | "star" | "cookie" | "flower";

export type CompanionActivityKind =
  | "idle" | "stroll" | "window" | "desk" | "snack" | "play" | "stretch"
  | "camera" | "gaming" | "cooking" | "cat" | "bed" | "sleeping" | "waking";

export interface CompanionPosition {
  /** Room coordinates in avatar-height units, matching the 3D scene. */
  x: number;
  z: number;
  heading: number;
  moving: boolean;
  /** Current velocity (avatar heights / second) for client extrapolation. */
  vx: number;
  vz: number;
  /** Next waypoint he is walking toward, so clients never overshoot a turn. */
  waypoint: { x: number; z: number } | null;
}

export interface CompanionActivity {
  kind: CompanionActivityKind;
  /** True while he is still walking toward the activity spot. */
  travelling: boolean;
  thoughtFr: string;
  thoughtEn: string;
  until: number;
}

export interface CompanionLastAction {
  kind: CompanionActionKind;
  food?: string;
  gift?: CompanionGiftKind;
  /** Visitor pseudo for chat/gift reactions, sanitized server-side. */
  name?: string;
  /** Client-generated id, echoed so the actor does not react twice. */
  id: string;
  at: number;
  seq: number;
}

export interface CompanionChatMessage {
  id: string;
  name: string;
  text: string;
  at: number;
}

export interface CompanionJournalEntry {
  at: number;
  fr: string;
  en: string;
}

export interface SharedCompanionState {
  /** His day so far, newest last: activities, visitors, weather notes. */
  journal?: CompanionJournalEntry[];
  /** Recent visitor chat, oldest first, shared by everyone watching. */
  chat?: CompanionChatMessage[];
  /** Virtual gifts received today (Europe/Paris day). */
  gifts?: Record<CompanionGiftKind, number>;
  giftDay?: string;
  fullness: number;
  mood: number;
  energy: number;
  sleeping: boolean;
  position: CompanionPosition;
  activity: CompanionActivity;
  lastAction: CompanionLastAction | null;
  seq: number;
  updatedAt: number;
  serverNow: number;
  /** True while parked asleep because nobody has visited for a while. */
  dormant?: boolean;
  dormantSince?: number | null;
  lastPresenceAt?: number | null;
}

interface CompanionInternal {
  fullness: number;
  mood: number;
  energy: number;
  sleeping: boolean;
  x: number;
  z: number;
  heading: number;
  speed: number;
  vx: number;
  vz: number;
  path: { x: number; z: number }[];
  activity: CompanionActivityKind;
  activityUntil: number;
  faceHeading: number | null;
  pendingDurationMs?: number;
  pendingSleepMs?: number;
  pausedUntil: number;
  lastActivityKind: CompanionActivityKind | null;
  wakeCooldownUntil: number;
  lastPresenceAt: number | null;
  dormant: boolean;
  dormantSince: number | null;
  returnToBedAfterWaking: boolean;
  journal: CompanionJournalEntry[];
  journalDay: string;
  chat: CompanionChatMessage[];
  gifts: Record<CompanionGiftKind, number>;
  giftDay: string;
  /** While > now, his bubble reacts to the latest chat/gift. */
  reactionUntil: number;
  reactionFr: string;
  reactionEn: string;
  /** Night disturbances (voice/interactions while asleep) in a window. */
  disturbanceCount: number;
  disturbanceWindowStart: number;
  /** While > now, his bubble weakly asks not to be disturbed. */
  disturbedUntil: number;
  /** While > now, he is up but grumpy after being forced awake. */
  grumpyUntil: number;
  lastAction: CompanionLastAction | null;
  seq: number;
  updatedAt: number;
}

const FOODS: Record<string, { fullness: number; mood: number }> = {
  apple: { fullness: 14, mood: 4 },
  soup: { fullness: 24, mood: 6 },
  cake: { fullness: 12, mood: 12 },
  milk: { fullness: 9, mood: 5 },
};

// Points of interest in avatar-height units, mirroring the 3D room layout,
// with the heading he faces once there (0 = toward camera, PI = toward wall).
const SPOTS: Record<string, { x: number; z: number; face: number }> = {
  desk: { x: 1.14, z: -0.12, face: Math.PI },
  window: { x: 0.6, z: -0.38, face: Math.PI },
  rug: { x: 0.88, z: 0.34, face: 0 },
  // Close to the viewers, centre-frame in the open front of the room,
  // clear of every furniture footprint: he comes to say hi to the camera.
  camera: { x: 0.35, z: 0.78, face: 0 },
  bed: { x: -1.05, z: 0.02, face: Math.PI },
  open: { x: 0.85, z: 0.02, face: 0 },
  // Snack cart front-left: he cooks facing the viewers, clear of the
  // bed approach (-1.05, 0.02) and the camera spot (0.35, 0.78).
  kitchen: { x: -0.2, z: 0.34, face: 0 },
  // Beside the plush cat's cushion on the rug.
  cat: { x: 0.42, z: 0.3, face: 0.5 },
};
const LANE_Z = 0.08;
// Clients poll every 2s while watching. 8 minutes of silence means the
// site/Activity is really empty (a tab switch or a Discord relaunch
// takes seconds, not minutes). Even then he only parks dormant at
// night or after LONG_ABSENCE_MS away; a daytime absence of a few
// hours just lives on, simulated lazily on the next read.
export const PRESENCE_TIMEOUT_MS = 8 * 60_000;
export const LONG_ABSENCE_MS = 6 * 3_600_000;
const STROLL_SPEED = 0.26; // avatar heights per second, a slow companion stroll
const TURN_RATE = 1.7; // rad/s: he turns in place instead of snapping around
// Internal gauges stay fractional (rounding each simulation step would
// cancel the slow decay); they are rounded only in the public snapshot.
const clampGauge = (value: number) => Math.max(0, Math.min(100, value));
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const angleDelta = (target: number, current: number) =>
  Math.atan2(Math.sin(target - current), Math.cos(target - current));

const parisHour = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Paris",
  hour: "numeric",
  hourCycle: "h23",
});
export function parisHourAt(now: number): number {
  const hour = Number(parisHour.format(new Date(now)));
  return Number.isFinite(hour) ? hour % 24 : 12;
}
const isNightHour = (hour: number) => hour >= 23 || hour < 7;

const parisDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit",
});

const THOUGHTS: Record<CompanionActivityKind, { travelling: [string, string]; doing: [string, string] }> = {
  idle: { travelling: ["Je me promène un peu…", "Just wandering a bit…"], doing: ["Je profite du calme, même si je préfère quand il y a du monde.", "Enjoying the quiet, though I prefer it when people are around."] },
  stroll: { travelling: ["Petite promenade dans la chambre.", "A little stroll around the room."], doing: ["Ça fait du bien de bouger.", "Feels good to move."] },
  window: { travelling: ["Je vais regarder par la fenêtre.", "Going to look out the window."], doing: ["Le ciel est joli ce soir…", "The sky looks lovely…"] },
  desk: { travelling: ["Je vais regarder un live sur mon PC.", "Going to watch a stream on my PC."], doing: ["Je regarde un live, le chat défile…", "Watching a stream, chat is flying…"] },
  camera: { travelling: ["Je viens vous voir de plus près…", "Coming closer to say hi…"], doing: ["Coucou, je sais que vous me regardez, ça me fait plaisir !", "Hey, I know you are watching me, and I like it!"] },
  snack: { travelling: ["J’ai un petit creux, je vais grignoter.", "A bit peckish, time for a snack."], doing: ["Miam, un petit en-cas.", "Yum, a little snack."] },
  play: { travelling: ["Envie de jouer un peu !", "I feel like playing!"], doing: ["On s’amuse bien ici !", "Having fun here!"] },
  stretch: { travelling: ["Je vais m’étirer un peu.", "Going to stretch a little."], doing: ["Aaah, ça détend.", "Aaah, that feels good."] },
  gaming: { travelling: ["Je vais jouer à un mini-jeu sur mon PC !", "Going to play a mini-game on my PC!"], doing: ["Allez, encore un niveau… oui ! J’ai gagné !", "Come on, one more level… yes! I won!"] },
  cooking: { travelling: ["Je vais préparer un petit goûter.", "Going to make a little snack."], doing: ["Chocolat chaud et cookies, ça sent bon…", "Hot chocolate and cookies, smells lovely…"] },
  cat: { travelling: ["Je vais voir mon petit chat.", "Going to see my little cat."], doing: ["Ronron… tu es le plus mignon des chats peluche.", "Purr… you are the cutest plush cat."] },
  bed: { travelling: ["Je suis fatigué, je vais au lit.", "I’m tired, going to bed."], doing: ["Je m’installe pour dormir…", "Getting comfy to sleep…"] },
  sleeping: { travelling: ["Zzz…", "Zzz…"], doing: ["Zzz…", "Zzz…"] },
  waking: { travelling: ["Mmm… je me réveille.", "Mmm… waking up."], doing: ["Bonjour ! Bien dormi.", "Hello! Slept well."] },
};

export class SharedCompanion {
  private state: CompanionInternal;
  private readonly random: () => number;
  private readonly onChange?: (snapshot: SharedCompanionState) => void;

  constructor(options: {
    random?: () => number;
    onChange?: (snapshot: SharedCompanionState) => void;
    restored?: Partial<SharedCompanionState> | null;
    now?: number;
  } = {}) {
    this.random = options.random ?? Math.random;
    this.onChange = options.onChange;
    const now = options.now ?? Date.now();
    const restored = options.restored ?? null;
    const sleeping = Boolean(restored?.sleeping) || Boolean(restored?.dormant);
    this.state = {
      fullness: clampGauge(restored?.fullness ?? 70),
      mood: clampGauge(restored?.mood ?? 75),
      energy: clampGauge(restored?.energy ?? 80),
      sleeping,
      x: sleeping ? SPOTS.bed!.x : clamp(Number(restored?.position?.x ?? SPOTS.desk!.x), -1.2, 1.6),
      z: sleeping ? SPOTS.bed!.z : clamp(Number(restored?.position?.z ?? SPOTS.desk!.z), -0.5, 0.85),
      heading: Number(restored?.position?.heading ?? 0),
      speed: 0,
      vx: 0,
      vz: 0,
      path: [],
      activity: sleeping ? "sleeping" : "idle",
      activityUntil: now + 4_000,
      faceHeading: null,
      pausedUntil: 0,
      lastActivityKind: null,
      wakeCooldownUntil: 0,
      lastPresenceAt: restored?.lastPresenceAt ?? restored?.updatedAt ?? now,
      dormant: Boolean(restored?.dormant),
      dormantSince: restored?.dormantSince ?? null,
      returnToBedAfterWaking: false,
      disturbanceCount: 0,
      disturbanceWindowStart: 0,
      disturbedUntil: 0,
      grumpyUntil: 0,
      lastAction: restored?.lastAction ?? null,
      journal: Array.isArray(restored?.journal) ? restored.journal.slice(-40) : [],
      journalDay: "",
      chat: Array.isArray(restored?.chat) ? restored.chat.slice(-30) : [],
      gifts: {
        heart: Math.max(0, Number(restored?.gifts?.heart ?? 0) || 0),
        star: Math.max(0, Number(restored?.gifts?.star ?? 0) || 0),
        cookie: Math.max(0, Number(restored?.gifts?.cookie ?? 0) || 0),
        flower: Math.max(0, Number(restored?.gifts?.flower ?? 0) || 0),
      },
      giftDay: typeof restored?.giftDay === "string" ? restored.giftDay : "",
      reactionUntil: 0,
      reactionFr: "",
      reactionEn: "",
      seq: Number(restored?.seq ?? 0),
      updatedAt: Number(restored?.updatedAt ?? now),
    };
  }

  /**
   * Advance his autonomous life to `now`, then snapshot. A normal read
   * is a visitor poll, so it counts as presence (and wakes him if he
   * was parked dormant). Pass { present: false } for a server-side
   * peek that must not wake him: after a long absence that returns the
   * frozen dormant snapshot in O(1), with no simulation at all.
   */
  /** Append to today's journal (Europe/Paris day), deduped and capped. */
  private recordJournal(now: number, fr: string, en: string): void {
    const s = this.state;
    const day = parisDay.format(new Date(now));
    if (s.journalDay !== day) {
      s.journalDay = day;
      s.journal = [];
      this.pushJournal(now,
        "Nouvelle journée dans ma chambre, sous vos regards.",
        "A new day in my room, with you watching.");
    }
    this.pushJournal(now, fr, en);
  }

  private pushJournal(now: number, fr: string, en: string): void {
    const s = this.state;
    const last = s.journal[s.journal.length - 1];
    if (last && last.fr === fr && now - last.at < 10 * 60_000) return;
    s.journal.push({ at: now, fr, en });
    if (s.journal.length > 40) s.journal = s.journal.slice(-40);
  }

  snapshot(now = Date.now(), options: { present?: boolean } = {}): SharedCompanionState {
    if (options.present === false) {
      this.settleDormantIfAbsent(now);
      if (!this.state.dormant) this.advance(now);
      return this.toPublic(now);
    }
    const transitioned = this.registerPresence(now, true);
    this.advance(now);
    const snapshot = this.toPublic(now);
    // Persist only real transitions (dormant wake), never plain polls.
    if (transitioned) this.onChange?.(snapshot);
    return snapshot;
  }

  /** Park him asleep in bed once nobody has visited for the timeout. */
  private settleDormantIfAbsent(now: number): boolean {
    const s = this.state;
    if (s.dormant || s.lastPresenceAt === null) return false;
    const absentMs = now - s.lastPresenceAt;
    if (absentMs <= PRESENCE_TIMEOUT_MS) return false;
    // Daytime, merely unwatched: he keeps living (lazy simulation on
    // read), so a visitor never arrives to a systematically sleeping
    // companion. Park only at night or after a very long absence.
    const night = isNightHour(parisHourAt(now));
    if (!night && absentMs < LONG_ABSENCE_MS) return false;
    const since = s.lastPresenceAt + PRESENCE_TIMEOUT_MS;
    // Live out the last unwatched minutes (bounded by the timeout),
    // then he takes himself to bed. Nobody sees the move, so the
    // position is set directly instead of simulating the walk.
    this.advance(since);
    s.dormant = true;
    s.dormantSince = since;
    s.sleeping = true;
    s.activity = "sleeping";
    s.activityUntil = since + 12 * 3_600_000;
    s.x = SPOTS.bed!.x;
    s.z = SPOTS.bed!.z;
    s.heading = 0;
    s.faceHeading = null;
    s.path = [];
    s.speed = 0;
    s.vx = 0;
    s.vz = 0;
    s.pendingDurationMs = undefined;
    s.pendingSleepMs = undefined;
    s.returnToBedAfterWaking = false;
    s.updatedAt = since;
    return true;
  }

  /**
   * A visitor is here (poll or interaction). If he was dormant, apply
   * the whole absence's sleep to the gauges in closed form — the same
   * rates step() uses while sleeping, without iterating — and wake
   * him gently. Returns true when a transition happened.
   */
  private registerPresence(now: number, wakeTransition: boolean, explicitWake = false): boolean {
    const s = this.state;
    let transitioned = this.settleDormantIfAbsent(now);
    // Sleep hours: a visitor merely arriving/polling does not wake
    // him. He stays dormant in bed until morning, the Réveiller
    // button, or repeated disturbance (see disturb()).
    if (s.dormant && !explicitWake && isNightHour(parisHourAt(now))) {
      s.lastPresenceAt = now;
      return transitioned;
    }
    if (s.dormant) {
      const hours = Math.max(0, now - (s.dormantSince ?? now)) / 3_600_000;
      s.fullness = clampGauge(s.fullness - hours * 5);
      s.mood = clampGauge(s.mood - hours * 2);
      s.energy = clampGauge(s.energy + hours * 30);
      s.dormant = false;
      s.dormantSince = null;
      s.sleeping = false;
      s.path = [];
      s.speed = 0;
      s.vx = 0;
      s.vz = 0;
      s.faceHeading = 0;
      // Explicit night wake (Réveiller button): he gets up properly
      // and stays up a while. By day he gets up and lives, without
      // marching straight back to sleep.
      s.returnToBedAfterWaking = false;
      s.wakeCooldownUntil = now + 15 * 60_000;
      s.activity = wakeTransition ? "waking" : "idle";
      s.activityUntil = now + 3_500;
      s.updatedAt = now;
      transitioned = true;
    }
    s.lastPresenceAt = now;
    return transitioned;
  }

  /**
   * Someone talks to him / pokes him while he sleeps at night.
   * First times he stays in bed and weakly asks not to be disturbed;
   * if it keeps happening (3 times within 10 minutes) he gets out of
   * bed grumpy, then calms down. Returns what happened so the voice
   * route can answer in kind. By day, or awake: no effect.
   */
  disturb(now = Date.now()): "none" | "disturbed" | "forced" {
    const s = this.state;
    this.settleDormantIfAbsent(now);
    s.lastPresenceAt = now;
    if (!s.sleeping || !isNightHour(parisHourAt(now))) return "none";
    if (now - s.disturbanceWindowStart > 10 * 60_000) {
      s.disturbanceWindowStart = now;
      s.disturbanceCount = 0;
    }
    s.disturbanceCount += 1;
    this.recordJournal(now,
      "On m'a dérangé pendant mon sommeil…",
      "Someone disturbed my sleep…");
    if (s.disturbanceCount >= 3) {
      // Too much: he gets up, not happy at first, then calms down.
      const hours = s.dormant && s.dormantSince
        ? Math.max(0, now - s.dormantSince) / 3_600_000 : 0;
      s.energy = clampGauge(s.energy + hours * 30);
      s.dormant = false;
      s.dormantSince = null;
      s.sleeping = false;
      s.disturbanceCount = 0;
      s.disturbedUntil = 0;
      s.grumpyUntil = now + 2 * 60_000;
      s.mood = clampGauge(s.mood - 8);
      s.activity = "waking";
      s.activityUntil = now + 4_000;
      s.faceHeading = 0;
      s.path = [];
      s.wakeCooldownUntil = now + 5 * 60_000;
      s.updatedAt = now;
      this.onChange?.(this.toPublic(now));
      return "forced";
    }
    s.disturbedUntil = now + 8_000;
    s.updatedAt = now;
    this.onChange?.(this.toPublic(now));
    return "disturbed";
  }

  act(
    kind: CompanionActionKind,
    input: {
      food?: string; xRatio?: number; yRatio?: number; id?: string;
      gift?: string; name?: string; text?: string;
    } = {},
    now = Date.now(),
  ): SharedCompanionState {
    // Interacting is presence too. Only the explicit Réveiller
    // button wakes a dormant companion at night; other pokes while
    // he sleeps at night count as disturbances, not a wake-up.
    this.registerPresence(now, false, kind === "wake");
    this.advance(now);
    const s = this.state;
    const wasSleeping = s.sleeping;
    if (wasSleeping && kind !== "wake" && kind !== "sleep"
      && isNightHour(parisHourAt(now))) {
      this.disturb(now);
      s.seq += 1;
      s.lastAction = {
        kind,
        id: typeof input.id === "string" ? input.id.slice(0, 64) : "",
        at: now,
        seq: s.seq,
      };
      s.updatedAt = now;
      const snapshot = this.toPublic(now);
      this.onChange?.(snapshot);
      return snapshot;
    }
    // A visitor interaction politely interrupts his current activity.
    if (kind !== "move") {
      s.path = [];
      s.vx = 0;
      s.vz = 0;
      s.activity = "idle";
      s.activityUntil = now + 6_000;
    }
    const cleanName = (value: unknown) => {
      const cleaned = String(value ?? "").replace(/[<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 24);
      return cleaned || "Visiteur";
    };
    const giftKind: CompanionGiftKind =
      input.gift === "star" || input.gift === "cookie" || input.gift === "flower"
        ? input.gift : "heart";
    switch (kind) {
      case "gift": {
        const day = parisDay.format(new Date(now));
        if (s.giftDay !== day) {
          s.giftDay = day;
          s.gifts = { heart: 0, star: 0, cookie: 0, flower: 0 };
        }
        s.gifts[giftKind] += 1;
        s.sleeping = false;
        s.mood = clampGauge(s.mood + 7);
        if (giftKind === "cookie") s.fullness = clampGauge(s.fullness + 6);
        const giftFr = { heart: "un cœur", star: "une étoile", cookie: "un cookie", flower: "une fleur" }[giftKind];
        const giftEn = { heart: "a heart", star: "a star", cookie: "a cookie", flower: "a flower" }[giftKind];
        s.reactionFr = `Oh ! ${cleanName(input.name)} m’a offert ${giftFr}, merci beaucoup !`;
        s.reactionEn = `Oh! ${cleanName(input.name)} gave me ${giftEn}, thank you so much!`;
        s.reactionUntil = now + 7_000;
        break;
      }
      case "chat": {
        const text = String(input.text ?? "")
          .replace(/[<>]/g, "")
          .replace(/https?:\/\/\S+/gi, "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 140);
        if (text) {
          const name = cleanName(input.name);
          s.chat.push({
            id: typeof input.id === "string" && input.id ? input.id.slice(0, 64) : `${now}`,
            name, text, at: now,
          });
          if (s.chat.length > 30) s.chat = s.chat.slice(-30);
          s.sleeping = false;
          s.mood = clampGauge(s.mood + 3);
          // He reads it aloud in his bubble and reacts warmly; the
          // message itself is shown in the shared chat panel.
          s.reactionFr = `Je te lis, ${name} ! Merci pour ton message, ça me fait plaisir.`;
          s.reactionEn = `I read you, ${name}! Thanks for your message, it makes me happy.`;
          s.reactionUntil = now + 7_000;
        }
        break;
      }
      case "feed": {
        const food = FOODS[input.food ?? ""] ?? FOODS.apple!;
        s.sleeping = false;
        s.fullness = clampGauge(s.fullness + food.fullness);
        s.mood = clampGauge(s.mood + food.mood);
        break;
      }
      case "pet":
        if (!s.sleeping) s.mood = clampGauge(s.mood + 6);
        break;
      case "play":
        s.sleeping = false;
        s.mood = clampGauge(s.mood + 10);
        s.energy = clampGauge(s.energy - 5);
        s.fullness = clampGauge(s.fullness - 3);
        break;
      case "compliment":
        s.sleeping = false;
        s.mood = clampGauge(s.mood + 8);
        break;
      case "sleep":
        // Walk to the bed first; sleeping only starts once he is there
        // (arrive() + step()), so he never lies down mid-room or sweeps
        // through the bed frame on the client.
        if (!s.sleeping) { s.pendingSleepMs = 3 * 3_600_000; this.goTo("bed", "bed", now, 20_000); }
        break;
      case "wake":
        if (s.sleeping) {
          s.sleeping = false;
          s.activity = "waking";
          s.activityUntil = now + 4_000;
          s.faceHeading = 0;
        }
        break;
      case "move": {
        if (!s.sleeping) {
          // Same mapping the client used for tap-to-move, in room units.
          const target = {
            x: clamp(0.35 + clamp(Number(input.xRatio ?? 0), -1, 1) * 1.1, -0.65, 1.22),
            z: clamp(0.5 - clamp(Number(input.yRatio ?? 0.8), 0, 1) * 0.55, -0.14, 0.42),
          };
          s.path = this.planPath(target);
          s.activity = "stroll";
          s.activityUntil = now + 20_000;
          s.faceHeading = 0;
        }
        break;
      }
    }
    // Woken by a visitor: do not march straight back to bed.
    if (wasSleeping && !s.sleeping) s.wakeCooldownUntil = now + 15 * 60_000;
    if (kind !== "move") s.pausedUntil = now + 1_600;
    const JOURNAL_ACTIONS: Partial<Record<CompanionActionKind, [string, string]>> = {
      feed: ["Un visiteur m'a donné à manger, merci !", "A visitor fed me, thank you!"],
      pet: ["On m'a caressé, j'adore.", "Someone petted me, I love it."],
      play: ["On a joué ensemble.", "We played together."],
      compliment: ["On m'a fait un compliment.", "Someone complimented me."],
      wake: ["On m'a réveillé.", "Someone woke me up."],
      sleep: ["On m'a dit d'aller dormir.", "I was told to go to sleep."],
      gift: ["Un visiteur m'a offert un cadeau virtuel.", "A visitor gave me a virtual gift."],
      chat: ["Un visiteur m'a écrit dans le chat du live.", "A visitor wrote to me in the live chat."],
    };
    const journalEntry = JOURNAL_ACTIONS[kind];
    if (journalEntry) this.recordJournal(now, journalEntry[0], journalEntry[1]);
    s.seq += 1;
    s.lastAction = {
      kind,
      ...(kind === "feed" ? { food: FOODS[input.food ?? ""] ? input.food : "apple" } : {}),
      ...(kind === "gift" ? { gift: giftKind } : {}),
      ...(kind === "gift" || kind === "chat"
        ? { name: String(input.name ?? "").replace(/[<>]/g, "").trim().slice(0, 24) || "Visiteur" }
        : {}),
      id: typeof input.id === "string" ? input.id.slice(0, 64) : "",
      at: now,
      seq: s.seq,
    };
    s.updatedAt = now;
    const snapshot = this.toPublic(now);
    this.onChange?.(snapshot);
    return snapshot;
  }

  private planPath(target: { x: number; z: number }): { x: number; z: number }[] {
    const s = this.state;
    // Furniture footprints expanded by body radius, mirroring the 3D
    // room: desk, chair with casters, bed. Any segment crossing one is
    // rerouted via the open front lane, clear of all three.
    const obstacles = [
      { minX: 0.9, maxX: 1.86, minZ: -0.78, maxZ: -0.26 },
      { minX: 1.3, maxX: 1.78, minZ: -0.4, maxZ: 0.06 },
      { minX: -2.2, maxX: -0.8, minZ: -0.95, maxZ: -0.15 },
      { minX: 1.85, maxX: 2.75, minZ: -0.95, maxZ: -0.2 },
      { minX: -0.5, maxX: 0.1, minZ: 0.48, maxZ: 0.88 },
    ];
    const blocked = (a: { x: number; z: number }, b: { x: number; z: number }) =>
      obstacles.some((o) => {
        // Sample the segment finely; room scale makes this exact enough
        // and impossible to get wrong at corners.
        const steps = Math.max(2, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.02));
        for (let i = 0; i <= steps; i += 1) {
          const x = a.x + (b.x - a.x) * (i / steps);
          const z = a.z + (b.z - a.z) * (i / steps);
          if (x > o.minX && x < o.maxX && z > o.minZ && z < o.maxZ) return true;
        }
        return false;
      });
    const from = { x: s.x, z: s.z };
    if (!blocked(from, target)) return [target];
    const laneStart = { x: s.x, z: LANE_Z };
    const laneEnd = { x: target.x, z: LANE_Z };
    const path: { x: number; z: number }[] = [];
    if (Math.abs(s.z - LANE_Z) > 0.01) path.push(laneStart);
    if (Math.abs(target.x - s.x) > 0.01) path.push(laneEnd);
    path.push(target);
    return path;
  }

  private goTo(kind: CompanionActivityKind, spotName: string, now: number, durationMs: number): void {
    const s = this.state;
    const JOURNAL: Partial<Record<CompanionActivityKind, [string, string]>> = {
      desk: ["Je regarde un live sur mon PC.", "Watching a stream on my PC."],
      window: ["Je regarde par la fenêtre.", "Looking out the window."],
      camera: ["Je m'approche de la caméra pour dire bonjour.", "Coming up to the camera to say hi."],
      snack: ["Petit en-cas.", "A little snack."],
      play: ["Moment de jeu.", "Play time."],
      stretch: ["Je m'étire un peu.", "Stretching a little."],
      bed: ["Je vais au lit.", "Going to bed."],
      stroll: ["Petite promenade dans la chambre.", "A little stroll around the room."],
      gaming: ["Je joue à un mini-jeu sur mon PC.", "Playing a mini-game on my PC."],
      cooking: ["Je prépare un goûter.", "Making a snack."],
      cat: ["Je câline mon petit chat peluche.", "Cuddling my little plush cat."],
    };
    const entry = JOURNAL[kind];
    if (entry && s.lastActivityKind !== kind) this.recordJournal(now, entry[0], entry[1]);
    s.lastActivityKind = kind;
    const spot = SPOTS[spotName]!;
    s.activity = kind;
    s.faceHeading = spot.face;
    s.path = Math.hypot(spot.x - s.x, spot.z - s.z) < 0.05 ? [] : this.planPath(spot);
    if (s.path.length === 0) {
      // Already there: the activity clock starts immediately.
      s.activityUntil = now + durationMs;
      s.pendingDurationMs = undefined;
    } else {
      // The activity clock starts on arrival; until then this is a deadline.
      s.activityUntil = now + durationMs + 30_000;
      s.pendingDurationMs = durationMs;
    }
  }

  private chooseActivity(now: number): void {
    const s = this.state;
    const hour = parisHourAt(now);
    const night = isNightHour(hour);
    const seconds = (min: number, max: number) => (min + this.random() * (max - min)) * 1000;

    if ((s.energy < 28 || (night && s.energy < 78)) && now >= s.wakeCooldownUntil) {
      this.goTo("bed", "bed", now, seconds(20, 40));
      return;
    }
    if (s.fullness < 35) {
      this.goTo("cooking", "kitchen", now, seconds(25, 40));
      return;
    }
    if (s.mood < 40) {
      // Low mood: play, look outside, or come seek the viewers' company.
      const pick = this.random();
      if (pick < 0.35) this.goTo("cat", "cat", now, seconds(20, 35));
      else if (pick < 0.65) this.goTo("play", "rug", now, seconds(20, 35));
      else if (pick < 0.85) this.goTo("window", "window", now, seconds(20, 35));
      else this.goTo("camera", "camera", now, seconds(18, 30));
      return;
    }
    // A streamer's day: mostly desk/window, regular strolls and play,
    // and roughly one visit in eight he walks up to the camera to say
    // hi — never twice in a row, so it stays a little event.
    const roll = this.random();
    if (roll < 0.16) this.goTo("desk", "desk", now, seconds(35, 70));
    else if (roll < 0.3) this.goTo("gaming", "desk", now, seconds(35, 65));
    else if (roll < 0.44) this.goTo("window", "window", now, seconds(25, 50));
    else if (roll < 0.54 && s.lastActivityKind !== "camera") this.goTo("camera", "camera", now, seconds(18, 30));
    else if (roll < 0.66) this.goTo("stroll", this.random() < 0.5 ? "rug" : "open", now, seconds(12, 25));
    else if (roll < 0.76) this.goTo("cat", "cat", now, seconds(20, 40));
    else if (roll < 0.85) this.goTo("play", "rug", now, seconds(20, 40));
    else if (roll < 0.93 && s.fullness < 78) this.goTo("cooking", "kitchen", now, seconds(25, 40));
    else if (roll < 0.97) this.goTo("stretch", "open", now, seconds(12, 20));
    else this.goTo("stroll", "rug", now, seconds(12, 25));
  }

  private advance(now: number): void {
    const s = this.state;
    if (s.dormant) return; // parked asleep: no simulation while absent
    if (now <= s.updatedAt) return;
    let cursor = s.updatedAt;
    // Step the simulation so long unwatched gaps still live a coherent life
    // (sleep at night, wake in the morning) instead of teleporting.
    for (let guard = 0; guard < 60_000 && cursor < now; guard += 1) {
      const travelling = s.path.length > 0 && !s.sleeping;
      const stepSeconds = Math.min(
        (now - cursor) / 1000,
        travelling ? 0.25 : s.sleeping ? 60 : 2,
      );
      cursor += stepSeconds * 1000;
      this.step(cursor, stepSeconds);
    }
    s.updatedAt = now;
  }

  private step(now: number, dt: number): void {
    const s = this.state;
    const hours = dt / 3600;
    s.fullness = clampGauge(s.fullness - hours * 5);
    s.mood = clampGauge(s.mood - hours * 2);
    s.energy = clampGauge(s.energy + (s.sleeping ? hours * 30 : -hours * 4));

    if (s.sleeping) {
      s.vx = 0;
      s.vz = 0;
      const hour = parisHourAt(now);
      const morning = hour >= 7 && hour < 23;
      if (now >= s.activityUntil && (morning ? s.energy >= 60 : s.energy >= 99)) {
        s.sleeping = false;
        s.activity = "waking";
        s.activityUntil = now + 4_000;
        s.faceHeading = 0;
      }
      return;
    }

    if (now < s.pausedUntil) {
      s.vx = 0;
      s.vz = 0;
      return;
    }

    // Walk toward the next waypoint strictly along the facing
    // direction, with acceleration/deceleration ramps. Moving toward
    // the waypoint while still turning (the old code) made the body
    // slide sideways relative to the legs: the surfing look. Reported
    // velocity is the real velocity, so client extrapolation matches.
    if (s.path.length > 0) {
      const waypoint = s.path[0]!;
      const dx = waypoint.x - s.x;
      const dz = waypoint.z - s.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.045) {
        s.path.shift();
        s.speed = 0;
        s.vx = 0;
        s.vz = 0;
        if (s.path.length === 0) this.arrive(now);
        return;
      }
      const desired = Math.atan2(dx, dz);
      const turn = clamp(angleDelta(desired, s.heading), -TURN_RATE * dt, TURN_RATE * dt);
      s.heading += turn;
      const alignment = Math.cos(angleDelta(desired, s.heading));
      const desiredSpeed = alignment < 0.35
        ? 0
        : STROLL_SPEED * alignment * clamp(dist / 0.22, 0.3, 1);
      const accel = 0.4; // heights/s^2: gentle start and stop
      s.speed += clamp(desiredSpeed - s.speed, -accel * dt, accel * dt);
      const travel = Math.min(dist, s.speed * dt);
      s.x += Math.sin(s.heading) * travel;
      s.z += Math.cos(s.heading) * travel;
      s.vx = Math.sin(s.heading) * s.speed;
      s.vz = Math.cos(s.heading) * s.speed;
      return;
    }
    s.speed = 0;
    s.vx = 0;
    s.vz = 0;

    // Settled at the activity spot: face the right way, live the activity.
    if (s.faceHeading !== null) {
      const turn = clamp(angleDelta(s.faceHeading, s.heading), -TURN_RATE * dt, TURN_RATE * dt);
      s.heading += turn;
    }
    switch (s.activity) {
      case "snack":
        s.fullness = clampGauge(s.fullness + dt * 0.9);
        s.mood = clampGauge(s.mood + dt * 0.08);
        break;
      case "desk":
        s.mood = clampGauge(s.mood + dt * 0.05);
        break;
      case "gaming":
        s.mood = clampGauge(s.mood + dt * 0.16);
        s.energy = clampGauge(s.energy - dt * 0.03);
        break;
      case "cooking":
        s.fullness = clampGauge(s.fullness + dt * 0.75);
        s.mood = clampGauge(s.mood + dt * 0.1);
        break;
      case "cat":
        s.mood = clampGauge(s.mood + dt * 0.2);
        s.energy = clampGauge(s.energy + dt * 0.02);
        break;
      case "window":
        s.mood = clampGauge(s.mood + dt * 0.09);
        break;
      case "camera":
        // Saying hi to the viewers cheers him up.
        s.mood = clampGauge(s.mood + dt * 0.14);
        break;
      case "play":
        s.mood = clampGauge(s.mood + dt * 0.22);
        s.energy = clampGauge(s.energy - dt * 0.1);
        s.fullness = clampGauge(s.fullness - dt * 0.04);
        break;
      case "stretch":
        s.energy = clampGauge(s.energy + dt * 0.06);
        s.mood = clampGauge(s.mood + dt * 0.06);
        break;
      default:
        break;
    }

    if (now >= s.activityUntil) {
      if (s.activity === "bed") {
        s.sleeping = true;
        s.activity = "sleeping";
        // Sleep at least a while; morning/energy rules above wake him.
        s.activityUntil = now + (s.pendingSleepMs ?? 20 * 60_000);
        s.pendingSleepMs = undefined;
      } else if (s.activity === "waking" && s.returnToBedAfterWaking) {
        s.returnToBedAfterWaking = false;
        this.goTo("bed", "bed", now, 15_000);
        const hour = parisHourAt(now);
        const untilMorningMs = Math.max(20 * 60_000, ((7 - hour + 24) % 24) * 3_600_000);
        s.pendingSleepMs = untilMorningMs;
      } else {
        this.chooseActivity(now);
      }
    }
  }

  private arrive(now: number): void {
    const s = this.state;
    s.activityUntil = now + (s.pendingDurationMs ?? 15_000);
    s.pendingDurationMs = undefined;
    if (s.activity === "bed") {
      // A short settle, then he actually sleeps (handled in step()).
      s.activityUntil = now + 2_500;
    }
  }

  private toPublic(now: number): SharedCompanionState {
    const s = this.state;
    const travelling = s.path.length > 0 && !s.sleeping;
    const thought: [string, string] = !s.sleeping && now < s.reactionUntil && s.reactionFr
      ? [s.reactionFr, s.reactionEn]
      : s.sleeping && now < s.disturbedUntil
      ? ["Mmm… ne me dérange pas, je dors…", "Mmm… please don't disturb me, I'm sleeping…"]
      : !s.sleeping && now < s.grumpyUntil
        ? ["Grr… je suis réveillé, mais je suis pas content…", "Grr… I'm up, but I'm not happy about it…"]
        : THOUGHTS[s.activity][travelling ? "travelling" : "doing"];
    return {
      fullness: Math.round(s.fullness),
      mood: Math.round(s.mood),
      energy: Math.round(s.energy),
      sleeping: s.sleeping,
      position: {
        x: Math.round(s.x * 1000) / 1000,
        z: Math.round(s.z * 1000) / 1000,
        heading: Math.round(s.heading * 1000) / 1000,
        moving: travelling && now >= s.pausedUntil,
        vx: Math.round(s.vx * 1000) / 1000,
        vz: Math.round(s.vz * 1000) / 1000,
        waypoint: travelling
          ? { x: Math.round(s.path[0]!.x * 1000) / 1000, z: Math.round(s.path[0]!.z * 1000) / 1000 }
          : null,
      },
      activity: {
        kind: s.activity,
        travelling,
        thoughtFr: thought[0],
        thoughtEn: thought[1],
        until: s.activityUntil,
      },
      lastAction: s.lastAction,
      journal: s.journal,
      chat: s.chat,
      gifts: { ...s.gifts },
      giftDay: s.giftDay,
      dormant: s.dormant,
      dormantSince: s.dormantSince,
      lastPresenceAt: s.lastPresenceAt,
      seq: s.seq,
      updatedAt: s.updatedAt,
      serverNow: now,
    };
  }
}


export function isCompanionActionKind(value: unknown): value is CompanionActionKind {
  return value === "feed" || value === "pet" || value === "play"
    || value === "compliment" || value === "sleep" || value === "wake" || value === "move"
    || value === "gift" || value === "chat";
}
