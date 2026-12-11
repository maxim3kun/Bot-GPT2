import type { ChatInputCommandInteraction } from "discord.js";
import { formatCasinoCoins as formatCoins } from "./casino-visuals.js";
import {
  CasinoStorageUnavailableError,
  InsufficientCoinsError,
  casinoWallet,
  recoverUserCasinoGame,
} from "./casino-store.js";
import {
  DAILY_GAME_COINS,
  DAILY_PLAY_REWARD_COINS,
  type GameChallengeCadence,
} from "./game-economy-logic.js";
import {
  handleCasinoShopCommand,
  validateCasinoTipAmount,
} from "./casino-shop.js";
import { handleCasinoNicknameCommand } from "./casino-nickname-shop.js";
import { claimGameChallenge, showGameChallenges } from "./casino-challenges.js";
import { showLeaderboard } from "./casino-leaderboard.js";
import { playRoulette } from "./casino-roulette.js";
import { startBlackjack } from "./casino-blackjack.js";
import { getEffectiveLanguage } from "./effective-language.js";

export function casinoBalanceReply(balance: number, french = true): string {
  return french
    ? `🪙 Solde global : **${formatCoins(balance, french)}**. Réclame \`/casino quotidien\` pour 200 pièces, gagne **${DAILY_PLAY_REWARD_COINS} pièces** après ta première partie terminée de la journée, et consulte \`/casino defis\` pour les défis de jeu.`
    : `🪙 Global balance: **${formatCoins(balance, french)}**. Claim \`/casino quotidien\` for ${DAILY_GAME_COINS} coins, earn **${DAILY_PLAY_REWARD_COINS} coins** after your first finished game of the day, and check \`/casino defis\` for game challenges.`;
}

export function casinoDailyClaimedReply(balance: number, french = true): string {
  return french
    ? `🎁 +${DAILY_GAME_COINS} pièces gratuites ! Ton solde est maintenant de **${formatCoins(balance, french)}**.`
    : `🎁 +${DAILY_GAME_COINS} free coins! Your balance is now **${formatCoins(balance, french)}**.`;
}

export function casinoDailyAlreadyReply(nextAt: Date, french = true): string {
  const when = `<t:${Math.floor(nextAt.getTime() / 1000)}:R>`;
  return french
    ? `Tu as déjà pris tes pièces quotidiennes. Reviens ${when}.`
    : `You already claimed your daily coins. Come back ${when}.`;
}

export function casinoTipReply(
  amount: number,
  totalTipCoins: number,
  balance: number,
  applied: boolean,
  french = true,
): string {
  if (french) {
    const duplicateNotice = applied ? "" : " (ce tip était déjà enregistré)";
    return `Merci pour ton tip virtuel de **${formatCoins(amount, french)}**${duplicateNotice}. Je le garde en mémoire comme geste de soutien et je pourrai m’en souvenir si on en reparle. ` +
      `Tu as donné **${formatCoins(totalTipCoins, french)}** au total et ton solde est de **${formatCoins(balance, french)}**. ` +
      `Ça ne modifie pas réellement mes capacités d’IA et ne paie aucun service.`;
  }
  const duplicateNotice = applied ? "" : " (this tip was already recorded)";
  return `Thanks for your virtual tip of **${formatCoins(amount, french)}**${duplicateNotice}. I'll keep it in memory as a gesture of support and may remember it if it comes up again. ` +
    `You've given **${formatCoins(totalTipCoins, french)}** in total and your balance is **${formatCoins(balance, french)}**. ` +
    `It doesn't actually change my AI capabilities or pay for any service.`;
}

export async function handleCasinoCommand(interaction: ChatInputCommandInteraction): Promise<void> {
  const french = getEffectiveLanguage(interaction.guildId, interaction.user.id) === "fr";
  if (!interaction.guildId) {
    await interaction.editReply(french
      ? "Les jeux avec pièces sont disponibles uniquement dans un serveur."
      : "Coin games are only available inside a server.");
    return;
  }

  try {
    const action = interaction.options.getSubcommand();
    const group = interaction.options.getSubcommandGroup(false);
    if (group !== "surnom") await recoverUserCasinoGame(interaction.user.id);
    if (action === "solde") {
      await interaction.editReply(casinoBalanceReply(await casinoWallet.balance(interaction.user.id), french));
    } else if (action === "quotidien") {
      const result = await casinoWallet.claimDaily(interaction.user.id, `daily:${interaction.id}`);
      if (result.status === "claimed") {
        await interaction.editReply(casinoDailyClaimedReply(result.balance, french));
      } else {
        await interaction.editReply(casinoDailyAlreadyReply(result.nextAt, french));
      }
    } else if (action === "defis") {
      await showGameChallenges(interaction);
    } else if (action === "reclamer") {
      const cadence = interaction.options.getString("periode", true) as GameChallengeCadence;
      if (cadence !== "daily" && cadence !== "weekly") {
        await interaction.editReply(french
          ? "Cette période de défi n’est pas reconnue."
          : "That challenge period isn't recognized.");
        return;
      }
      await claimGameChallenge(interaction, cadence, interaction.options.getBoolean("bonus") ?? false);
    } else if (action === "tip") {
      const amount = interaction.options.getInteger("montant", true);
      const tipError = validateCasinoTipAmount(amount, french);
      if (tipError) {
        await interaction.editReply(tipError);
        return;
      }
      const result = await casinoWallet.tip(interaction.user.id, amount, `tip:${interaction.id}`);
      await interaction.editReply(
        casinoTipReply(amount, result.totalTipCoins, result.balance, result.applied, french),
      );
    } else if (group === "boutique") {
      await handleCasinoShopCommand(interaction);
    } else if (group === "surnom") {
      await handleCasinoNicknameCommand(interaction);
    } else if (action === "classement") {
      await showLeaderboard(interaction);
    } else if (action === "roulette") {
      await playRoulette(interaction);
    } else if (action === "blackjack") {
      await startBlackjack(interaction);
    } else {
      await interaction.editReply(french
        ? "Action inconnue. Essaie `/casino solde`."
        : "Unknown action. Try `/casino solde`.");
    }
  } catch (error) {
    if (error instanceof InsufficientCoinsError) {
      await interaction.editReply(french
        ? `Solde insuffisant : tu as **${formatCoins(error.balance, french)}**.`
        : `Insufficient balance: you have **${formatCoins(error.balance, french)}**.`);
      return;
    }
    if (error instanceof CasinoStorageUnavailableError) {
      await interaction.editReply(french
        ? "La banque de pièces est temporairement indisponible. Réessaie quand le stockage sera rétabli."
        : "The coin bank is temporarily unavailable. Try again once storage is back.");
      return;
    }
    throw error;
  }
}
