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
  // Peek without presence (01:00 Paris): parked dormant asleep in bed.
  const later = companion.snapshot(3_600_000, { present: false });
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

test("autonomy: a hungry companion cooks himself a snack", () => {
  const companion = new SharedCompanion({
    now: NOON_PARIS,
    random: () => 0.5,
    restored: { energy: 90, fullness: 25, mood: 80 },
  });
  const seen = companion.snapshot(NOON_PARIS + 10_000);
  assert.equal(seen.activity.kind, "cooking");
  const later = companion.snapshot(NOON_PARIS + 90_000);
  assert.ok(later.fullness > 25, `cooking raised fullness to ${later.fullness}`);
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
    { minX: 1.3, maxX: 1.78, minZ: -0.4, maxZ: 0.06 },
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
      assert.ok(seen.position.z >= -0.5 && seen.position.z <= 0.85);
    }
  }
});

test("autonomy: he sometimes walks up to the camera to say hi, then leaves", () => {
  // Roll 0.44 lands in the camera slice of the rotation.
  let calls = 0;
  const companion = new SharedCompanion({
    now: NOON_PARIS,
    random: () => { calls += 1; return calls === 1 ? 0.44 : 0.99; },
    restored: { energy: 90, fullness: 80, mood: 80 },
  });
  let seen = companion.snapshot(NOON_PARIS + 8_000);
  assert.equal(seen.activity.kind, "camera");
  // He arrives close to the viewers, facing the camera (heading 0).
  seen = companion.snapshot(NOON_PARIS + 30_000);
  assert.equal(seen.activity.kind, "camera");
  assert.equal(seen.activity.travelling, false);
  assert.ok(Math.abs(seen.position.x - 0.35) < 0.06, `x=${seen.position.x}`);
  assert.ok(Math.abs(seen.position.z - 0.78) < 0.06, `z=${seen.position.z}`);
  assert.ok(Math.abs(Math.sin(seen.position.heading)) < 0.2, "facing the camera");
  assert.match(seen.activity.thoughtFr, /Coucou/);
  // The visit ends: he goes back to living his life, never twice in a row.
  seen = companion.snapshot(NOON_PARIS + 180_000);
  assert.notEqual(seen.activity.kind, "camera");
});

test("autonomy: camera visits happen in a long life but stay occasional", () => {
  let calls = 0;
  const companion = new SharedCompanion({
    now: NOON_PARIS,
    random: () => { calls += 1; return (calls * 0.6180339887) % 1; },
    restored: { energy: 95, fullness: 85, mood: 85 },
  });
  let cameraSeconds = 0;
  let previousKind = "";
  for (let seconds = 0; seconds <= 3600; seconds += 5) {
    const seen = companion.snapshot(NOON_PARIS + seconds * 1000);
    if (seen.activity.kind === "camera" && !seen.activity.travelling) cameraSeconds += 5;
    if (seen.activity.kind === "camera" && previousKind !== "camera") {
      assert.notEqual(previousKind, "camera");
    }
    previousKind = seen.activity.kind;
  }
  assert.ok(cameraSeconds > 0, "he visited the camera at least once in an hour");
  assert.ok(cameraSeconds < 600, `visits stay occasional, ${cameraSeconds}s at camera`);
});

test("presence: daytime absence does not park him asleep", () => {
  const companion = new SharedCompanion({
    now: NOON_PARIS, random: () => 0.5,
    restored: { energy: 90, fullness: 80, mood: 80 },
  });
  companion.snapshot(NOON_PARIS);
  // Nobody watching for 2 daytime hours: he lived his life, not dormant.
  const peeked = companion.snapshot(NOON_PARIS + 2 * 3_600_000, { present: false });
  assert.notEqual(peeked.dormant, true);
  const returned = companion.snapshot(NOON_PARIS + 2 * 3_600_000 + 60_000);
  assert.notEqual(returned.dormant, true);
});

test("presence: night absence parks him dormant in bed, frozen and cheap", () => {
  const lateNight = Date.UTC(2026, 11, 11, 22, 30, 0); // 23:30 Paris
  const companion = new SharedCompanion({
    now: lateNight, random: () => 0.5,
    restored: { energy: 70, fullness: 80, mood: 80 },
  });
  companion.snapshot(lateNight);
  const dormant = companion.snapshot(lateNight + 10 * 60_000, { present: false });
  assert.equal(dormant.dormant, true);
  assert.equal(dormant.sleeping, true);
  assert.equal(dormant.activity.kind, "sleeping");
  assert.ok(Math.abs(dormant.position.x + 1.05) < 0.05, "asleep in his bed");
  // Hours later, still nobody: identical frozen snapshot, no simulation.
  const frozen = companion.snapshot(lateNight + 3 * 3_600_000, { present: false });
  assert.equal(frozen.dormant, true);
  assert.equal(frozen.energy, dormant.energy);
  assert.equal(frozen.fullness, dormant.fullness);
  assert.equal(frozen.updatedAt, dormant.updatedAt);
});

test("presence: a night visitor does not wake him; Réveiller does", () => {
  const lateNight = Date.UTC(2026, 11, 11, 22, 30, 0); // 23:30 Paris
  const companion = new SharedCompanion({
    now: lateNight, random: () => 0.5,
    restored: { energy: 60, fullness: 80, mood: 80 },
  });
  companion.snapshot(lateNight);
  companion.snapshot(lateNight + 10 * 60_000, { present: false });
  // Visitor arrives at 01:30 Paris: sleep hours, he stays in bed.
  const arrival = companion.snapshot(lateNight + 2 * 3_600_000);
  assert.equal(arrival.sleeping, true);
  assert.equal(arrival.activity.kind, "sleeping");
  // Polling repeatedly still does not wake him.
  const still = companion.snapshot(lateNight + 2 * 3_600_000 + 120_000);
  assert.equal(still.sleeping, true);
  // The Réveiller button wakes him cleanly, energy restored.
  const woken = companion.act("wake", { id: "v" }, lateNight + 2 * 3_600_000 + 180_000);
  assert.equal(woken.sleeping, false);
  assert.ok(woken.energy > 90, `energy restored to ${woken.energy}`);
});

test("presence: disturbing him at night keeps him in bed, insisting gets him up grumpy", () => {
  const lateNight = Date.UTC(2026, 11, 11, 22, 30, 0); // 23:30 Paris
  const companion = new SharedCompanion({
    now: lateNight, random: () => 0.5,
    restored: { energy: 60, fullness: 80, mood: 80 },
  });
  companion.snapshot(lateNight);
  companion.snapshot(lateNight + 10 * 60_000, { present: false });
  const t = lateNight + 2 * 3_600_000; // 01:30 Paris, dormant
  // Talking to him: stays in bed, weakly asks not to be disturbed.
  assert.equal(companion.disturb(t), "disturbed");
  const first = companion.snapshot(t + 1_000);
  assert.equal(first.sleeping, true);
  assert.match(first.activity.thoughtFr, /ne me dérange pas/);
  assert.equal(companion.disturb(t + 30_000), "disturbed");
  assert.equal(companion.snapshot(t + 31_000).sleeping, true);
  // Third time: out of bed, grumpy at first.
  assert.equal(companion.disturb(t + 60_000), "forced");
  const forced = companion.snapshot(t + 61_000);
  assert.equal(forced.sleeping, false);
  assert.match(forced.activity.thoughtFr, /pas content/);
  // Then he calms down: grumpy thought gone a few minutes later.
  const calmed = companion.snapshot(t + 61_000 + 3 * 60_000);
  assert.doesNotMatch(calmed.activity.thoughtFr, /pas content/);
  // Interactions at night while asleep disturb instead of waking.
  const night2 = new SharedCompanion({
    now: lateNight, random: () => 0.5,
    restored: { energy: 60, fullness: 80, mood: 80, sleeping: true },
  });
  const poked = night2.act("feed", { food: "cake", id: "v" }, lateNight + 60_000);
  assert.equal(poked.sleeping, true);
  assert.match(poked.activity.thoughtFr, /ne me dérange pas/);
});

test("presence: very long daytime absence parks him, return wakes and lives", () => {
  const companion = new SharedCompanion({
    now: NOON_PARIS, random: () => 0.5,
    restored: { energy: 50, fullness: 80, mood: 80 },
  });
  companion.snapshot(NOON_PARIS);
  // 7h away (19:00 Paris, still daytime): long-absence dormancy.
  const dormant = companion.snapshot(NOON_PARIS + 7 * 3_600_000, { present: false });
  assert.equal(dormant.dormant, true);
  assert.equal(dormant.sleeping, true);
  const arrival = companion.snapshot(NOON_PARIS + 7 * 3_600_000 + 60_000);
  assert.equal(arrival.sleeping, false);
  assert.equal(arrival.activity.kind, "waking");
  assert.ok(arrival.energy > 90);
  // By day he gets up and resumes his life instead of re-sleeping.
  const later = companion.snapshot(NOON_PARIS + 7 * 3_600_000 + 240_000);
  assert.equal(later.sleeping, false);
  assert.notEqual(later.activity.kind, "bed");
});

test("presence: interacting counts as a visitor", () => {
  const lateNight = Date.UTC(2026, 11, 11, 22, 30, 0); // 23:30 Paris
  const companion = new SharedCompanion({
    now: lateNight, random: () => 0.5,
    restored: { energy: 90, fullness: 80, mood: 80 },
  });
  companion.snapshot(lateNight);
  // An interaction 7 minutes later resets the absence clock.
  companion.act("pet", { id: "v" }, lateNight + 7 * 60_000);
  const peeked = companion.snapshot(lateNight + 14 * 60_000, { present: false });
  assert.notEqual(peeked.dormant, true);
  // 9 minutes after the interaction, at night, he parks dormant.
  const dormant = companion.snapshot(lateNight + 16 * 60_000, { present: false });
  assert.equal(dormant.dormant, true);
});

test("visitor chat is shared, sanitized, and he reacts in his bubble", () => {
  const noonParis = Date.UTC(2026, 11, 12, 11, 0);
  const companion = new SharedCompanion({ now: noonParis, random: () => 0 });
  const after = companion.act("chat", {
    name: "Luna<script>", text: "Salut Maxime ! https://spam.example <b>cool</b>", id: "chat-1",
  }, noonParis + 1_000);
  assert.equal(after.chat?.length, 1);
  assert.equal(after.chat?.[0]?.name, "Lunascript");
  assert.ok(!after.chat?.[0]?.text.includes("http"), "links stripped");
  assert.ok(!after.chat?.[0]?.text.includes("<"), "markup stripped");
  assert.match(after.activity.thoughtFr, /Je te lis, Lunascript/);
  const seenByOther = companion.snapshot(noonParis + 2_000);
  assert.equal(seenByOther.chat?.[0]?.text, after.chat?.[0]?.text);
});

test("virtual gifts count for the day and he thanks the giver", () => {
  const noonParis = Date.UTC(2026, 11, 12, 11, 0);
  const companion = new SharedCompanion({ now: noonParis, random: () => 0 });
  companion.act("gift", { gift: "heart", name: "Kev", id: "g1" }, noonParis + 1_000);
  const after = companion.act("gift", { gift: "cookie", name: "Kev", id: "g2" }, noonParis + 2_000);
  assert.equal(after.gifts?.heart, 1);
  assert.equal(after.gifts?.cookie, 1);
  assert.equal(after.lastAction?.gift, "cookie");
  assert.match(after.activity.thoughtFr, /Kev m’a offert un cookie, merci/);
});

test("autonomous life includes gaming, cooking and the plush cat", () => {
  const noonParis = Date.UTC(2026, 11, 12, 11, 0);
  const kinds = new Set<string>();
  for (const roll of [0.22, 0.7, 0.9]) {
    const companion = new SharedCompanion({
      now: noonParis,
      random: () => roll,
      restored: { fullness: roll === 0.9 ? 20 : 80, mood: 80, energy: 90 },
    });
    // Idle settles, then he chooses an activity and walks to its spot.
    const later = companion.snapshot(noonParis + 55_000);
    kinds.add(later.activity.kind);
  }
  assert.ok(kinds.has("gaming"), `expected gaming, got ${[...kinds]}`);
  assert.ok(kinds.has("cat"), `expected cat, got ${[...kinds]}`);
  assert.ok(kinds.has("cooking"), `expected cooking, got ${[...kinds]}`);
});
