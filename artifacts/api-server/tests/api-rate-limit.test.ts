import assert from "node:assert/strict";
import test from "node:test";
import {
  FixedWindowRateLimiter,
  apiRateLimitConfigFromEnv,
  createApiRateLimit,
} from "../src/middlewares/rate-limit.js";

function fakeExchange(path: string, ip = "203.0.113.7") {
  const result = { nextCalled: false, status: 0, body: undefined as unknown, headers: {} as Record<string, string> };
  const req = { path, ip, socket: {} } as never;
  const res = {
    setHeader(name: string, value: string) { result.headers[name] = value; },
    status(code: number) { result.status = code; return this; },
    json(body: unknown) { result.body = body; return this; },
  } as never;
  return { req, res, result, next: () => { result.nextCalled = true; } };
}

test("fixed window allows up to the limit, then blocks until reset", () => {
  let now = 0;
  const limiter = new FixedWindowRateLimiter(2, 60_000, () => now);
  assert.equal(limiter.check("ip").allowed, true);
  assert.equal(limiter.check("ip").allowed, true);
  const blocked = limiter.check("ip");
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSeconds, 60);
  assert.equal(limiter.check("other-ip").allowed, true);
  now += 60_000;
  assert.equal(limiter.check("ip").allowed, true);
});

test("a limit of 0 disables the tier", () => {
  const limiter = new FixedWindowRateLimiter(0);
  for (let i = 0; i < 100; i++) assert.equal(limiter.check("ip").allowed, true);
});

test("config defaults are generous and env-overridable", () => {
  assert.deepEqual(apiRateLimitConfigFromEnv({}), { perMinute: 600, sensitivePerMinute: 20 });
  assert.deepEqual(
    apiRateLimitConfigFromEnv({ API_RATE_LIMIT_PER_MINUTE: "0", API_RATE_LIMIT_SENSITIVE_PER_MINUTE: "5" }),
    { perMinute: 0, sensitivePerMinute: 5 },
  );
  assert.equal(apiRateLimitConfigFromEnv({ API_RATE_LIMIT_PER_MINUTE: "junk" }).perMinute, 600);
});

test("middleware exempts healthz and the Suno webhook", () => {
  const middleware = createApiRateLimit({ API_RATE_LIMIT_PER_MINUTE: "1", API_RATE_LIMIT_SENSITIVE_PER_MINUTE: "1" });
  for (const path of ["/healthz", "/suno/callback"]) {
    for (let i = 0; i < 5; i++) {
      const { req, res, result, next } = fakeExchange(path);
      middleware(req, res, next);
      assert.equal(result.nextCalled, true, `${path} must never be rate limited`);
    }
  }
});

test("middleware returns 429 with Retry-After past the sensitive limit", () => {
  const middleware = createApiRateLimit({ API_RATE_LIMIT_PER_MINUTE: "100", API_RATE_LIMIT_SENSITIVE_PER_MINUTE: "2" });
  for (let i = 0; i < 2; i++) {
    const { req, res, result, next } = fakeExchange("/suno/generate");
    middleware(req, res, next);
    assert.equal(result.nextCalled, true);
  }
  const blocked = fakeExchange("/suno/generate");
  middleware(blocked.req, blocked.res, blocked.next);
  assert.equal(blocked.result.nextCalled, false);
  assert.equal(blocked.result.status, 429);
  assert.ok(Number(blocked.result.headers["Retry-After"]) >= 1);
  // Ordinary endpoints use the separate, generous global tier.
  const ordinary = fakeExchange("/stats");
  middleware(ordinary.req, ordinary.res, ordinary.next);
  assert.equal(ordinary.result.nextCalled, true);
});
