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
