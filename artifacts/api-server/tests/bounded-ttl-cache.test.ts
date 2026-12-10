import assert from "node:assert/strict";
import test from "node:test";
import { BoundedTtlCache } from "../src/lib/bounded-ttl-cache.js";

test("expired entries are dropped on read, not just ignored", () => {
  let now = 1_000;
  const cache = new BoundedTtlCache<string, number>(10, 500, () => now);
  cache.set("a", 1);
  now += 499;
  assert.equal(cache.get("a"), 1);
  now += 1;
  assert.equal(cache.get("a"), undefined);
  assert.equal(cache.size, 0);
});

test("size never exceeds the cap; oldest entries are evicted first", () => {
  const cache = new BoundedTtlCache<string, number>(3, 60_000);
  for (let i = 0; i < 100; i++) cache.set(`k${i}`, i);
  assert.equal(cache.size, 3);
  assert.equal(cache.get("k99"), 99);
  assert.equal(cache.get("k0"), undefined);
});

test("reads refresh recency so hot keys survive eviction", () => {
  const cache = new BoundedTtlCache<string, number>(2, 60_000);
  cache.set("hot", 1);
  cache.set("cold", 2);
  assert.equal(cache.get("hot"), 1);
  cache.set("new", 3);
  assert.equal(cache.get("hot"), 1);
  assert.equal(cache.get("cold"), undefined);
  assert.equal(cache.get("new"), 3);
});

test("expired entries are pruned before evicting live ones", () => {
  let now = 0;
  const cache = new BoundedTtlCache<string, number>(2, 100, () => now);
  cache.set("old", 1);
  now = 50;
  cache.set("live", 2);
  now = 120; // "old" expired at 100, "live" expires at 150
  cache.set("new", 3);
  assert.equal(cache.get("live"), 2);
  assert.equal(cache.get("new"), 3);
  assert.equal(cache.size, 2);
});

test("invalid bounds are rejected", () => {
  assert.throws(() => new BoundedTtlCache(0, 1000));
  assert.throws(() => new BoundedTtlCache(10, 0));
});
