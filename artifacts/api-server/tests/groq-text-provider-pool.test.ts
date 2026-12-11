import assert from "node:assert/strict";
import OpenAI from "openai";
import {
  GroqPoolUnavailableError,
  GroqTextProviderPool,
  groqCooldownDetails,
  groqCooldownMs,
  readGroqCredentials,
  type GroqCredential,
} from "../src/discord/groq-text-provider-pool.js";
import { isAmbiguousWritingResearchRequest } from "../src/discord/ai-router.js";
import { parseAmbiguousTextIntent } from "../src/discord/ai-text-intent-classifier.js";

const credentials = (...ids: string[]): GroqCredential[] => ids.map((id) => ({ id, apiKey: `private-${id}` }));
const rateLimitError = (retryAfter = "2") => Object.assign(new Error("rate limited"), {
  status: 429,
  code: "rate_limit_exceeded",
  headers: new Headers({ "retry-after": retryAfter }),
});

function fakeClient(id: string, create: (body: unknown) => Promise<unknown>): OpenAI {
  return {
    chat: {
      completions: {
        create: (body: unknown) => create(body ?? id),
      },
    },
  } as unknown as OpenAI;
}

async function testCredentialDiscoveryIsBoundedAndDeduplicated() {
  const environment: NodeJS.ProcessEnv = {
    GROQ_API_KEY: "primary",
    GROQ_API_KEY_2: "primary",
    GROQ_API_KEY_3: "second",
    GROQ_API_KEY_20: "twentieth",
    GROQ_API_KEY_21: "ignored",
  };
  assert.deepEqual(readGroqCredentials(environment), [
    { id: "GROQ_API_KEY", apiKey: "primary" },
    { id: "GROQ_API_KEY_3", apiKey: "second" },
    { id: "GROQ_API_KEY_20", apiKey: "twentieth" },
  ]);
  assert.equal(readGroqCredentials({ GROQ_API_KEY_2: "   " }).length, 0);
}

async function test429CoolsAKeyAndUsesOneAlternate() {
  let now = 10_000;
  const calls: string[] = [];
  const limits: Array<{ keyId: string; cooldownMs: number; cooldownSource: string; model?: string; providerCode?: string }> = [];
  const pool = new GroqTextProviderPool(credentials("one", "two"), {
    now: () => now,
    onRateLimit: (event) => limits.push(event),
    clientFactory: (apiKey) => fakeClient(apiKey, async () => {
      calls.push(apiKey);
      if (apiKey.endsWith("one")) throw rateLimitError("2");
      return { ok: true };
    }),
  });
  const result = await pool.client.chat.completions.create({ model: "openai/gpt-oss-120b", messages: [] });
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(calls, ["private-one", "private-two"]);
  assert.deepEqual(limits, [{
    keyId: "one",
    status: 429,
    cooldownMs: 2_000,
    cooldownSource: "retry_after",
    model: "openai/gpt-oss-120b",
    providerCode: "rate_limit_exceeded",
  }]);
  assert.doesNotMatch(JSON.stringify(limits), /private-one/);
  calls.length = 0;
  await pool.client.chat.completions.create({ model: "test", messages: [] });
  assert.deepEqual(calls, ["private-two"]);
  now += 2_001;
  calls.length = 0;
  await pool.client.chat.completions.create({ model: "test", messages: [] });
  assert.deepEqual(calls, ["private-one", "private-two"]);
}

async function test429UsesAllAvailableIndependentKeys() {
  const ids = Array.from({ length: 20 }, (_, index) => `key-${index + 1}`);
  const calls: string[] = [];
  const pool = new GroqTextProviderPool(credentials(...ids), {
    clientFactory: (apiKey) => fakeClient(apiKey, async () => {
      calls.push(apiKey);
      if (!apiKey.endsWith("key-20")) throw rateLimitError("2");
      return "recovered";
    }),
  });

  assert.equal(await pool.client.chat.completions.create({ model: "test", messages: [] }), "recovered");
  assert.equal(calls.length, 20);
  assert.deepEqual(calls, ids.map((id) => `private-${id}`));
}

async function testAllRateLimitedKeysReturnEarliestRetryTimeWithoutMoreCalls() {
  let now = 10_000;
  const ids = Array.from({ length: 20 }, (_, index) => `key-${index + 1}`);
  const calls: string[] = [];
  const limits: Array<{ keyId: string; cooldownMs: number }> = [];
  const pool = new GroqTextProviderPool(credentials(...ids), {
    now: () => now,
    onRateLimit: (event) => limits.push({ keyId: event.keyId, cooldownMs: event.cooldownMs }),
    clientFactory: (apiKey) => fakeClient(apiKey, async () => {
      calls.push(apiKey);
      throw rateLimitError(apiKey.endsWith("key-2") ? "2" : "15");
    }),
  });

  await assert.rejects(
    pool.client.chat.completions.create({ model: "test", messages: [] }),
    (error) => error instanceof GroqPoolUnavailableError && error.status === 429 && error.retryAfterMs === 2_000,
  );
  assert.equal(calls.length, 20);
  assert.equal(limits.length, 20);
  assert.doesNotMatch(JSON.stringify(limits), /private-key/);
  await assert.rejects(
    pool.client.chat.completions.create({ model: "test", messages: [] }),
    (error) => error instanceof GroqPoolUnavailableError && error.retryAfterMs === 2_000,
  );
  assert.equal(calls.length, 20);
  now += 2_001;
}

async function testAttemptsStayBoundedForProviderOutages() {
  const calls: string[] = [];
  const pool = new GroqTextProviderPool(credentials("one", "two", "three", "four"), {
    clientFactory: (apiKey) => fakeClient(apiKey, async () => {
      calls.push(apiKey);
      throw Object.assign(new Error("temporarily unavailable"), { status: 503 });
    }),
  });
  await assert.rejects(pool.client.chat.completions.create({ model: "test", messages: [] }));
  assert.equal(calls.length, 2);
  assert.deepEqual(calls, ["private-one", "private-two"]);
}

async function testSuccessfulRequestsLoadBalanceAcrossConfiguredKeys() {
  const calls: string[] = [];
  const pool = new GroqTextProviderPool(credentials("one", "two"), {
    clientFactory: (apiKey) => fakeClient(apiKey, async () => {
      calls.push(apiKey);
      return "ok";
    }),
  });
  await pool.client.chat.completions.create({ model: "test", messages: [] });
  await pool.client.chat.completions.create({ model: "test", messages: [] });
  await pool.client.chat.completions.create({ model: "test", messages: [] });
  assert.deepEqual(calls, ["private-one", "private-two", "private-one"]);
}

async function testConcurrentRequestsSpreadAcrossLeastBusyKeys() {
  const calls: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const pool = new GroqTextProviderPool(credentials("one", "two", "three", "four"), {
    clientFactory: (apiKey) => fakeClient(apiKey, async () => {
      calls.push(apiKey);
      await gate;
      return apiKey;
    }),
  });

  const requests = Array.from({ length: 8 }, () =>
    pool.client.chat.completions.create({ model: "test", messages: [] })
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  // One concurrent call per key by default: the other four wait in queue.
  assert.deepEqual(calls, [
    "private-one", "private-two", "private-three", "private-four",
  ]);
  release();
  await Promise.all(requests);
  assert.equal(calls.length, 8);
}

async function testNonRetryableErrorsDoNotRotateAndUnauthorizedKeysAreDisabled() {
  const invalidCalls: string[] = [];
  const invalidPool = new GroqTextProviderPool(credentials("one", "two"), {
    clientFactory: (apiKey) => fakeClient(apiKey, async () => {
      invalidCalls.push(apiKey);
      throw Object.assign(new Error("invalid model"), { status: 400 });
    }),
  });
  await assert.rejects(invalidPool.client.chat.completions.create({ model: "test", messages: [] }));
  assert.deepEqual(invalidCalls, ["private-one"]);

  const authCalls: string[] = [];
  const authPool = new GroqTextProviderPool(credentials("one", "two"), {
    clientFactory: (apiKey) => fakeClient(apiKey, async () => {
      authCalls.push(apiKey);
      if (apiKey.endsWith("one")) throw Object.assign(new Error("unauthorized"), { status: 401 });
      return "ok";
    }),
  });
  assert.equal(await authPool.client.chat.completions.create({ model: "test", messages: [] }), "ok");
  authCalls.length = 0;
  assert.equal(await authPool.client.chat.completions.create({ model: "test", messages: [] }), "ok");
  assert.deepEqual(authCalls, ["private-two"]);

  const invalidAllCalls: string[] = [];
  const invalidAllPool = new GroqTextProviderPool(credentials("one", "two", "three"), {
    clientFactory: (apiKey) => fakeClient(apiKey, async () => {
      invalidAllCalls.push(apiKey);
      throw Object.assign(new Error("invalid credential"), { status: apiKey.endsWith("one") ? 401 : 403 });
    }),
  });
  await assert.rejects(
    invalidAllPool.client.chat.completions.create({ model: "test", messages: [] }),
    (error) => error instanceof GroqPoolUnavailableError && error.status === 503,
  );
  assert.deepEqual(invalidAllCalls, ["private-one", "private-two", "private-three"]);
  await assert.rejects(
    invalidAllPool.client.chat.completions.create({ model: "test", messages: [] }),
    (error) => error instanceof GroqPoolUnavailableError && error.status === 503,
  );
  assert.equal(invalidAllCalls.length, 3);
}

async function testCooldownsAndIntentParsing() {
  assert.equal(groqCooldownMs(rateLimitError("3"), 0), 3_000);
  assert.deepEqual(groqCooldownDetails(rateLimitError("3"), 0), {
    cooldownMs: 3_000,
    cooldownSource: "retry_after",
  });
  assert.equal(groqCooldownMs(Object.assign(new Error("rate limited"), {
    headers: { "x-ratelimit-reset-tokens": "1.5s" },
  }), 0), 1_500);
  assert.deepEqual(groqCooldownDetails(Object.assign(new Error("rate limited"), {
    headers: { "x-ratelimit-reset-requests": "2s" },
  }), 0), { cooldownMs: 2_000, cooldownSource: "reset_requests" });
  assert.equal(parseAmbiguousTextIntent('{"category":"research","confidence":"high"}'), "research");
  assert.equal(parseAmbiguousTextIntent('{"category":"writing","confidence":"low"}'), null);
  assert.equal(parseAmbiguousTextIntent("not JSON"), null);
  assert.equal(isAmbiguousWritingResearchRequest("Comment mieux formuler cette phrase sur les résultats du match ?"), false);
  assert.equal(isAmbiguousWritingResearchRequest("Comment mieux formuler ce message ?"), false);
  assert.equal(
    isAmbiguousWritingResearchRequest("Comment mieux formuler cette phrase et vérifie aussi le résultat du match ?"),
    true,
  );

  let calls = 0;
  const cooledPool = new GroqTextProviderPool(credentials("only"), {
    clientFactory: () => fakeClient("only", async () => {
      calls++;
      throw rateLimitError("30");
    }),
  });
  await assert.rejects(cooledPool.client.chat.completions.create({ model: "test", messages: [] }));
  await assert.rejects(cooledPool.client.chat.completions.create({ model: "test", messages: [] }), GroqPoolUnavailableError);
  assert.equal(calls, 1);
}

async function testSingleKeyWaitsOutCooldownAndRetries() {
  let now = 10_000;
  const sleeps: number[] = [];
  let calls = 0;
  const pool = new GroqTextProviderPool(credentials("only"), {
    now: () => now,
    sleep: async (ms) => { sleeps.push(ms); now += ms; },
    clientFactory: () => fakeClient("only", async () => {
      calls++;
      if (calls === 1) throw rateLimitError("17");
      return "recovered";
    }),
  });
  assert.equal(await pool.client.chat.completions.create({ model: "test", messages: [] }), "recovered");
  assert.equal(calls, 2);
  assert.deepEqual(sleeps, [17_250]);
}

async function testSingleKeySerializesConcurrentCalls() {
  const order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const pool = new GroqTextProviderPool(credentials("only"), {
    clientFactory: () => fakeClient("only", async (body) => {
      const id = (body as { id: string }).id;
      order.push(`start-${id}`);
      if (id === "a") await gate;
      order.push(`end-${id}`);
      return id;
    }),
  });
  const first = pool.client.chat.completions.create({ model: "test", messages: [], id: "a" } as never);
  const second = pool.client.chat.completions.create({ model: "test", messages: [], id: "b" } as never);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(order, ["start-a"]);
  release();
  assert.deepEqual(await Promise.all([first, second]), ["a", "b"]);
  assert.deepEqual(order, ["start-a", "end-a", "start-b", "end-b"]);
}

async function testCompoundGroqDurations() {
  assert.deepEqual(groqCooldownDetails(Object.assign(new Error("rate limited"), {
    headers: { "x-ratelimit-reset-tokens": "1m17.5s" },
  }), 0), { cooldownMs: 77_500, cooldownSource: "reset_tokens" });
  assert.deepEqual(groqCooldownDetails(
    new Error("Rate limit reached. Please try again in 17.5s."), 0,
  ), { cooldownMs: 17_500, cooldownSource: "provider_message" });
}

await testSingleKeyWaitsOutCooldownAndRetries();
await testSingleKeySerializesConcurrentCalls();
await testCompoundGroqDurations();
await testCredentialDiscoveryIsBoundedAndDeduplicated();
await test429CoolsAKeyAndUsesOneAlternate();
await test429UsesAllAvailableIndependentKeys();
await testAllRateLimitedKeysReturnEarliestRetryTimeWithoutMoreCalls();
await testAttemptsStayBoundedForProviderOutages();
await testSuccessfulRequestsLoadBalanceAcrossConfiguredKeys();
await testConcurrentRequestsSpreadAcrossLeastBusyKeys();
await testNonRetryableErrorsDoNotRotateAndUnauthorizedKeysAreDisabled();
await testCooldownsAndIntentParsing();
console.log("Groq text pool and intent classifier tests passed.");
