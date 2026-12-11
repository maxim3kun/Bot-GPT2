import type { ChatInputCommandInteraction } from "discord.js";
import {
  buildRouletteResultEmbed,
  formatCasinoCoins as formatCoins,
} from "./casino-visuals.js";
import type { CasinoGameDoc } from "../lib/db.js";
import {
  InsufficientCoinsError,
  casinoWallet,
  completeCasinoSettlement,
  createCasinoGame,
  findCasinoGame,
  updateCasinoGame,
} from "./casino-store.js";
import {
  roulettePayout,
  spinRoulette,
  type RouletteBet,
} from "./game-economy-logic.js";
import { makeBaseGame, validateWager } from "./casino-shared.js";

export async function playRoulette(interaction: ChatInputCommandInteraction): Promise<void> {
  const wager = interaction.options.getInteger("mise", true);
  const wagerError = validateWager(wager);
  if (wagerError) { await interaction.editReply(wagerError); return; }

  const bet = interaction.options.getString("pari", true) as RouletteBet;
  if (!["red", "black", "odd", "even", "number"].includes(bet)) {
    await interaction.editReply("Ce type de pari n’est pas reconnu.");
    return;
  }
  const chosenNumber = interaction.options.getInteger("numero") ?? undefined;
  if (bet === "number" && chosenNumber === undefined) {
    await interaction.editReply("Pour miser sur un numéro, indique aussi `numero` entre 0 et 36.");
    return;
  }
  if (chosenNumber !== undefined && (chosenNumber < 0 || chosenNumber > 36)) {
    await interaction.editReply("Le numéro doit être compris entre 0 et 36.");
    return;
  }
  if (bet !== "number" && chosenNumber !== undefined) {
    await interaction.editReply("L’option `numero` ne s’utilise que pour un pari sur un numéro.");
    return;
  }

  const gameId = interaction.id;
  if (!await casinoWallet.lockGame(interaction.user.id, gameId)) {
    await interaction.editReply("Tu as déjà une partie en cours. Termine-la avant d’en lancer une autre.");
    return;
  }
  const result = spinRoulette();
  const settlement = roulettePayout(wager, bet, result, chosenNumber);
  const game = makeBaseGame(gameId, interaction.user.id, interaction.guildId!, interaction.user.displayName, "roulette", wager, {
    bet, chosenNumber: chosenNumber ?? null, resultNumber: result,
  });
  game.payout = settlement.payout;
  game.netCoins = settlement.netCoins;
  game.result = `number:${result}`;
  game.won = settlement.won;
  let stored: CasinoGameDoc | null = null;
  try {
    const created = await createCasinoGame(game);
    stored = created ? game : await findCasinoGame(gameId, interaction.user.id);
    if (!stored || stored.game !== "roulette") {
      await casinoWallet.unlockGame(interaction.user.id, gameId);
      await interaction.editReply("Cette partie n’a pas pu être enregistrée. Aucune mise n’a été prélevée.");
      return;
    }
    if (stored.status === "settled") {
      await casinoWallet.unlockGame(interaction.user.id, gameId);
      await interaction.editReply("🎡 Cette partie est déjà réglée. Consulte `/casino solde` pour ton solde privé.");
      return;
    }
    if (stored.status === "rejected") {
      await casinoWallet.unlockGame(interaction.user.id, gameId);
      await interaction.editReply("Mise refusée : ton solde était insuffisant.");
      return;
    }
    if (stored.status === "cancelled") {
      await casinoWallet.unlockGame(interaction.user.id, gameId);
      await interaction.editReply("Cette partie a été annulée et sa mise a été rendue.");
      return;
    }
    if (stored.status !== "starting" && stored.status !== "settling") {
      await interaction.editReply("Cette partie ne peut plus être reprise.");
      return;
    }
    if (stored.status === "starting") {
      await casinoWallet.change(interaction.user.id, -stored.wager, `wager:${gameId}`);
    }
    const actualResult = Number(stored.state?.resultNumber);
    const actualBet = stored.state?.bet as RouletteBet;
    if (!Number.isInteger(actualResult) || !["red", "black", "odd", "even", "number"].includes(actualBet)) {
      throw new Error("Invalid saved roulette result.");
    }
    const actualNumber = typeof stored.state?.chosenNumber === "number" ? stored.state.chosenNumber : undefined;
    const settledGame = await completeCasinoSettlement(gameId, {
      payout: stored.payout ?? 0,
      netCoins: stored.netCoins ?? 0,
      result: stored.result ?? `number:${actualResult}`,
      won: stored.won ?? false,
    });
    await interaction.editReply({
      embeds: [buildRouletteResultEmbed({
        number: actualResult,
        bet: actualBet,
        chosenNumber: actualNumber,
        wager: stored.wager,
        netCoins: settledGame.netCoins ?? 0,
        won: settledGame.won ?? false,
        dailyPlayRewardCoins: settledGame.dailyPlayRewardCoins,
      })],
    });
  } catch (error) {
    if (error instanceof InsufficientCoinsError) {
      if (stored?.status === "starting") {
        await updateCasinoGame(gameId, {
          status: "rejected",
          result: "Insufficient balance",
          revision: stored.revision + 1,
        }, "starting", stored.revision);
      }
      await casinoWallet.unlockGame(interaction.user.id, gameId);
      await interaction.editReply(`Solde insuffisant : tu as **${formatCoins(error.balance)}**.`);
      return;
    }
    if (!stored) await casinoWallet.unlockGame(interaction.user.id, gameId).catch(() => null);
    throw error;
  }
}
