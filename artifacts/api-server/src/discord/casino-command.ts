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

function replyBalance(balance: number): string {
  return `🪙 Solde global : **${formatCoins(balance)}**. Réclame \`/casino quotidien\` pour 200 pièces, gagne **${DAILY_PLAY_REWARD_COINS} pièces** après ta première partie terminée de la journée, et consulte \`/casino defis\` pour les défis de jeu.`;
}

export async function handleCasinoCommand(interaction: ChatInputCommandInteraction): Promise<void> {
  if (!interaction.guildId) {
    await interaction.editReply("Les jeux avec pièces sont disponibles uniquement dans un serveur.");
    return;
  }

  try {
    const action = interaction.options.getSubcommand();
    const group = interaction.options.getSubcommandGroup(false);
    if (group !== "surnom") await recoverUserCasinoGame(interaction.user.id);
    if (action === "solde") {
      await interaction.editReply(replyBalance(await casinoWallet.balance(interaction.user.id)));
    } else if (action === "quotidien") {
      const result = await casinoWallet.claimDaily(interaction.user.id, `daily:${interaction.id}`);
      if (result.status === "claimed") {
        await interaction.editReply(`🎁 +${DAILY_GAME_COINS} pièces gratuites ! Ton solde est maintenant de **${formatCoins(result.balance)}**.`);
      } else {
        await interaction.editReply(`Tu as déjà pris tes pièces quotidiennes. Reviens <t:${Math.floor(result.nextAt.getTime() / 1000)}:R>.`);
      }
    } else if (action === "defis") {
      await showGameChallenges(interaction);
    } else if (action === "reclamer") {
      const cadence = interaction.options.getString("periode", true) as GameChallengeCadence;
      if (cadence !== "daily" && cadence !== "weekly") {
        await interaction.editReply("Cette période de défi n’est pas reconnue.");
        return;
      }
      await claimGameChallenge(interaction, cadence, interaction.options.getBoolean("bonus") ?? false);
    } else if (action === "tip") {
      const amount = interaction.options.getInteger("montant", true);
      const tipError = validateCasinoTipAmount(amount);
      if (tipError) {
        await interaction.editReply(tipError);
        return;
      }
      const result = await casinoWallet.tip(interaction.user.id, amount, `tip:${interaction.id}`);
      const duplicateNotice = result.applied ? "" : " (ce tip était déjà enregistré)";
      await interaction.editReply(
        `Merci pour ton tip virtuel de **${amount.toLocaleString("fr-FR")} pièces**${duplicateNotice}. Je le garde en mémoire comme geste de soutien et je pourrai m’en souvenir si on en reparle. ` +
        `Tu as donné **${result.totalTipCoins.toLocaleString("fr-FR")} pièces** au total et ton solde est de **${formatCoins(result.balance)}**. ` +
        `Ça ne modifie pas réellement mes capacités d’IA et ne paie aucun service.`,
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
      await interaction.editReply("Action inconnue. Essaie `/casino solde`.");
    }
  } catch (error) {
    if (error instanceof InsufficientCoinsError) {
      await interaction.editReply(`Solde insuffisant : tu as **${formatCoins(error.balance)}**.`);
      return;
    }
    if (error instanceof CasinoStorageUnavailableError) {
      await interaction.editReply("La banque de pièces est temporairement indisponible. Réessaie quand le stockage sera rétabli.");
      return;
    }
    throw error;
  }
}
