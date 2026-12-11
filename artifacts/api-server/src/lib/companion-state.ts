// ── Shared companion state (one Maxime for every /live visitor) ─────────────
// Gauges, sleep, position and the last interaction live on the server so
// everyone sees the same companion at the same time, instead of a private
// copy per device. Deliberately simple: one in-memory state, advanced
// lazily on each read/action (decay + stroll simulation), optionally
// persisted as a single Mongo document. No accounts, no personal data.

export type CompanionActionKind =
  | "feed" | "pet" | "play" | "compliment" | "sleep" | "wake" | "move";

export interface CompanionPosition {
  /** Room coordinates in avatar-height units, matching the 3D scene. */
  x: number;
  z: number;
  heading: number;
  moving: boolean;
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
  path: { x: number; z: number }[];
  idleUntil: number;
  pausedUntil: number;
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

// Points of interest in avatar-height units, mirroring the 3D room layout
// (desk, window, rug, bed approach, open floor).
const POIS = [
  { x: 1.22, z: -0.12 },
  { x: 0.6, z: -0.38 },
  { x: 0.88, z: 0.34 },
  { x: 0.4, z: -0.13 },
  { x: 0.85, z: 0.02 },
];
const LANE_Z = 0.08;
const STROLL_SPEED = 0.3; // avatar heights per second, matches the client walk
const clampGauge = (value: number) => Math.max(0, Math.min(100, Math.round(value)));
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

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
    this.state = {
      fullness: clampGauge(restored?.fullness ?? 70),
      mood: clampGauge(restored?.mood ?? 75),
      energy: clampGauge(restored?.energy ?? 80),
      sleeping: Boolean(restored?.sleeping),
      x: clamp(Number(restored?.position?.x ?? POIS[0]!.x), -0.2, 1.6),
      z: clamp(Number(restored?.position?.z ?? POIS[0]!.z), -0.5, 0.55),
      heading: Number(restored?.position?.heading ?? 0),
      path: [],
      idleUntil: now + 4_000,
      pausedUntil: 0,
      lastAction: restored?.lastAction ?? null,
      seq: Number(restored?.seq ?? 0),
      updatedAt: Number(restored?.updatedAt ?? now),
    };
  }

  /** Advance decay + stroll simulation to `now`, then snapshot. */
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
        s.sleeping = true;
        s.path = [];
        break;
      case "wake":
        s.sleeping = false;
        s.idleUntil = now + 3_000;
        break;
      case "move": {
        if (!s.sleeping) {
          // Same mapping the client used for tap-to-move, in room units.
          const target = {
            x: clamp(0.85 + clamp(Number(input.xRatio ?? 0), -1, 1) * 0.5, 0.38, 1.22),
            z: clamp(0.5 - clamp(Number(input.yRatio ?? 0.8), 0, 1) * 0.55, -0.14, 0.42),
          };
          s.path = this.planPath(target);
          s.idleUntil = 0;
        }
        break;
      }
    }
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
    // Furniture sits at z < -0.2; detour via the open front lane whenever
    // either endpoint is behind it, exactly like the client used to.
    if (s.z < -0.18 || target.z < -0.18) {
      return [{ x: s.x, z: LANE_Z }, { x: target.x, z: LANE_Z }, target];
    }
    return [target];
  }

  private advance(now: number): void {
    const s = this.state;
    const elapsedMs = Math.max(0, now - s.updatedAt);
    if (elapsedMs === 0) return;
    const hours = elapsedMs / 3_600_000;
    s.fullness = clampGauge(s.fullness - hours * 4);
    s.mood = clampGauge(s.mood - hours * 2);
    s.energy = clampGauge(s.energy + (s.sleeping ? hours * 18 : -hours * 3));

    // Stroll simulation, stepped so long gaps (nobody watching) still end
    // in a sensible spot instead of teleporting across the room.
    let remaining = Math.min(elapsedMs / 1000, 120);
    let cursor = now - remaining * 1000;
    while (remaining > 0) {
      const stepSeconds = Math.min(remaining, 0.5);
      remaining -= stepSeconds;
      cursor += stepSeconds * 1000;
      if (s.sleeping || cursor < s.pausedUntil) continue;
      if (s.path.length === 0) {
        if (cursor < s.idleUntil) continue;
        const far = POIS.filter((poi) => Math.hypot(poi.x - s.x, poi.z - s.z) > 0.35);
        const target = far[Math.floor(this.random() * far.length)] ?? POIS[2]!;
        s.path = this.planPath(target);
      }
      const waypoint = s.path[0]!;
      const dx = waypoint.x - s.x;
      const dz = waypoint.z - s.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.03) {
        s.path.shift();
        if (s.path.length === 0) s.idleUntil = cursor + 7_000 + this.random() * 8_000;
        continue;
      }
      s.heading = Math.atan2(dx, dz);
      const travel = Math.min(dist, STROLL_SPEED * stepSeconds);
      s.x += (dx / dist) * travel;
      s.z += (dz / dist) * travel;
    }
    s.updatedAt = now;
  }

  private toPublic(now: number): SharedCompanionState {
    const s = this.state;
    return {
      fullness: s.fullness,
      mood: s.mood,
      energy: s.energy,
      sleeping: s.sleeping,
      position: {
        x: Math.round(s.x * 1000) / 1000,
        z: Math.round(s.z * 1000) / 1000,
        heading: Math.round(s.heading * 1000) / 1000,
        moving: !s.sleeping && s.path.length > 0 && now >= s.pausedUntil,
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
