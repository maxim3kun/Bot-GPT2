import type { Client } from "discord.js";
import { registerAutocompleteHandler } from "./interaction-autocomplete.js";
import { registerSlashCommandHandler } from "./interaction-slash-commands.js";
import { registerResearchChartModalHandler } from "./interaction-chart-modal.js";
import { registerButtonHandlers } from "./interaction-buttons.js";
import type { InteractionHandlerDeps } from "./interaction-context.js";

// ── Interaction handlers ─────────────────────────────────────────────────────
// Autocomplete, slash commands, the research-chart modal and every button
// interaction, registered in the same order as they were in bot.ts. The
// handlers themselves live in the interaction-*.ts domain modules; this file
// only orchestrates their registration. The OpenAI client is injected by the
// bot entry point.

export type { InteractionHandlerDeps };

export function registerInteractionHandlers(client: Client, deps: InteractionHandlerDeps): void {
  registerAutocompleteHandler(client);
  registerSlashCommandHandler(client, deps);
  registerResearchChartModalHandler(client);
  registerButtonHandlers(client, deps);
}
