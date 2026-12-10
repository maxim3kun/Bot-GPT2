import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import {
  awaitWithGrace,
  createGracefulShutdownHandler,
  installGracefulShutdown,
  installProcessErrorHandlers,
  type ShutdownStep,
} from "../src/lib/graceful-shutdown.js";

// Fake steps/exit/emitter throughout: the test process is never killed.

function recordingSteps(order: string[], names: string[]): ShutdownStep[] {
  return names.map((name) => ({
    name,
    run: async () => { order.push(name); },
  }));
}

test("shutdown runs steps in order, then exits 0 once", async () => {
  const order: string[] = [];
  const exits: number[] = [];
  const handler = createGracefulShutdownHandler({
    steps: recordingSteps(order, [
      "http-stop-accepting", "discord-destroy", "usage-flush", "http-close",
    ]),
    exit: (code) => exits.push(code),
  });
  await handler("SIGTERM");
  assert.deepEqual(order, [
    "http-stop-accepting", "discord-destroy", "usage-flush", "http-close",
  ]);
  assert.deepEqual(exits, [0]);
});

test("a failing step does not skip the remaining steps", async () => {
  const order: string[] = [];
  const errors: string[] = [];
  const exits: number[] = [];
  const handler = createGracefulShutdownHandler({
    steps: [
      { name: "http-stop-accepting", run: () => { order.push("http-stop-accepting"); } },
      { name: "discord-destroy", run: async () => { throw new Error("gateway down"); } },
      { name: "usage-flush", run: () => { order.push("usage-flush"); } },
    ],
    exit: (code) => exits.push(code),
    onError: (stepName) => errors.push(stepName),
  });
  await handler("SIGINT");
  assert.deepEqual(order, ["http-stop-accepting", "usage-flush"]);
  assert.deepEqual(errors, ["discord-destroy"]);
  assert.deepEqual(exits, [0]);
});

test("a hanging step cannot block shutdown past the global timeout", async () => {
  const exits: number[] = [];
  const handler = createGracefulShutdownHandler({
    steps: [{ name: "usage-flush", run: () => new Promise<void>(() => {}) }],
    timeoutMs: 20,
    exit: (code) => exits.push(code),
  });
  await handler("SIGTERM");
  assert.deepEqual(exits, [0]);
});

test("second signal exits at once and steps run only once", async () => {
  let runs = 0;
  let release: () => void = () => {};
  const exits: number[] = [];
  const handler = createGracefulShutdownHandler({
    steps: [{
      name: "usage-flush",
      run: () => new Promise<void>((resolve) => { runs += 1; release = resolve; }),
    }],
    timeoutMs: 60_000,
    exit: (code) => exits.push(code),
  });
  const first = handler("SIGTERM");
  await handler("SIGTERM"); // repeated signal: immediate exit, no re-run
  assert.deepEqual(exits, [0]);
  assert.equal(runs, 1);
  release();
  await first;
  assert.deepEqual(exits, [0]); // late completion does not exit again
  await handler("SIGTERM"); // after completion: still idempotent
  assert.equal(runs, 1);
  assert.deepEqual(exits, [0]);
});

test("install registers SIGTERM/SIGINT and uninstall removes them", async () => {
  const emitter = new EventEmitter();
  const order: string[] = [];
  const exits: number[] = [];
  const { uninstall } = installGracefulShutdown({
    steps: recordingSteps(order, ["usage-flush"]),
    exit: (code) => exits.push(code),
  }, emitter);
  assert.equal(emitter.listenerCount("SIGTERM"), 1);
  assert.equal(emitter.listenerCount("SIGINT"), 1);
  emitter.emit("SIGTERM", "SIGTERM");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(order, ["usage-flush"]);
  assert.deepEqual(exits, [0]);
  uninstall();
  assert.equal(emitter.listenerCount("SIGTERM"), 0);
  assert.equal(emitter.listenerCount("SIGINT"), 0);
});

test("awaitWithGrace returns early when the promise settles in time", async () => {
  let forced = false;
  await awaitWithGrace(Promise.resolve(), 1_000, () => { forced = true; });
  assert.equal(forced, false);
  await awaitWithGrace(null, 1_000, () => { forced = true; });
  assert.equal(forced, false);
  // A rejected close promise is still "settled", not an error to propagate.
  await awaitWithGrace(Promise.reject(new Error("already closed")), 1_000,
    () => { forced = true; });
  assert.equal(forced, false);
});

test("awaitWithGrace force-closes after the grace, then stops waiting", async () => {
  let forced = false;
  let release: () => void = () => {};
  const closed = new Promise<void>((resolve) => { release = resolve; });
  const started = Date.now();
  await awaitWithGrace(closed, 20, () => { forced = true; release(); });
  assert.equal(forced, true);
  assert.ok(Date.now() - started < 1_000);

  // Even if force-close does not settle it, the wait stays bounded.
  const never = new Promise<void>(() => {});
  await awaitWithGrace(never, 20, () => { forced = true; });
  assert.ok(Date.now() - started < 2_000);
});

test("unhandled rejection is logged, bot keeps running (no shutdown)", () => {
  const emitter = new EventEmitter();
  const logs: string[] = [];
  let shutdowns = 0;
  const uninstall = installProcessErrorHandlers(
    async () => { shutdowns += 1; },
    emitter,
    (_level, _payload, message) => logs.push(message),
  );
  emitter.emit("unhandledRejection", new Error("stray"));
  assert.equal(shutdowns, 0);
  assert.equal(logs.length, 1);
  assert.match(logs[0]!, /Unhandled promise rejection/);
  uninstall();
  assert.equal(emitter.listenerCount("unhandledRejection"), 0);
  assert.equal(emitter.listenerCount("uncaughtException"), 0);
});

test("uncaught exception logs and shuts down with exit code 1", async () => {
  const emitter = new EventEmitter();
  const logs: string[] = [];
  const calls: Array<[string, number | undefined]> = [];
  installProcessErrorHandlers(
    async (signal, exitCode) => { calls.push([signal, exitCode]); },
    emitter,
    (_level, _payload, message) => logs.push(message),
  );
  emitter.emit("uncaughtException", new Error("boom"));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(calls, [["uncaughtException", 1]]);
  assert.match(logs[0]!, /Uncaught exception/);
});

test("shutdown handler honours a non-zero exit code", async () => {
  const exits: number[] = [];
  const handler = createGracefulShutdownHandler({
    steps: [],
    exit: (code) => exits.push(code),
  });
  await handler("uncaughtException", 1);
  assert.deepEqual(exits, [1]);
});
