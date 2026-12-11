import { logger } from "../lib/logger";
import { handleConsentButton, handleGeminiDirectConsentButton, handleGeminiRoutingConsentButton, handleMemoryConsentButton } from "./ai-consent.js";
import type { ButtonInteraction } from "./interaction-context.js";
import { acknowledgeInteractionError } from "./interaction-error-reply.js";

// AI consent buttons: general, Gemini routing, Gemini direct and memory.
// Extracted from the button pipeline without behaviour changes; returns
// true when the button was handled, false to let the next stage run.

export async function handleAiConsentButtons(interaction: ButtonInteraction): Promise<boolean> {
// ── AI consent buttons ───────────────────────────────────────────────────
if (interaction.customId.startsWith("ai_consent:")) {
  try { await handleConsentButton(interaction); } catch (err) { logger.error({ err }, "ai_consent button error"); await acknowledgeInteractionError(interaction); }
  return true;
}

if (interaction.customId.startsWith("ai_gemini_consent:")) {
  try { await handleGeminiRoutingConsentButton(interaction); } catch (err) { logger.error({ err }, "ai_gemini_consent button error"); await acknowledgeInteractionError(interaction); }
  return true;
}

if (interaction.customId.startsWith("ai_gemini_direct_consent:")) {
  try { await handleGeminiDirectConsentButton(interaction); } catch (err) { logger.error({ err }, "ai_gemini_direct_consent button error"); await acknowledgeInteractionError(interaction); }
  return true;
}

if (interaction.customId.startsWith("ai_memory_consent:")) {
  try { await handleMemoryConsentButton(interaction); } catch (err) { logger.error({ err }, "ai_memory_consent button error"); await acknowledgeInteractionError(interaction); }
  return true;
}
  return false;
}
