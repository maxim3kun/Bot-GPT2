import { logger } from "./logger.js";

// ── Coordinated graceful shutdown ───────────────────────────────────────────
//
// Before this, the only SIGTERM/SIGINT handler flushed the monthly usage
// counters and exited: the HTTP server kept accepting connections until the
// process died mid-request, and the Discord clients were never destroyed
// (gateway sessions just dropped). On a Railway redeploy that meant cut
// in-flight API requests and a messy disconnect.
//
// The coordinator runs injected steps sequentially (stop accepting HTTP →
// destroy Discord clients → flush usage counters → finish closing HTTP),
// isolating each step's failure so one broken step cannot skip the rest.
// A global timeout bounds the whole sequence so shutdown can never block a
// redeploy, a second signal exits at once, and the steps run at most once.
// Everything is injectable (steps, exit, emitter) so tests never kill the
// test process.

export interface ShutdownStep {
  name: string;
  run: () => Promise<void> | void;
}

/** Whole-sequence bound; Railway's SIGTERM grace is not ours to exhaust. */
export const GRACEFUL_SHUTDOWN_TIMEOUT_MS = 10_000;
/** How long in-flight HTTP requests get to finish before force-close. */
export const HTTP_CLOSE_GRACE_MS = 3_000;

export type ShutdownHandler = (signal: string, exitCode?: number) => Promise<void>;

export function createGracefulShutdownHandler(options: {
  steps: ShutdownStep[];
  timeoutMs?: number;
  exit?: (code: number) => void;
  onError?: (stepName: string, error: unknown) => void;
}): ShutdownHandler {
  const timeoutMs = options.timeoutMs ?? GRACEFUL_SHUTDOWN_TIMEOUT_MS;
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const onError = options.onError
    ?? ((stepName, error) => logger.warn({ err: error, step: stepName }, "Graceful shutdown step failed"));
  let started = false;
  let exited = false;
  const exitOnce = (code: number): void => {
    if (exited) return;
    exited = true;
    exit(code);
  };
  return async (signal: string, exitCode = 0): Promise<void> => {
    if (started) { exitOnce(exitCode); return; } // second signal: stop waiting
    started = true;
    logger.info({ signal }, "Graceful shutdown started");
    let timer: ReturnType<typeof setTimeout> | null = null;
    const sequence = (async () => {
      for (const step of options.steps) {
        try {
          await step.run();
        } catch (error) {
          onError(step.name, error); // isolate: later steps still run
        }
      }
    })();
    try {
      await Promise.race([
        sequence,
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            logger.warn({ signal, timeoutMs }, "Graceful shutdown timed out; exiting anyway");
            resolve();
          }, timeoutMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      logger.info({ signal }, "Graceful shutdown finished");
      exitOnce(exitCode);
    }
  };
}

export interface ShutdownSignalEmitter {
  on(signal: "SIGTERM" | "SIGINT", listener: (signal: string) => void): unknown;
  removeListener(signal: "SIGTERM" | "SIGINT", listener: (signal: string) => void): unknown;
}

/** Register SIGTERM/SIGINT handlers; returns an uninstaller. */
export function installGracefulShutdown(
  options: {
    steps: ShutdownStep[];
    timeoutMs?: number;
    exit?: (code: number) => void;
    onError?: (stepName: string, error: unknown) => void;
  },
  emitter: ShutdownSignalEmitter = process,
): { handler: ShutdownHandler; uninstall: () => void } {
  const handler = createGracefulShutdownHandler(options);
  const listener = (signal: string): void => { void handler(signal); };
  emitter.on("SIGTERM", listener);
  emitter.on("SIGINT", listener);
  return {
    handler,
    uninstall: () => {
      emitter.removeListener("SIGTERM", listener);
      emitter.removeListener("SIGINT", listener);
    },
  };
}

/**
 * Wait for `promise` up to `graceMs`; on timeout run `onTimeout` (e.g.
 * force-close HTTP connections) and wait one more short grace. Never
 * rejects and never waits unboundedly.
 */
export async function awaitWithGrace(
  promise: Promise<unknown> | null | undefined,
  graceMs: number,
  onTimeout?: () => void,
): Promise<void> {
  if (!promise) return;
  const settled = promise.then(() => true, () => true);
  const wait = (ms: number): Promise<boolean> => Promise.race([
    settled,
    new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), ms);
      timer.unref?.();
    }),
  ]);
  if (await wait(graceMs)) return;
  try { onTimeout?.(); } catch { /* force-close is best-effort */ }
  await wait(Math.min(graceMs, 1_000));
}

// ── Process-level error handlers ────────────────────────────────────────────
//
// There were none: an unhandled rejection crashed the process with Node's
// default dump (no structured log, no usage flush), and an uncaught
// exception did the same. Now a stray rejection is logged with its stack
// and the bot keeps serving (one failed command must not take the whole
// bot down), while an uncaught exception — state no longer trustworthy —
// logs and runs the coordinated shutdown with exit code 1 so Railway
// restarts a clean process after flushing counters.

export interface ProcessErrorEmitter {
  on(event: "unhandledRejection", listener: (reason: unknown) => void): unknown;
  on(event: "uncaughtException", listener: (error: Error) => void): unknown;
  removeListener(event: "unhandledRejection", listener: (reason: unknown) => void): unknown;
  removeListener(event: "uncaughtException", listener: (error: Error) => void): unknown;
}

export function installProcessErrorHandlers(
  shutdown: ShutdownHandler,
  emitter: ProcessErrorEmitter = process,
  log: (level: "error", payload: Record<string, unknown>, message: string) => void =
    (_level, payload, message) => logger.error(payload, message),
): () => void {
  const onRejection = (reason: unknown): void => {
    log("error", { err: reason }, "Unhandled promise rejection (bot keeps running)");
  };
  const onException = (error: Error): void => {
    log("error", { err: error }, "Uncaught exception; shutting down");
    void shutdown("uncaughtException", 1);
  };
  emitter.on("unhandledRejection", onRejection);
  emitter.on("uncaughtException", onException);
  return () => {
    emitter.removeListener("unhandledRejection", onRejection);
    emitter.removeListener("uncaughtException", onException);
  };
}
