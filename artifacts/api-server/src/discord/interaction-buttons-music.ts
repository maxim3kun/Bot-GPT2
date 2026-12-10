import { logger } from "../lib/logger";
import { handleDjButton } from "./dj.js";
import { handleSoundboardButton } from "./soundboard.js";
import type { ButtonInteraction } from "./interaction-context.js";

// DJ console and soundboard buttons.
// Extracted from the button pipeline without behaviour changes; returns
// true when the button was handled, false to let the next stage run.

export async function handleDjAndSoundboardButtons(interaction: ButtonInteraction): Promise<boolean> {
// ── DJ Console buttons ───────────────────────────────────────────────────
if (interaction.customId.startsWith("dj:")) {
  try {
    await handleDjButton(interaction);
  } catch (err) {
    logger.error({ err }, "dj button error");
    await interaction.reply({ content: "❌ Something went wrong.", ephemeral: true }).catch(() => null);
  }
  return true;
}

// ── Soundboard buttons ───────────────────────────────────────────────────
if (interaction.customId.startsWith("sb:")) {
  try {
    await handleSoundboardButton(interaction);
  } catch (err) {
    logger.error({ err }, "soundboard button error");
    await interaction.reply({ content: "❌ Something went wrong.", ephemeral: true }).catch(() => null);
  }
  return true;
}
  return false;
}
