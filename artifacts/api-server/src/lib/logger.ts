import pino from "pino";
import { LOG_REDACT_PATHS } from "./log-redaction.js";

const isProduction = process.env.NODE_ENV === "production";

export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  redact: { paths: LOG_REDACT_PATHS, censor: "[redacted]" },
  ...(isProduction
    ? {}
    : {
        transport: {
          target: "pino-pretty",
          options: { colorize: true },
        },
      }),
});
