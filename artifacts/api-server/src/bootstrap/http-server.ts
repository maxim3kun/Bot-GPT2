import type { Server } from "node:http";
import app from "../app.js";
import { logger } from "../lib/logger.js";
import { fetchWithTimeout } from "../lib/http-fetch.js";

export interface HttpServerHandle {
  server: Server;
  /**
   * Stop accepting new connections (and the keep-alive self-ping) and drop
   * idle ones; the returned promise resolves once in-flight requests have
   * finished. Idempotent.
   */
  beginClose(): Promise<void>;
  /** Immediately destroy remaining connections (after the close grace). */
  forceClose(): void;
}

export function startHttpServer(port: number): HttpServerHandle {
  let keepAlive: ReturnType<typeof setInterval> | null = null;
  let closing: Promise<void> | null = null;

  const server = app.listen(port, (err) => {
    if (err) {
      logger.error({ err }, "Error listening on port");
      process.exit(1);
    }

    logger.info({ port }, "Server listening");
    keepAlive = startKeepAlive(port);
  });

  return {
    server,
    beginClose(): Promise<void> {
      if (closing) return closing;
      if (keepAlive) { clearInterval(keepAlive); keepAlive = null; }
      closing = new Promise<void>((resolve) => {
        try {
          // close() stops new connections; its callback fires when the
          // last in-flight request ends (or immediately if not listening).
          server.close(() => resolve());
          server.closeIdleConnections();
        } catch {
          resolve();
        }
      });
      return closing;
    },
    forceClose(): void {
      try { server.closeAllConnections(); } catch { /* already closed */ }
    },
  };
}

function startKeepAlive(serverPort: number): ReturnType<typeof setInterval> {
  const INTERVAL_MS = 4 * 60 * 1000;
  const url = `http://localhost:${serverPort}/api/healthz`;

  const timer = setInterval(async () => {
    try {
      const res = await fetchWithTimeout(url, { timeoutMs: 5_000 });
      logger.debug({ status: res.status }, "Keep-alive ping");
    } catch (err) {
      logger.warn({ err }, "Keep-alive ping failed");
    }
  }, INTERVAL_MS);
  timer.unref?.();

  logger.info({ intervalMinutes: 4 }, "Keep-alive self-ping started");
  return timer;
}
