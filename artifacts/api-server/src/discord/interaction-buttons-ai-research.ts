import { AttachmentBuilder } from "discord.js";
import OpenAI from "openai";
import { logger } from "../lib/logger";
import { getEffectiveLanguage } from "./effective-language.js";
import { formatSearchSources } from "../lib/web-search.js";
import { cancelResearchChartMeasureSelection, completeResearchChartMeasureSelection, removeResearchChartMeasureQuestion, researchChartMeasureCopy, researchChartNotice } from "./research-charts.js";
import { registerChart } from "./ai-chart-context.js";
import { getSearchSources } from "./ai-research-sources.js";
import { handleTranslationButton, translationInteractionError } from "./translation-command.js";
import type { ButtonInteraction } from "./interaction-context.js";

// AI research buttons: legacy action confirmations, translation,
// research-chart measure selection/cancellation and source display.
// Extracted from the button pipeline without behaviour changes; returns
// true when the button was handled, false to let the next stage run.

export async function handleAiResearchButtons(interaction: ButtonInteraction, openai: OpenAI | null): Promise<boolean> {
if (interaction.customId.startsWith("ai_action:")) {
  // Old confirmation buttons must not replay obsolete requests.
  await interaction.reply({
    content: "Ces anciennes confirmations ne sont plus utilisées. Relance simplement ta demande. / These old confirmations are no longer used. Just send your request again.",
    ephemeral: true,
  }).catch(() => null);
  return true;
}

if (interaction.customId.startsWith("translate:")) {
  try {
    await handleTranslationButton(interaction, openai);
  } catch (err) {
    logger.error({ name: err instanceof Error ? err.name : "unknown" }, "translation button failed");
    await interaction.reply({
      content: translationInteractionError(getEffectiveLanguage(interaction.guildId, interaction.user.id)),
      ephemeral: true,
    }).catch(() => null);
  }
  return true;
}

if (interaction.customId.startsWith("ai_chart_measure:")) {
  const match = /^ai_chart_measure:([0-9a-f-]{36}):(\d+)$/.exec(interaction.customId);
  const language = getEffectiveLanguage(interaction.guildId, interaction.user.id);
  if (!match) {
    await interaction.reply({ content: researchChartMeasureCopy(language, "expired"), ephemeral: true });
    return true;
  }
  try {
    await interaction.deferUpdate();
    const result = await completeResearchChartMeasureSelection(match[1]!, interaction.user.id, Number(match[2]));
    if (result.status === "forbidden") {
      await interaction.followUp({ content: researchChartMeasureCopy(language, "forbidden"), ephemeral: true });
      return true;
    }
    if (result.status === "expired" || result.status === "invalid") {
      await interaction.followUp({ content: researchChartMeasureCopy(language, "expired"), ephemeral: true });
      return true;
    }
    const previousAnswer = removeResearchChartMeasureQuestion(interaction.message.content);
    const outcomeText = result.status === "ready"
      ? researchChartMeasureCopy(language, "completed")
      : researchChartNotice(language, "render-failed");
    await interaction.message.edit({
      content: [previousAnswer, outcomeText].filter(Boolean).join("\n\n"),
      components: [],
      allowedMentions: { parse: [] },
      ...(result.status === "ready" ? {
        files: [new AttachmentBuilder(result.buffer, { name: result.fileName, description: result.altText })],
      } : {}),
    });
    if (result.status === "ready" && interaction.channelId) {
      registerChart([interaction.message.id], result.dataContext, interaction.channelId, interaction.user.id);
    }
  } catch (error) {
    logger.warn({ err: error }, "Research chart measure selection failed");
    if (interaction.deferred) {
      await interaction.followUp({ content: researchChartNotice(language, "render-failed"), ephemeral: true }).catch(() => null);
    } else {
      await interaction.reply({ content: researchChartNotice(language, "render-failed"), ephemeral: true }).catch(() => null);
    }
  }
  return true;
}

if (interaction.customId.startsWith("ai_chart_cancel:")) {
  const selectionId = interaction.customId.slice("ai_chart_cancel:".length);
  const language = getEffectiveLanguage(interaction.guildId, interaction.user.id);
  try {
    await interaction.deferUpdate();
    const result = cancelResearchChartMeasureSelection(selectionId, interaction.user.id);
    if (result === "forbidden") {
      await interaction.followUp({ content: researchChartMeasureCopy(language, "forbidden"), ephemeral: true });
      return true;
    }
    if (result === "expired") {
      await interaction.followUp({ content: researchChartMeasureCopy(language, "expired"), ephemeral: true });
      return true;
    }
    const previousAnswer = removeResearchChartMeasureQuestion(interaction.message.content);
    await interaction.message.edit({
      content: [previousAnswer, researchChartMeasureCopy(language, "cancelled")].filter(Boolean).join("\n\n"),
      components: [],
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    logger.warn({ err: error }, "Research chart measure selection cancellation failed");
    if (interaction.deferred) {
      await interaction.followUp({ content: researchChartMeasureCopy(language, "expired"), ephemeral: true }).catch(() => null);
    }
  }
  return true;
}

// ── AI research sources ────────────────────────────────────────────────
if (interaction.customId.startsWith("ai_sources:")) {
  const key = interaction.customId.slice("ai_sources:".length);
  const entry = getSearchSources(key);
  if (!entry) {
    await interaction.reply({
      content: "⏳ Ces sources ne sont plus disponibles. Relance la question pour effectuer une nouvelle recherche.",
      ephemeral: true,
    });
    return true;
  }
  if (interaction.user.id !== entry.userId) {
    await interaction.reply({
      content: "🔒 Seule la personne qui a posé la question peut voir ces sources.",
      ephemeral: true,
    });
    return true;
  }
  await interaction.reply({
    content: formatSearchSources(entry.results, getEffectiveLanguage(interaction.guildId, interaction.user.id)),
    ephemeral: true,
    flags: ["SuppressEmbeds"],
    allowedMentions: { parse: [] },
  });
  return true;
}
  return false;
}
