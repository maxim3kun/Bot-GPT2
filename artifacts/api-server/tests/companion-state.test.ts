import assert from "node:assert/strict";
import test from "node:test";
import { SharedCompanion } from "../src/lib/companion-state.js";

test("one shared state: actions from one visitor are visible to everyone", () => {
  const companion = new SharedCompanion({ now: 1_000_000, random: () => 0 });
  const before = companion.snapshot(1_000_000);
  const afterFeed = companion.act("feed", { food: "soup", id: "visitor-a" }, 1_001_000);
  assert.ok(afterFeed.fullness > before.fullness);
  assert.equal(afterFeed.lastAction?.kind, "feed");
  assert.equal(afterFeed.lastAction?.food, "soup");
  assert.equal(afterFeed.lastAction?.id, "visitor-a");
  // Another visitor polling later sees the same gauges and last action.
  const seenByOther = companion.snapshot(1_002_000);
  assert.equal(seenByOther.fullness, afterFeed.fullness);
  assert.equal(seenByOther.seq, afterFeed.seq);
});

test("gauges decay gently and sleep restores energy", () => {
  const companion = new SharedCompanion({ now: 0, random: () => 0 });
  companion.act("sleep", {}, 0);
  const later = companion.snapshot(3_600_000);
  assert.equal(later.sleeping, true);
  assert.ok(later.energy > 80, "sleeping restores energy");
  assert.ok(later.fullness < 70, "fullness decays");
  assert.equal(later.position.moving, false);
});

test("stroll simulation moves the shared position over time", () => {
  const companion = new SharedCompanion({ now: 0, random: () => 0.5 });
  const start = companion.snapshot(0);
  const later = companion.snapshot(30_000);
  const moved = Math.hypot(
    later.position.x - start.position.x,
    later.position.z - start.position.z,
  );
  assert.ok(moved > 0.05, `expected a stroll, moved ${moved}`);
});

test("tap-to-move sets a shared target inside the room", () => {
  const companion = new SharedCompanion({ now: 0, random: () => 0 });
  companion.act("move", { xRatio: -1, yRatio: 0.7 }, 0);
  const later = companion.snapshot(6_000);
  assert.ok(later.position.x < 0.6, "he walked toward the tapped side");
  assert.ok(later.position.z >= -0.5 && later.position.z <= 0.55);
});

test("restored state survives a restart", () => {
  const first = new SharedCompanion({ now: 0, random: () => 0 });
  const saved = first.act("compliment", { id: "x" }, 1_000);
  const restored = new SharedCompanion({ now: 2_000, restored: saved, random: () => 0 });
  const snapshot = restored.snapshot(2_000);
  assert.equal(snapshot.mood, saved.mood);
  assert.equal(snapshot.seq, saved.seq);
  assert.equal(snapshot.position.x, saved.position.x);
});

// 2026-12-11 12:00 in Paris (11:00 UTC), a plain daytime moment.
const NOON_PARIS = Date.UTC(2026, 11, 11, 11, 0, 0);

test("autonomy: a tired companion takes himself to bed and sleeps", () => {
  const companion = new SharedCompanion({
    now: NOON_PARIS,
    random: () => 0.5,
    restored: { energy: 20, fullness: 80, mood: 80 },
  });
  let seen = companion.snapshot(NOON_PARIS + 10_000);
  assert.equal(seen.activity.kind, "bed");
  seen = companion.snapshot(NOON_PARIS + 120_000);
  assert.equal(seen.sleeping, true);
  assert.equal(seen.activity.kind, "sleeping");
  assert.ok(Math.abs(seen.position.x + 1.05) < 0.1, "he is at the bed");
});

test("autonomy: a hungry companion gets himself a snack", () => {
  const companion = new SharedCompanion({
    now: NOON_PARIS,
    random: () => 0.5,
    restored: { energy: 90, fullness: 25, mood: 80 },
  });
  const seen = companion.snapshot(NOON_PARIS + 10_000);
  assert.equal(seen.activity.kind, "snack");
  const later = companion.snapshot(NOON_PARIS + 90_000);
  assert.ok(later.fullness > 25, `snack raised fullness to ${later.fullness}`);
});

test("autonomy: at night he goes to sleep on his own", () => {
  const lateNight = Date.UTC(2026, 11, 11, 23, 30, 0); // 00:30 Paris
  const companion = new SharedCompanion({
    now: lateNight,
    random: () => 0.5,
    restored: { energy: 60, fullness: 80, mood: 80 },
  });
  const seen = companion.snapshot(lateNight + 180_000);
  assert.equal(seen.sleeping, true);
});

test("autonomy: visitor interaction interrupts his activity politely", () => {
  const companion = new SharedCompanion({
    now: NOON_PARIS,
    random: () => 0.1,
    restored: { energy: 90, fullness: 80, mood: 80 },
  });
  companion.snapshot(NOON_PARIS + 10_000);
  const after = companion.act("pet", { id: "v" }, NOON_PARIS + 12_000);
  assert.equal(after.activity.kind, "idle");
  assert.equal(after.position.moving, false);
  // And he resumes living his life afterwards.
  const later = companion.snapshot(NOON_PARIS + 180_000);
  assert.notEqual(later.activity.kind, "idle");
});

test("autonomy: velocity always points where he faces, never backwards", () => {
  const companion = new SharedCompanion({
    now: NOON_PARIS,
    random: () => 0.42,
    restored: { energy: 90, fullness: 80, mood: 80 },
  });
  let previous = companion.snapshot(NOON_PARIS);
  for (let seconds = 1; seconds <= 240; seconds += 1) {
    const seen = companion.snapshot(NOON_PARIS + seconds * 1000);
    const speed = Math.hypot(seen.position.vx, seen.position.vz);
    if (speed > 0.01) {
      const facingDot = (seen.position.vx * Math.sin(seen.position.heading)
        + seen.position.vz * Math.cos(seen.position.heading)) / speed;
      assert.ok(facingDot > 0.5, `velocity aligned with facing, dot=${facingDot}`);
    }
    // Position never jumps backwards against the previous heading.
    const dx = seen.position.x - previous.position.x;
    const dz = seen.position.z - previous.position.z;
    const back = dx * Math.sin(previous.position.heading) + dz * Math.cos(previous.position.heading);
    assert.ok(back > -0.02, `no backward step, back=${back}`);
    previous = seen;
  }
});

test("visitor sleep walks to the bed first, never sleeps mid-room", () => {
  const companion = new SharedCompanion({ now: NOON_PARIS, random: () => 0.5 });
  const asked = companion.act("sleep", {}, NOON_PARIS);
  assert.equal(asked.sleeping, false, "not asleep where he stood");
  assert.equal(asked.activity.kind, "bed");
  const later = companion.snapshot(NOON_PARIS + 120_000);
  assert.equal(later.sleeping, true);
  assert.ok(Math.abs(later.position.x + 1.05) < 0.05);
  assert.ok(Math.abs(later.position.z - 0.02) < 0.05);
});

test("autonomy never crosses desk, chair or bed over a long life", () => {
  const obstacles = [
    { minX: 0.9, maxX: 1.86, minZ: -0.78, maxZ: -0.26 },
    { minX: 0.6, maxX: 1.2, minZ: -0.82, maxZ: -0.22 },
    { minX: -2.2, maxX: -0.8, minZ: -0.95, maxZ: -0.15 },
    { minX: 1.85, maxX: 2.75, minZ: -0.95, maxZ: -0.2 },
  ];
  for (const seed of [0.05, 0.3, 0.55, 0.8]) {
    let calls = 0;
    const companion = new SharedCompanion({
      now: NOON_PARIS,
      random: () => { calls += 1; return (seed + calls * 0.37) % 1; },
      restored: { energy: 90, fullness: 80, mood: 80 },
    });
    for (let seconds = 0; seconds <= 1800; seconds += 1) {
      const seen = companion.snapshot(NOON_PARIS + seconds * 1000);
      for (const o of obstacles) {
        const inside = seen.position.x > o.minX && seen.position.x < o.maxX
          && seen.position.z > o.minZ && seen.position.z < o.maxZ;
        assert.equal(inside, false,
          `seed ${seed} t=${seconds} inside furniture at ${seen.position.x},${seen.position.z} (${seen.activity.kind})`);
      }
      assert.ok(seen.position.x >= -1.2 && seen.position.x <= 1.6);
      assert.ok(seen.position.z >= -0.5 && seen.position.z <= 0.55);
    }
  }
});
