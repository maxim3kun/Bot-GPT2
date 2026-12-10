import { logger } from "../lib/logger";
import { startLogoGameFromButton } from "../games";
import { handleTierlistButton } from "./tierlist.js";
import { handleBlindtestButton } from "./blindtest.js";
import { handleMgButton } from "./milliongame.js";
import { handleShellGameButton } from "./shellgame.js";
import { handleCasinoButton } from "./casino.js";
import type { ButtonInteraction } from "./interaction-context.js";

// Game buttons: tier list, blind test, Million Game, shell game, casino
// blackjack, and Guess The Logo play-again.
// Extracted from the button pipeline without behaviour changes; returns
// true when the button was handled, false to let the next stage run.

export async function handleGameButtons(interaction: ButtonInteraction): Promise<boolean> {
// ── Tier list buttons ────────────────────────────────────────────────────
if (interaction.customId.startsWith("tl:")) {
  try { await handleTierlistButton(interaction); } catch (err) {
    logger.error({ err }, "tierlist button error");
    await interaction.reply({ content: "❌ Something went wrong.", ephemeral: true }).catch(() => null);
  }
  return true;
}

// ── Blind test buttons ───────────────────────────────────────────────────
if (interaction.customId.startsWith("bt:")) {
  try { await handleBlindtestButton(interaction); } catch (err) {
    logger.error({ err }, "blindtest button error");
    await interaction.reply({ content: "❌ Something went wrong.", ephemeral: true }).catch(() => null);
  }
  return true;
}

// ── Million Game buttons ─────────────────────────────────────────────────
if (interaction.customId.startsWith("mg:")) {
  try { await handleMgButton(interaction); } catch (err) {
    logger.error({ err }, "milliongame button error");
    await interaction.reply({ content: "❌ Something went wrong.", ephemeral: true }).catch(() => null);
  }
  return true;
}

// ── Shell Game buttons ────────────────────────────────────────────────────
if (interaction.customId.startsWith("sg:")) {
  try { await handleShellGameButton(interaction); } catch (err) {
    logger.error({ err }, "shellgame button error");
    await interaction.reply({ content: "❌ Something went wrong.", ephemeral: true }).catch(() => null);
  }
  return true;
}

if (interaction.customId.startsWith("casino:blackjack:")) {
  try { await handleCasinoButton(interaction); } catch (err) {
    logger.error({ err }, "casino button error");
    const errorReply = { content: "La partie n’a pas pu être mise à jour. Réessaie ou consulte `/casino solde`.", ephemeral: true };
    if (interaction.deferred || interaction.replied) {
      await interaction.followUp(errorReply).catch(() => null);
    } else {
      await interaction.reply(errorReply).catch(() => null);
    }
  }
  return true;
}
  return false;
}

export async function handleLogoAgainButton(interaction: ButtonInteraction): Promise<boolean> {
// ── Guess The Logo — Play Again buttons ──────────────────────────────────
if (interaction.customId.startsWith("logo_again_")) {
  const diff = interaction.customId.replace("logo_again_", "") as "easy" | "medium" | "hard";
  if (!["easy", "medium", "hard"].includes(diff)) return true;
  if (!interaction.channel) {
    await interaction.reply({ content: "❌ Channel not found.", ephemeral: true });
    return true;
  }
  await interaction.reply({ content: `🔄 New **${diff === "easy" ? "🟢 Easy" : diff === "medium" ? "🟡 Medium" : "🔴 Hard"}** game started!`, ephemeral: true });
  startLogoGameFromButton(interaction.channel, interaction.channelId, diff).catch((err) =>
    logger.error({ err }, "logo_again button error")
  );
  return true;
}
  return false;
}
