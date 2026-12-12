// ── Shared companion state (one Maxime for every /live visitor) ─────────────
// Gauges, sleep, position, current activity and the last interaction live on
// the server so everyone sees the same companion living the same life.
// He is autonomous: he decides what to do from the time of day (Europe/Paris)
// and his gauges — stroll, window, desk, snack, play, stretch, bed — and
// visitor interactions politely interrupt whatever he was doing.
// Deliberately simple: one in-memory state, advanced lazily on each
// read/action, optionally persisted as a single Mongo document.

export type CompanionActionKind =
  | "feed" | "pet" | "play" | "compliment" | "sleep" | "wake" | "move";

export type CompanionActivityKind =
  | "idle" | "stroll" | "window" | "desk" | "snack" | "play" | "stretch"
  | "bed" | "sleeping" | "waking";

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
  /** Client-generated id, echoed so the actor does not react twice. */
  id: string;
  at: number;
  seq: number;
}

export interface SharedCompanionState {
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
  wakeCooldownUntil: number;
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
  desk: { x: 1.22, z: -0.12, face: Math.PI },
  window: { x: 0.6, z: -0.38, face: Math.PI },
  rug: { x: 0.88, z: 0.34, face: 0 },
  bed: { x: -1.05, z: 0.02, face: Math.PI },
  open: { x: 0.85, z: 0.02, face: 0 },
};
const LANE_Z = 0.08;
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

const THOUGHTS: Record<CompanionActivityKind, { travelling: [string, string]; doing: [string, string] }> = {
  idle: { travelling: ["Je me promène un peu…", "Just wandering a bit…"], doing: ["Je profite du calme.", "Enjoying the quiet."] },
  stroll: { travelling: ["Petite promenade dans la chambre.", "A little stroll around the room."], doing: ["Ça fait du bien de bouger.", "Feels good to move."] },
  window: { travelling: ["Je vais regarder par la fenêtre.", "Going to look out the window."], doing: ["Le ciel est joli ce soir…", "The sky looks lovely…"] },
  desk: { travelling: ["Je vais à mon bureau.", "Heading to my desk."], doing: ["Je bricole sur mon ordinateur.", "Tinkering on my computer."] },
  snack: { travelling: ["J’ai un petit creux, je vais grignoter.", "A bit peckish, time for a snack."], doing: ["Miam, un petit en-cas.", "Yum, a little snack."] },
  play: { travelling: ["Envie de jouer un peu !", "I feel like playing!"], doing: ["On s’amuse bien ici !", "Having fun here!"] },
  stretch: { travelling: ["Je vais m’étirer un peu.", "Going to stretch a little."], doing: ["Aaah, ça détend.", "Aaah, that feels good."] },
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
    const sleeping = Boolean(restored?.sleeping);
    this.state = {
      fullness: clampGauge(restored?.fullness ?? 70),
      mood: clampGauge(restored?.mood ?? 75),
      energy: clampGauge(restored?.energy ?? 80),
      sleeping,
      x: sleeping ? SPOTS.bed!.x : clamp(Number(restored?.position?.x ?? SPOTS.desk!.x), -1.2, 1.6),
      z: sleeping ? SPOTS.bed!.z : clamp(Number(restored?.position?.z ?? SPOTS.desk!.z), -0.5, 0.55),
      heading: Number(restored?.position?.heading ?? 0),
      speed: 0,
      vx: 0,
      vz: 0,
      path: [],
      activity: sleeping ? "sleeping" : "idle",
      activityUntil: now + 4_000,
      faceHeading: null,
      pausedUntil: 0,
      wakeCooldownUntil: 0,
      lastAction: restored?.lastAction ?? null,
      seq: Number(restored?.seq ?? 0),
      updatedAt: Number(restored?.updatedAt ?? now),
    };
  }

  /** Advance his autonomous life to `now`, then snapshot. */
  snapshot(now = Date.now()): SharedCompanionState {
    this.advance(now);
    return this.toPublic(now);
  }

  act(
    kind: CompanionActionKind,
    input: { food?: string; xRatio?: number; yRatio?: number; id?: string } = {},
    now = Date.now(),
  ): SharedCompanionState {
    this.advance(now);
    const s = this.state;
    const wasSleeping = s.sleeping;
    // A visitor interaction politely interrupts his current activity.
    if (kind !== "move") {
      s.path = [];
      s.vx = 0;
      s.vz = 0;
      s.activity = "idle";
      s.activityUntil = now + 6_000;
    }
    switch (kind) {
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
    s.seq += 1;
    s.lastAction = {
      kind,
      ...(kind === "feed" ? { food: FOODS[input.food ?? ""] ? input.food : "apple" } : {}),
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
      { minX: 0.6, maxX: 1.2, minZ: -0.82, maxZ: -0.22 },
      { minX: -2.2, maxX: -0.8, minZ: -0.95, maxZ: -0.15 },
      { minX: 1.85, maxX: 2.75, minZ: -0.95, maxZ: -0.2 },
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
    const spot = SPOTS[spotName]!;
    s.activity = kind;
    s.faceHeading = spot.face;
    s.path = Math.hypot(spot.x - s.x, spot.z - s.z) < 0.05 ? [] : this.planPath(spot);
    // The activity clock starts on arrival; until then this is a deadline.
    s.activityUntil = now + durationMs + 30_000;
    s.pendingDurationMs = durationMs;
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
      this.goTo("snack", "desk", now, seconds(18, 30));
      return;
    }
    if (s.mood < 40) {
      if (this.random() < 0.5) this.goTo("play", "rug", now, seconds(20, 35));
      else this.goTo("window", "window", now, seconds(20, 35));
      return;
    }
    const roll = this.random();
    if (roll < 0.24) this.goTo("desk", "desk", now, seconds(35, 70));
    else if (roll < 0.44) this.goTo("window", "window", now, seconds(25, 50));
    else if (roll < 0.62) this.goTo("stroll", this.random() < 0.5 ? "rug" : "open", now, seconds(12, 25));
    else if (roll < 0.78) this.goTo("play", "rug", now, seconds(20, 40));
    else if (roll < 0.9 && s.fullness < 72) this.goTo("snack", "desk", now, seconds(15, 25));
    else this.goTo("stretch", "open", now, seconds(12, 20));
  }

  private advance(now: number): void {
    const s = this.state;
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
      case "window":
        s.mood = clampGauge(s.mood + dt * 0.09);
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
    const thought = THOUGHTS[s.activity][travelling ? "travelling" : "doing"];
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
      seq: s.seq,
      updatedAt: s.updatedAt,
      serverNow: now,
    };
  }
}


export function isCompanionActionKind(value: unknown): value is CompanionActionKind {
  return value === "feed" || value === "pet" || value === "play"
    || value === "compliment" || value === "sleep" || value === "wake" || value === "move";
}
