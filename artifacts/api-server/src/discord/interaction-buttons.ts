import type { Client } from "discord.js";
import { handleAiChartAndDeletionButtons } from "./interaction-buttons-ai.js";
import { handleAgendaAndQuestButtons } from "./interaction-buttons-agenda-quests.js";
import { handleAiResearchButtons } from "./interaction-buttons-ai-research.js";
import { handleDjAndSoundboardButtons } from "./interaction-buttons-music.js";
import { handleAiConsentButtons } from "./interaction-buttons-consent.js";
import { handleGameButtons, handleLogoAgainButton } from "./interaction-buttons-games.js";
import { handleNowPlayingButtons } from "./interaction-buttons-now-playing.js";
import { handleSearchPickerButtons, handleVoiceReadyButton } from "./interaction-buttons-search-voice.js";
import type { InteractionHandlerDeps } from "./interaction-context.js";

// Button pipeline: every button sub-handler runs in the original evaluation
// order and returns true when it handled the button, stopping the pipeline.
// Extracted from interaction-handlers.ts without behaviour changes.

export function registerButtonHandlers(client: Client, deps: InteractionHandlerDeps): void {
  const { openai } = deps;

  client.on("interactionCreate", async (interaction) => {
    if (!interaction.isButton()) return;

    if (await handleAiChartAndDeletionButtons(interaction)) return;
    if (await handleAgendaAndQuestButtons(interaction)) return;
    if (await handleAiResearchButtons(interaction, openai)) return;
    if (await handleDjAndSoundboardButtons(interaction)) return;
    if (await handleAiConsentButtons(interaction)) return;
    if (await handleGameButtons(interaction)) return;
    if (await handleNowPlayingButtons(interaction)) return;
    if (await handleLogoAgainButton(interaction)) return;
    if (await handleSearchPickerButtons(interaction)) return;
    await handleVoiceReadyButton(interaction);
  });
}
