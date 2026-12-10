import assert from "node:assert/strict";
import test from "node:test";
import pino from "pino";
import {
  downloadBoundedBuffer,
  fetchWithRetry,
  fetchWithTimeout,
  readBoundedBuffer,
} from "../src/lib/http-fetch.js";
import { LOG_REDACT_PATHS } from "../src/lib/log-redaction.js";
import { buildHealthPayload } from "../src/lib/health-status.js";

const realFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = realFetch; });

test("fetchWithTimeout aborts a hung upstream instead of waiting forever", async () => {
  globalThis.fetch = ((_url: unknown, init?: RequestInit) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () =>
        reject(init.signal?.reason ?? new Error("aborted")));
    })) as typeof fetch;
  await assert.rejects(
    fetchWithTimeout("https://example.invalid/slow", { timeoutMs: 20 }),
    (err: unknown) => err instanceof Error && /abort|timed? ?out/i.test(err.name + err.message),
  );
});

test("fetchWithTimeout still honours a caller-supplied signal", async () => {
  globalThis.fetch = ((_url: unknown, init?: RequestInit) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () =>
        reject(new Error("caller-aborted")));
    })) as typeof fetch;
  const controller = new AbortController();
  const pending = fetchWithTimeout("https://example.invalid/x", {
    timeoutMs: 60_000,
    signal: controller.signal,
  });
  controller.abort();
  await assert.rejects(pending, /caller-aborted/);
});

test("readBoundedBuffer rejects oversized bodies while streaming", async () => {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(600));
      controller.enqueue(new Uint8Array(600));
      controller.close();
    },
  });
  await assert.rejects(
    readBoundedBuffer(new Response(body), 1_000),
    /response_too_large/,
  );
});

test("readBoundedBuffer fails fast on a declared oversized Content-Length", async () => {
  const response = new Response("small", {
    headers: { "content-length": "99999999" },
  });
  await assert.rejects(readBoundedBuffer(response, 1_000), /response_too_large/);
});

test("downloadBoundedBuffer surfaces HTTP errors and returns small bodies", async () => {
  globalThis.fetch = (async () => new Response("nope", { status: 503 })) as typeof fetch;
  await assert.rejects(
    downloadBoundedBuffer("https://example.invalid/img"),
    /http_503/,
  );
  globalThis.fetch = (async () => new Response("hello")) as typeof fetch;
  const buf = await downloadBoundedBuffer("https://example.invalid/img");
  assert.equal(buf.toString(), "hello");
});

test("logger redaction censors credential-shaped fields at any logged depth", () => {
  const lines: string[] = [];
  const log = pino(
    { redact: { paths: LOG_REDACT_PATHS, censor: "[redacted]" } },
    { write: (line: string) => lines.push(line) },
  );
  log.info({
    apiKey: "sk-live-123",
    provider: { access_token: "tok-456", client_secret: "shh" },
    headers: { authorization: "Bearer abc" },
    status: 200,
  }, "provider call");
  const out = lines.join("");
  for (const secret of ["sk-live-123", "tok-456", "shh", "Bearer abc"]) {
    assert.ok(!out.includes(secret), `secret leaked into log line: ${secret}`);
  }
  assert.ok(out.includes("[redacted]"));
  assert.ok(out.includes('"status":200'), "non-secret fields stay visible");
});

test("health payload reports status, uptime and memory", () => {
  assert.deepEqual(buildHealthPayload(3661.9, 150 * 1024 * 1024), {
    status: "ok",
    uptimeSeconds: 3661,
    memoryRssMb: 150,
  });
  assert.equal(buildHealthPayload(-5, -1).uptimeSeconds, 0);
});

test("fetchWithRetry recovers from a transient network error and a 503", async () => {
  let calls = 0;
  const delays: number[] = [];
  globalThis.fetch = (async () => {
    calls++;
    if (calls === 1) throw new TypeError("fetch failed");
    if (calls === 2) return new Response("busy", { status: 503 });
    return new Response("ok", { status: 200 });
  }) as typeof fetch;
  const res = await fetchWithRetry("https://example.invalid/x", {
    sleep: async (ms) => { delays.push(ms); },
  });
  assert.equal(res.status, 200);
  assert.equal(calls, 3);
  assert.deepEqual(delays, [250, 500]);
});

test("fetchWithRetry does not retry definitive answers or non-GET methods", async () => {
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return new Response("nope", { status: 404 });
  }) as typeof fetch;
  const res = await fetchWithRetry("https://example.invalid/missing", { sleep: async () => {} });
  assert.equal(res.status, 404);
  assert.equal(calls, 1);

  calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return new Response("busy", { status: 503 });
  }) as typeof fetch;
  const post = await fetchWithRetry("https://example.invalid/submit", {
    method: "POST",
    sleep: async () => {},
  });
  assert.equal(post.status, 503);
  assert.equal(calls, 1);
});

test("fetchWithRetry gives up after the bounded attempts and rethrows", async () => {
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    throw new TypeError("fetch failed");
  }) as typeof fetch;
  await assert.rejects(
    fetchWithRetry("https://example.invalid/down", { retries: 2, sleep: async () => {} }),
    /fetch failed/,
  );
  assert.equal(calls, 3);
});
