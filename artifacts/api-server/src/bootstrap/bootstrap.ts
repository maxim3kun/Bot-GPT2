import { startBot, type BotHandle } from "../bot.js";
import { logger } from "../lib/logger.js";
import { getServerPort, isDiscordBotEnabled, logRuntimeConfig } from "./runtime-config.js";
import { startHttpServer, type HttpServerHandle } from "./http-server.js";
import { initializeRuntime } from "./startup.js";
import {
  awaitWithGrace,
  installGracefulShutdown,
  installProcessErrorHandlers,
  HTTP_CLOSE_GRACE_MS,
} from "../lib/graceful-shutdown.js";
import { flushMonthlyUsage } from "../lib/usage-monthly.js";

export async function bootstrap(): Promise<void> {
  const port = getServerPort();
  logRuntimeConfig(port);

  // Coordinated shutdown, installed before anything starts so a SIGTERM
  // during startup still flushes counters. Order: stop accepting HTTP,
  // destroy Discord clients (no new work), flush usage counters, then let
  // in-flight HTTP requests finish within a bounded grace before
  // force-closing. Global timeout + second-signal exit live in the handler.
  let http: HttpServerHandle | null = null;
  let bot: BotHandle | null = null;
  let httpClosed: Promise<void> | null = null;
  const { handler: shutdown } = installGracefulShutdown({
    steps: [
      { name: "http-stop-accepting", run: () => { httpClosed = http?.beginClose() ?? null; } },
      { name: "discord-destroy", run: async () => { await bot?.destroy(); } },
      { name: "usage-flush", run: () => flushMonthlyUsage() },
      {
        name: "http-close",
        run: () => awaitWithGrace(httpClosed, HTTP_CLOSE_GRACE_MS, () => http?.forceClose()),
      },
    ],
  });
  // Stray rejections are logged and survived; an uncaught exception runs
  // the same coordinated shutdown with exit code 1 (Railway restarts us).
  installProcessErrorHandlers(shutdown);

  await initializeRuntime();
  http = startHttpServer(port);
  if (isDiscordBotEnabled()) bot = startBot();
  else logger.info("Discord bot login disabled by DISCORD_BOT_ENABLED");
}
