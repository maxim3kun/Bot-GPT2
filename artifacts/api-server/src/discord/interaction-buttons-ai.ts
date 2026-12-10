import { logger } from "../lib/logger";
import { getEffectiveLanguage } from "./effective-language.js";
import { handlePrivateAgendaDeletionButton } from "./private-agenda.js";
import { handleBotReplyDeletionButton } from "./ai-bot-message-deletion.js";
import { openResearchChartInputModal } from "./research-chart-input.js";
import { handleCorrectionChoice } from "./ai-corrections.js";
import type { ButtonInteraction } from "./interaction-context.js";

// AI buttons, first stage: research-chart form opening, bot-reply and
// private-agenda deletion, and memory correction choices.
// Extracted from the button pipeline without behaviour changes; returns
// true when the button was handled, false to let the next stage run.

export async function handleAiChartAndDeletionButtons(interaction: ButtonInteraction): Promise<boolean> {
if (interaction.customId.startsWith("ai_chart_input_open:")) {
  try {
    const result = await openResearchChartInputModal(interaction);
    if (result === "opened") return true;
    const language = getEffectiveLanguage(interaction.guildId, interaction.user.id);
    const content = result === "expired"
      ? language === "fr" ? "Ce formulaire a expiré. Renvoie ta demande de graphique."
        : "This form expired. Send your chart request again."
      : result === "forbidden"
        ? language === "fr" ? "Seule la personne qui a demandé ce graphique peut le remplir."
          : "Only the person who requested this chart can fill it in."
        : language === "fr" ? "Ce formulaire n’est plus valide."
          : "This form is no longer valid.";
    await interaction.reply({
      content,
      ...(interaction.guildId ? { ephemeral: true } : {}),
      allowedMentions: { parse: [] },
    }).catch(() => null);
  } catch (error) {
    logger.warn({ err: error }, "Custom research chart form failed to open");
    await interaction.reply({
      content: "Je n’ai pas pu ouvrir le formulaire. / I couldn't open the form.",
      ...(interaction.guildId ? { ephemeral: true } : {}),
      allowedMentions: { parse: [] },
    }).catch(() => null);
  }
  return true;
}

if (await handleBotReplyDeletionButton(interaction)) return true;
if (await handlePrivateAgendaDeletionButton(interaction)) return true;

if (interaction.customId.startsWith("ai_correction:")) {
  await handleCorrectionChoice(interaction);
  return true;
}
  return false;
}
