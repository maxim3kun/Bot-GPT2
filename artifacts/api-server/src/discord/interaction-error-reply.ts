import { MessageFlags } from "discord.js";
import { logger } from "../lib/logger.js";
import { getEffectiveLanguage } from "./effective-language.js";

// Shared acknowledgement for failed component interactions.
//
// Several button handlers used to swallow errors after logging them (the
// user only saw Discord's generic "interaction failed"), reply in English
// only, or call reply() on an interaction that was already deferred or
// answered, which throws again. This helper always acknowledges exactly
// once, in the user's effective language, without leaking the raw error.

export interface AcknowledgeableInteraction {
  guildId: string | null;
  user: { id: string };
  replied: boolean;
  deferred: boolean;
  reply(payload: { content: string; flags: MessageFlags.Ephemeral }): Promise<unknown>;
  followUp(payload: { content: string; flags: MessageFlags.Ephemeral }): Promise<unknown>;
}

export function interactionErrorMessage(french: boolean): string {
  return french
    ? "❌ Une erreur est survenue. Réessaie dans quelques instants ; si ça persiste, préviens un administrateur."
    : "❌ Something went wrong. Please try again in a moment; if it keeps happening, let an admin know.";
}

/**
 * Acknowledge a failed interaction with a clear FR/EN message. Uses
 * followUp when the interaction was already deferred or answered (a second
 * reply() would throw), reply() otherwise. Never throws: if Discord refuses
 * the acknowledgement too (expired token, missing access), it is logged.
 */
export async function acknowledgeInteractionError(
  interaction: AcknowledgeableInteraction,
  french: boolean = getEffectiveLanguage(interaction.guildId, interaction.user.id) === "fr",
): Promise<void> {
  const payload: { content: string; flags: MessageFlags.Ephemeral } = { content: interactionErrorMessage(french), flags: MessageFlags.Ephemeral };
  try {
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp(payload);
    } else {
      await interaction.reply(payload);
    }
  } catch (err) {
    logger.warn({ err }, "Could not acknowledge failed interaction");
  }
}

/**
 * Run a button handler; on failure, log with its customId prefix and
 * acknowledge the user instead of letting the error escape as an unhandled
 * rejection with no visible feedback.
 */
export async function guardButtonInteraction<T extends AcknowledgeableInteraction & { customId: string }>(
  interaction: T,
  run: () => Promise<void>,
): Promise<void> {
  return guardComponentInteraction(interaction, run);
}

/**
 * Same guarantee for dropdown-menu (and any component) collectors: a handler
 * failure is logged and acknowledged FR/EN instead of escaping the collector
 * as an unhandled rejection with Discord's generic failure message.
 */
export async function guardComponentInteraction<T extends AcknowledgeableInteraction & { customId: string }>(
  interaction: T,
  run: () => Promise<void>,
): Promise<void> {
  try {
    await run();
  } catch (err) {
    logger.error(
      { err, customId: interaction.customId.split(":")[0] },
      "Component interaction failed",
    );
    await acknowledgeInteractionError(interaction);
  }
}

/**
 * Answer an autocomplete interaction, swallowing failures: respond() throws
 * when the interaction already expired or was answered, and an unguarded
 * throw in a catch block becomes an unhandled rejection.
 */
export async function safeAutocompleteRespond<T>(
  interaction: { respond(choices: T[]): Promise<unknown> },
  choices: T[],
): Promise<void> {
  try {
    await interaction.respond(choices);
  } catch (err) {
    logger.debug({ err }, "Autocomplete response could not be sent");
  }
}
