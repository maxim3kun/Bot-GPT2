import { AttachmentBuilder, Client } from "discord.js";
import { logger } from "../lib/logger";
import { getEffectiveLanguage } from "./effective-language.js";
import { submitResearchChartInput } from "./research-chart-input.js";
import { registerChart } from "./ai-chart-context.js";
import { acknowledgeInteractionError } from "./interaction-error-reply.js";

// Research-chart input modal submissions (ai_chart_input_submit:).
// Extracted from interaction-handlers.ts without behaviour changes.

export function registerResearchChartModalHandler(client: Client): void {
client.on("interactionCreate", async (interaction) => {
  if (!interaction.isModalSubmit() || !interaction.customId.startsWith("ai_chart_input_submit:")) return;
  try {
    const outcome = await submitResearchChartInput(interaction);
    if (outcome.status === "ready" && outcome.result?.status === "ready") {
      await interaction.reply({
        content: outcome.copy,
        files: [new AttachmentBuilder(outcome.result.buffer, {
          name: outcome.result.fileName,
          description: outcome.result.altText,
        })],
        allowedMentions: { parse: [] },
      });
      if (interaction.channelId) {
        const chartMessage = await interaction.fetchReply().catch(() => null);
        if (chartMessage) {
          registerChart([chartMessage.id], outcome.result.dataContext, interaction.channelId, interaction.user.id);
        }
      }
      return;
    }
    await interaction.reply({
      content: outcome.copy,
      ...(interaction.guildId ? { ephemeral: true } : {}),
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    logger.warn({ err: error }, "Custom research chart input failed");
    // Guild language counts too (null here ignored the server setting),
    // and the acknowledgement must survive an already-answered submit.
    const french = getEffectiveLanguage(interaction.guildId, interaction.user.id) === "fr";
    if (interaction.replied || interaction.deferred) {
      await acknowledgeInteractionError(interaction, french);
    } else {
      await interaction.reply({
        content: french
          ? "Je n’ai pas pu créer le graphique. Vérifie les valeurs et réessaie."
          : "I couldn't create that chart. Check the values and try again.",
        ...(interaction.guildId ? { ephemeral: true } : {}),
        allowedMentions: { parse: [] },
      }).catch(() => null);
    }
  }
});
}
