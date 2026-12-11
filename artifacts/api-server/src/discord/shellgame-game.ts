/** Déroulement du Shell Game : démarrage, résolution (gain/perte/timeout) et boutons. */

import path from "path";
import type { ButtonInteraction, ChatInputCommandInteraction } from "discord.js";
import { logger } from "../lib/logger.js";
import type { CasinoGameDoc } from "../lib/db.js";
import { MAX_GAME_WAGER } from "./game-economy-logic.js";
import {
  CasinoStorageUnavailableError,
  InsufficientCoinsError,
  casinoWallet,
  cancelAndRefundCasinoGame,
  completeCasinoSettlement,
  createCasinoGame,
  recoverUserCasinoGame,
  updateCasinoGame,
} from "./casino-store.js";
import { recoverOrphanedShellGame } from "./casino.js";
import { shellGameRevealAssetFilename } from "./shellgame-logic.js";
import {
  CHOICE_TIMEOUT, FALLBACK_DURATION, NUM_CUPS, sessions,
  type Difficulty, type SGSession,
} from "./shellgame-shared.js";
import { loadFile, pickRandomAnimation } from "./shellgame-assets.js";
import { grantLossConsolation, grantWinReward } from "./shellgame-rewards.js";
import {
  buildAnimEmbed, buildChoiceEmbed, buildCupButtons, buildLoseStep1Embed,
  buildLoseStep2Embed, buildTimeoutEmbed, buildWinEmbed,
} from "./shellgame-embeds.js";
import { getStats, saveStats } from "./shellgame-stats.js";

// ── Game start ────────────────────────────────────────────────────────────────

export async function startShellGame(interaction: ChatInputCommandInteraction): Promise<void> {
  if (!interaction.guildId) {
    await interaction.editReply("❌ Shell Game can only be played in a server.");
    return;
  }

  const userId = interaction.user.id;

  if (sessions.has(userId)) {
    await interaction.editReply("⚠️ You already have an active Shell Game! Finish it first.");
    return;
  }

  const wager = interaction.options.getInteger("mise") ?? 0;
  if (!Number.isSafeInteger(wager) || wager < 0 || wager > MAX_GAME_WAGER) {
    await interaction.editReply(`La mise facultative doit être comprise entre 0 et ${MAX_GAME_WAGER.toLocaleString("fr-FR")} pièces.`);
    return;
  }
  const gameId = interaction.id;
  const difficulty = (interaction.options.getString("difficulty") ?? "easy") as Difficulty;
  const numCups = NUM_CUPS[difficulty];

  // Pick a random animation
  let animDir: string;
  let winningCup: number;
  let durationMs: number;
  try {
    ({ dir: animDir, winningCup, durationMs } = await pickRandomAnimation(difficulty));
  } catch (err) {
    logger.error({ err }, "shellgame: pickRandomAnimation failed");
    await interaction.editReply("❌ Shell Game assets are not ready. Please wait a moment and try again.");
    return;
  }

  try {
    await recoverUserCasinoGame(userId);
    if (!await casinoWallet.lockGame(userId, gameId)) {
      await interaction.editReply("Tu as déjà une partie avec mise en cours. Termine-la avant d’en lancer une autre.");
      return;
    }
    const game: CasinoGameDoc = {
      _id: gameId,
      userId,
      guildId: interaction.guildId,
      username: interaction.user.displayName,
      game: "shellgame",
      wager,
      status: "starting",
      revision: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    if (!await createCasinoGame(game)) throw new Error("Shell Game record already exists.");
    if (wager > 0) await casinoWallet.change(userId, -wager, `wager:${gameId}`);
    const activated = await updateCasinoGame(gameId, { status: "active", revision: 1 }, "starting", 0);
    if (!activated) throw new Error("Shell Game wager could not be activated.");
  } catch (err) {
    await cancelAndRefundCasinoGame(gameId, userId, "Could not start; wager returned.").catch(() => null);
    await casinoWallet.unlockGame(userId, gameId).catch(() => null);
    if (err instanceof InsufficientCoinsError) {
      await interaction.editReply(`Solde insuffisant : tu as **${err.balance.toLocaleString("fr-FR")}** pièces.`);
      return;
    }
    if (err instanceof CasinoStorageUnavailableError) {
      await interaction.editReply("Le portefeuille de pièces est indisponible. Aucune partie n’a été lancée.");
      return;
    }
    logger.error({ err }, "shellgame: economy setup failed");
    await interaction.editReply("La partie n’a pas pu être enregistrée. Aucune mise n’a été prélevée.");
    return;
  }

  const session: SGSession = {
    userId,
    username: interaction.user.displayName,
    guildId: interaction.guildId,
    gameId,
    wager,
    difficulty,
    numCups,
    animationDir: animDir,
    winningCup,
    phase: "shuffle",
    interaction,
    active: true,
  };
  sessions.set(userId, session);

  // ── Step 1: Send combined animation.gif immediately (no delay) ────────────
  const animGif = await loadFile(path.join(animDir, "animation.gif"));
  const animFiles = animGif ? [{ attachment: animGif, name: "animation.gif" }] : [];

  try {
    const sent = await interaction.editReply({
      embeds: [buildAnimEmbed(session)],
      files: animFiles,
    });
    await updateCasinoGame(gameId, { messageId: sent.id });
  } catch (err) {
    logger.error({ err }, "shellgame: anim send failed");
    sessions.delete(userId);
    await cancelAndRefundCasinoGame(gameId, userId, "The animation could not be sent; wager returned.").catch(() => null);
    return;
  }

  // Validate durationMs before using it in setTimeout (guard against bad metadata)
  const safeDelay = Number.isFinite(durationMs) && durationMs > 0 && durationMs < 60_000
    ? durationMs
    : FALLBACK_DURATION[difficulty];

  // ── Step 2: After the GIF has played out, show the static final image + buttons ──
  session.shuffleTimer = setTimeout(async () => {
    if (!session.active) return;
    session.phase = "choice";

    const finalPng = await loadFile(path.join(animDir, "final.png"));
    const finalFiles = finalPng ? [{ attachment: finalPng, name: "final.png" }] : [];

    try {
      await interaction.editReply({
        embeds: [buildChoiceEmbed(session)],
        files: finalFiles,
        components: buildCupButtons(numCups, false, gameId),
      });
    } catch (err) {
      logger.error({ err }, "shellgame: choice edit failed — cleaning up session");
      session.active = false;
      sessions.delete(userId);
      await cancelAndRefundCasinoGame(gameId, userId, "The choice could not be shown; wager returned.").catch(refundError => {
        logger.error({ err: refundError, gameId }, "shellgame: failed to refund after choice message error");
      });
      return;
    }

    // ── Auto-timeout after CHOICE_TIMEOUT ───────────────────────────────
    session.choiceTimer = setTimeout(async () => {
      if (!session.active || session.phase !== "choice") return;
      await finishGame(session, null);
    }, CHOICE_TIMEOUT);

  }, safeDelay);
}

// ── Game finish ───────────────────────────────────────────────────────────────

async function finishGame(session: SGSession, chosenCup: number | null): Promise<void> {
  if (!session.active) return;
  session.active = false;
  session.phase = "reveal";
  sessions.delete(session.userId);

  if (session.choiceTimer) clearTimeout(session.choiceTimer);
  if (session.shuffleTimer) clearTimeout(session.shuffleTimer);

  const { interaction, winningCup, animationDir, difficulty, userId } = session;
  const stats = await getStats(userId);
  stats.gamesPlayed++;
  stats.lastPlayed = new Date();

  // Timeout: no choice was made
  if (chosenCup === null) {
    await saveStats(stats);
    let refunded = false;
    try {
      refunded = await cancelAndRefundCasinoGame(session.gameId, userId, "The player did not choose in time; wager returned.");
    } catch (err) {
      logger.error({ err, gameId: session.gameId }, "shellgame: timeout refund failed");
    }

    const revealGif = await loadFile(path.join(animationDir, shellGameRevealAssetFilename("lose")));
    const revealFiles = revealGif ? [{ attachment: revealGif, name: "reveal.gif" }] : [];
    try {
      await interaction.editReply({
        embeds: [buildTimeoutEmbed(session, winningCup, refunded)],
        files: revealFiles,
        components: buildCupButtons(session.numCups, true, session.gameId),
      });
    } catch (err) { logger.error({ err }, "shellgame: timeout reveal failed"); }
    return;
  }

  const isWin = chosenCup === winningCup;

  if (isWin) {
    // ── WIN ──────────────────────────────────────────────────────────────
    stats.wins++;
    stats.currentStreak++;
    if (stats.currentStreak > stats.bestStreak) stats.bestStreak = stats.currentStreak;

    const reward = await grantWinReward(userId, stats, difficulty);
    stats.dailyRewardsClaimed++;
    await saveStats(stats);
    const coinReward = reward.type === "coins" || reward.type === "jackpot" ? (reward.amount ?? 0) : 0;
    let coinsSettled = false;
    try {
      const settledGame = await completeCasinoSettlement(session.gameId, {
        payout: session.wager * 2 + coinReward,
        netCoins: session.wager + coinReward,
        result: "win",
        won: true,
      });
      session.dailyPlayRewardCoins = settledGame.dailyPlayRewardCoins ?? 0;
      coinsSettled = true;
    } catch (err) {
      logger.error({ err, gameId: session.gameId }, "shellgame: win payout settlement failed");
    }

    const revealGif = await loadFile(path.join(animationDir, shellGameRevealAssetFilename("win")));
    const revealFiles = revealGif ? [{ attachment: revealGif, name: "reveal.gif" }] : [];
    try {
      await interaction.editReply({
        embeds: [buildWinEmbed(session, chosenCup, reward, coinsSettled)],
        files: revealFiles,
        components: buildCupButtons(session.numCups, true, session.gameId),
      });
    } catch (err) { logger.error({ err }, "shellgame: win reveal failed"); }

  } else {
    // ── LOSE ─────────────────────────────────────────────────────────────
    stats.losses++;
    stats.currentStreak = 0;

    // Grant consolation XP (not from reward table — rewards are win-only per spec)
    const consolation = grantLossConsolation(stats, difficulty);
    await saveStats(stats);
    let coinsSettled = false;
    try {
      const settledGame = await completeCasinoSettlement(session.gameId, {
        payout: 0,
        netCoins: -session.wager,
        result: "lose",
        won: false,
      });
      session.dailyPlayRewardCoins = settledGame.dailyPlayRewardCoins ?? 0;
      coinsSettled = true;
    } catch (err) {
      logger.error({ err, gameId: session.gameId }, "shellgame: loss settlement failed");
    }

    // Step 1: Show the chosen (wrong) cup revealed as empty
    try {
      await interaction.editReply({
        embeds: [buildLoseStep1Embed(session, chosenCup)],
        files: [],
        components: buildCupButtons(session.numCups, true, session.gameId),
      });
    } catch (err) { logger.error({ err }, "shellgame: lose step1 failed"); }

    // Step 2: After 1.5s, reveal the winning cup with ball
    await new Promise(r => setTimeout(r, 1500));

    const revealGif = await loadFile(path.join(animationDir, shellGameRevealAssetFilename("lose")));
    const revealFiles = revealGif ? [{ attachment: revealGif, name: "reveal.gif" }] : [];
    try {
      await interaction.editReply({
        embeds: [buildLoseStep2Embed(session, chosenCup, winningCup, consolation, coinsSettled)],
        files: revealFiles,
        components: buildCupButtons(session.numCups, true, session.gameId),
      });
    } catch (err) { logger.error({ err }, "shellgame: lose step2 failed"); }
  }
}

// ── Button handler ────────────────────────────────────────────────────────────

export async function handleShellGameButton(interaction: ButtonInteraction): Promise<void> {
  const userId = interaction.user.id;
  const session = sessions.get(userId);
  const customParts = interaction.customId.split(":");
  const gameId = customParts.length >= 4 ? customParts[2] : undefined;

  // Not the session owner
  if (!session) {
    if (gameId) {
      const refunded = await recoverOrphanedShellGame(gameId, userId).catch(() => false);
      if (refunded) {
        await interaction.reply({
          content: "La partie a été interrompue par un redémarrage. Son solde a été régularisé; si elle n’était pas terminée, la mise a été rendue.",
          ephemeral: true,
        });
        return;
      }
    }
    await interaction.reply({
      content: "❌ You don't have an active Shell Game. Start one with `/shellgame`!",
      ephemeral: true,
    });
    return;
  }

  // Wrong player
  if (session.userId !== userId) {
    await interaction.reply({
      content: "❌ This is not your game! Start your own with `/shellgame`.",
      ephemeral: true,
    });
    return;
  }
  if (gameId && gameId !== session.gameId) {
    await interaction.reply({ content: "Ce bouton correspond à une ancienne partie.", ephemeral: true });
    return;
  }

  // Not in choice phase yet
  if (session.phase !== "choice") {
    await interaction.reply({
      content: "⏳ The shuffle isn't done yet — wait for the buttons to appear!",
      ephemeral: true,
    });
    return;
  }

  // Parse chosen cup from customId: "sg:cup:N"
  const parts = interaction.customId.split(":");
  const chosenCup = parseInt(parts[3] ?? parts[2] ?? "0", 10);
  if (!chosenCup || chosenCup < 1 || chosenCup > session.numCups) {
    await interaction.reply({ content: "❌ Invalid cup choice.", ephemeral: true });
    return;
  }

  // Acknowledge button immediately (no loading spinner)
  await interaction.deferUpdate();

  // Process the choice
  await finishGame(session, chosenCup);
}
