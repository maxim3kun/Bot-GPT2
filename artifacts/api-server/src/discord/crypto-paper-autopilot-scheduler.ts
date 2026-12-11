import type { Client } from "discord.js";
import { logger } from "../lib/logger.js";
import { cryptoPaperAutopilot } from "./crypto-paper-autopilot-service.js";
import { CRYPTO_PAPER_AUTOPILOT_POLL_MS } from "./crypto-paper-autopilot-types.js";

let schedulerRunning = false;
const startedSchedulers = new WeakSet<Client>();
export function startCryptoPaperAutopilotScheduler(client: Client): void {
  if (startedSchedulers.has(client)) return;
  startedSchedulers.add(client);
  const timer = setInterval(() => {
    if (schedulerRunning) return;
    schedulerRunning = true;
    void cryptoPaperAutopilot.processScheduledAccounts()
      .catch(error => logger.error({ err: error }, "Crypto paper autopilot scheduler failed"))
      .finally(() => { schedulerRunning = false; });
  }, CRYPTO_PAPER_AUTOPILOT_POLL_MS);
  timer.unref();
  void cryptoPaperAutopilot.processScheduledAccounts().catch(error =>
    logger.error({ err: error }, "Crypto paper autopilot startup recovery failed"));
}
