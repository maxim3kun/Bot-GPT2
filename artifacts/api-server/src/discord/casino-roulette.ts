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
import { getEffectiveLanguage } from "./effective-language.js";

export type CasinoRouletteMessage =
  | "unknownBet" | "numberRequired" | "numberRange" | "numberOnly"
  | "gameInProgress" | "notSaved" | "alreadySettled" | "rejected"
  | "cancelled" | "cannotResume";

const ROULETTE_MESSAGES: Record<CasinoRouletteMessage, { fr: string; en: string }> = {
  unknownBet: { fr: "Ce type de pari n’est pas reconnu.", en: "That bet type isn't recognized." },
  numberRequired: {
    fr: "Pour miser sur un numéro, indique aussi `numero` entre 0 et 36.",
    en: "To bet on a number, also provide `numero` between 0 and 36.",
  },
  numberRange: { fr: "Le numéro doit être compris entre 0 et 36.", en: "The number must be between 0 and 36." },
  numberOnly: {
    fr: "L’option `numero` ne s’utilise que pour un pari sur un numéro.",
    en: "The `numero` option is only for betting on a number.",
  },
  gameInProgress: {
    fr: "Tu as déjà une partie en cours. Termine-la avant d’en lancer une autre.",
    en: "You already have a game in progress. Finish it before starting another.",
  },
  notSaved: {
    fr: "Cette partie n’a pas pu être enregistrée. Aucune mise n’a été prélevée.",
    en: "This game couldn't be saved. No wager was taken.",
  },
  alreadySettled: {
    fr: "🎡 Cette partie est déjà réglée. Consulte `/casino solde` pour ton solde privé.",
    en: "🎡 This game is already settled. Check `/casino solde` for your private balance.",
  },
  rejected: { fr: "Mise refusée : ton solde était insuffisant.", en: "Wager refused: your balance was insufficient." },
  cancelled: {
    fr: "Cette partie a été annulée et sa mise a été rendue.",
    en: "This game was cancelled and its wager was refunded.",
  },
  cannotResume: { fr: "Cette partie ne peut plus être reprise.", en: "This game can no longer be resumed." },
};

export function casinoRouletteReply(message: CasinoRouletteMessage, french = true): string {
  return ROULETTE_MESSAGES[message][french ? "fr" : "en"];
}

export async function playRoulette(interaction: ChatInputCommandInteraction): Promise<void> {
  const french = getEffectiveLanguage(interaction.guildId, interaction.user.id) === "fr";
  const wager = interaction.options.getInteger("mise", true);
  const wagerError = validateWager(wager, french);
  if (wagerError) { await interaction.editReply(wagerError); return; }

  const bet = interaction.options.getString("pari", true) as RouletteBet;
  if (!["red", "black", "odd", "even", "number"].includes(bet)) {
    await interaction.editReply(casinoRouletteReply("unknownBet", french));
    return;
  }
  const chosenNumber = interaction.options.getInteger("numero") ?? undefined;
  if (bet === "number" && chosenNumber === undefined) {
    await interaction.editReply(casinoRouletteReply("numberRequired", french));
    return;
  }
  if (chosenNumber !== undefined && (chosenNumber < 0 || chosenNumber > 36)) {
    await interaction.editReply(casinoRouletteReply("numberRange", french));
    return;
  }
  if (bet !== "number" && chosenNumber !== undefined) {
    await interaction.editReply(casinoRouletteReply("numberOnly", french));
    return;
  }

  const gameId = interaction.id;
  if (!await casinoWallet.lockGame(interaction.user.id, gameId)) {
    await interaction.editReply(casinoRouletteReply("gameInProgress", french));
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
      await interaction.editReply(casinoRouletteReply("notSaved", french));
      return;
    }
    if (stored.status === "settled") {
      await casinoWallet.unlockGame(interaction.user.id, gameId);
      await interaction.editReply(casinoRouletteReply("alreadySettled", french));
      return;
    }
    if (stored.status === "rejected") {
      await casinoWallet.unlockGame(interaction.user.id, gameId);
      await interaction.editReply(casinoRouletteReply("rejected", french));
      return;
    }
    if (stored.status === "cancelled") {
      await casinoWallet.unlockGame(interaction.user.id, gameId);
      await interaction.editReply(casinoRouletteReply("cancelled", french));
      return;
    }
    if (stored.status !== "starting" && stored.status !== "settling") {
      await interaction.editReply(casinoRouletteReply("cannotResume", french));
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
        french,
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
      await interaction.editReply(french ? `Solde insuffisant : tu as **${formatCoins(error.balance, french)}**.` : `Insufficient balance: you have **${formatCoins(error.balance, french)}**.`);
      return;
    }
    if (!stored) await casinoWallet.unlockGame(interaction.user.id, gameId).catch(() => null);
    throw error;
  }
}
