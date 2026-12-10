import { logger } from "../lib/logger.js";

export function getServerPort(
  environment: NodeJS.ProcessEnv = process.env,
): number {
  const rawPort = environment["PORT"];

  if (!rawPort) {
    throw new Error("PORT environment variable is required but was not provided.");
  }

  // Strict integer in range: "3000.5" or "99999" used to pass this check
  // and fail later inside listen() with a cryptic error and exit(1).
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`Invalid PORT value: "${rawPort}" (expected an integer between 1 and 65535)`);
  }

  return port;
}

export function isDiscordBotEnabled(environment: NodeJS.ProcessEnv = process.env): boolean {
  return environment["DISCORD_BOT_ENABLED"]?.trim().toLowerCase() !== "false";
}

export function logRuntimeConfig(port: number): void {
  logger.info({ port }, "Runtime config loaded");
}
