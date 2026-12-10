import type { ButtonInteraction, ChatInputCommandInteraction } from "discord.js";
import type OpenAI from "openai";
import type { createSlashMessageAdapter } from "./slash-message-adapter.js";
import type { getEffectiveLanguage } from "./effective-language.js";

// Shared dependencies and per-interaction values for the interaction
// handlers. interaction-handlers.ts registers the autocomplete, slash
// command, modal and button listeners in the original order; the slash
// command pipeline builds one context per command and passes it to each
// domain handler, and every button sub-handler returns true when it handled
// the button (the pipeline stops) and false to let the next stage run.

export interface InteractionHandlerDeps {
  openai: OpenAI | null;
}

export interface SlashCommandContext {
  interaction: ChatInputCommandInteraction;
  fakeMsg: ReturnType<typeof createSlashMessageAdapter>;
  responseLang: ReturnType<typeof getEffectiveLanguage>;
  openai: OpenAI | null;
}

export type { ButtonInteraction };
