import type { ChatInputCommandInteraction } from "discord.js";
import { formatCasinoCoins as formatCoins } from "./casino-visuals.js";
import { casinoWallet } from "./casino-store.js";
import {
  GAME_CHALLENGES,
  CASINO_GAME_LABELS,
  type GameChallengeCadence,
} from "./game-economy-logic.js";

export async function showGameChallenges(interaction: ChatInputCommandInteraction): Promise<void> {
  const cadences: GameChallengeCadence[] = ["daily", "weekly"];
  const challenges = await Promise.all(cadences.map(cadence =>
    casinoWallet.gameChallengeProgress(interaction.user.id, cadence)));
  const rows = cadences.map((cadence, index) => {
    const definition = GAME_CHALLENGES[cadence];
    const status = challenges[index]!;
    const completedGames = status.games.length
      ? status.games.map(game => CASINO_GAME_LABELS[game]).join(", ")
      : "aucun";
    const claimState = status.claimed
      ? "Récompense déjà réclamée."
      : status.complete
        ? `Prêt à réclamer avec \`/casino reclamer periode:${cadence === "daily" ? "daily" : "weekly"}\`.`
        : "Termine des parties dans des jeux différents pour avancer.";
    const periodLabel = cadence === "daily" ? "Quotidien" : "Hebdomadaire";
    return `**${periodLabel} · ${formatCoins(definition.rewardCoins)}** — ${definition.title}.\n` +
      `Progression : **${status.progress}/${definition.requiredGames}** · Jeux terminés : ${completedGames} · ${claimState}\n` +
      `Fin de période : <t:${Math.floor(status.endsAt.getTime() / 1000)}:R>.`;
  });
  await interaction.editReply(
    `🎯 **Défis de jeu** (périodes UTC)\n` +
    `${rows.join("\n\n")}\n\n` +
    `🎟️ Jetons défi ×2 disponibles : **${challenges[0]?.boostsAvailable ?? 0}**. Choisis ` +
    "`/casino reclamer bonus:true` seulement si tu veux en utiliser un.\n" +
    "Les récompenses sont fixes et limitées à une réclamation par défi et par période. Aucun objectif ne dépend du montant misé. Seules les parties terminées comptent; les remboursements et abandons sont exclus. Le bonus double la récompense fixe; il ne change jamais les résultats ni les probabilités.",
  );
}

export async function claimGameChallenge(
  interaction: ChatInputCommandInteraction,
  cadence: GameChallengeCadence,
  useBoost: boolean,
): Promise<void> {
  const status = await casinoWallet.gameChallengeProgress(interaction.user.id, cadence);
  const definition = GAME_CHALLENGES[cadence];
  if (!status.complete) {
    await interaction.editReply(
      `Défi ${cadence === "daily" ? "quotidien" : "hebdomadaire"} : progression **${status.progress}/${definition.requiredGames}**. ` +
      "Seules les parties terminées dans des jeux différents comptent. Consulte `/casino defis`.",
    );
    return;
  }
  if (status.claimed) {
    await interaction.editReply("La récompense de ce défi a déjà été réclamée pour cette période UTC.");
    return;
  }
  if (useBoost && status.boostsAvailable < 1) {
    await interaction.editReply("Tu n’as pas de jeton défi ×2. Achète-en un dans `/profile shop`.");
    return;
  }
  let reward: Awaited<ReturnType<typeof casinoWallet.claimGameChallenge>>;
  try {
    reward = await casinoWallet.claimGameChallenge(interaction.user.id, cadence, status.periodKey, useBoost);
  } catch (error) {
    if (error instanceof RangeError) {
      if (/boost/i.test(error.message)) {
        await interaction.editReply("Le jeton défi ×2 n’est plus disponible. Consulte `/profile inventory`.");
        return;
      }
      await interaction.editReply("La période UTC vient de changer. Consulte à nouveau `/casino defis` pour voir les défis actuels.");
      return;
    }
    throw error;
  }
  if (!reward.claimed) {
    await interaction.editReply("La récompense de ce défi a déjà été réclamée pour cette période UTC.");
    return;
  }
  await interaction.editReply(
    `🎁 Défi terminé${reward.boosted ? " avec le jeton ×2" : ""} : **+${formatCoins(reward.coins)}**. ` +
    `Ton solde privé est maintenant de **${formatCoins(reward.balance)}**.`,
  );
}
