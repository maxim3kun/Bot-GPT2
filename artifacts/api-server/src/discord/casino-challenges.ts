import type { ChatInputCommandInteraction } from "discord.js";
import { formatCasinoCoins as formatCoins } from "./casino-visuals.js";
import { casinoWallet } from "./casino-store.js";
import {
  GAME_CHALLENGES,
  CASINO_GAME_LABELS,
  type GameChallengeCadence,
} from "./game-economy-logic.js";
import { getEffectiveLanguage } from "./effective-language.js";

type ChallengeStatus = Awaited<ReturnType<typeof casinoWallet.gameChallengeProgress>>;

const CHALLENGE_TITLES_EN: Record<GameChallengeCadence, string> = {
  daily: "Finish a game in two different games",
  weekly: "Finish a game in each of the three games",
};

export function buildGameChallengesReply(challenges: ChallengeStatus[], french = true): string {
  const cadences: GameChallengeCadence[] = ["daily", "weekly"];
  const rows = cadences.map((cadence, index) => {
    const definition = GAME_CHALLENGES[cadence];
    const status = challenges[index]!;
    const completedGames = status.games.length
      ? status.games.map(game => CASINO_GAME_LABELS[game]).join(", ")
      : french ? "aucun" : "none";
    const claimState = status.claimed
      ? french ? "Récompense déjà réclamée." : "Reward already claimed."
      : status.complete
        ? french
          ? `Prêt à réclamer avec \`/casino reclamer periode:${cadence}\`.`
          : `Ready to claim with \`/casino reclamer periode:${cadence}\`.`
        : french
          ? "Termine des parties dans des jeux différents pour avancer."
          : "Finish games in different games to make progress.";
    const periodLabel = cadence === "daily"
      ? french ? "Quotidien" : "Daily"
      : french ? "Hebdomadaire" : "Weekly";
    const title = french ? definition.title : CHALLENGE_TITLES_EN[cadence];
    const endsAt = `<t:${Math.floor(status.endsAt.getTime() / 1000)}:R>`;
    return french
      ? `**${periodLabel} · ${formatCoins(definition.rewardCoins, french)}** — ${title}.\n` +
        `Progression : **${status.progress}/${definition.requiredGames}** · Jeux terminés : ${completedGames} · ${claimState}\n` +
        `Fin de période : ${endsAt}.`
      : `**${periodLabel} · ${formatCoins(definition.rewardCoins, french)}** — ${title}.\n` +
        `Progress: **${status.progress}/${definition.requiredGames}** · Finished games: ${completedGames} · ${claimState}\n` +
        `Period ends: ${endsAt}.`;
  });
  if (french) {
    return `🎯 **Défis de jeu** (périodes UTC)\n` +
      `${rows.join("\n\n")}\n\n` +
      `🎟️ Jetons défi ×2 disponibles : **${challenges[0]?.boostsAvailable ?? 0}**. Choisis ` +
      "`/casino reclamer bonus:true` seulement si tu veux en utiliser un.\n" +
      "Les récompenses sont fixes et limitées à une réclamation par défi et par période. Aucun objectif ne dépend du montant misé. Seules les parties terminées comptent; les remboursements et abandons sont exclus. Le bonus double la récompense fixe; il ne change jamais les résultats ni les probabilités.";
  }
  return `🎯 **Game challenges** (UTC periods)\n` +
    `${rows.join("\n\n")}\n\n` +
    `🎟️ ×2 challenge tokens available: **${challenges[0]?.boostsAvailable ?? 0}**. Pick ` +
    "`/casino reclamer bonus:true` only if you want to use one.\n" +
    "Rewards are fixed and limited to one claim per challenge and period. No goal depends on the amount wagered. Only finished games count; refunds and abandons are excluded. The bonus doubles the fixed reward; it never changes results or odds.";
}

export function casinoChallengeIncompleteReply(
  cadence: GameChallengeCadence,
  progress: number,
  requiredGames: number,
  french = true,
): string {
  return french
    ? `Défi ${cadence === "daily" ? "quotidien" : "hebdomadaire"} : progression **${progress}/${requiredGames}**. ` +
      "Seules les parties terminées dans des jeux différents comptent. Consulte `/casino defis`."
    : `${cadence === "daily" ? "Daily" : "Weekly"} challenge: progress **${progress}/${requiredGames}**. ` +
      "Only finished games in different games count. Check `/casino defis`.";
}

export function casinoChallengeRewardReply(
  coins: number,
  balance: number,
  boosted: boolean,
  french = true,
): string {
  return french
    ? `🎁 Défi terminé${boosted ? " avec le jeton ×2" : ""} : **+${formatCoins(coins, french)}**. ` +
      `Ton solde privé est maintenant de **${formatCoins(balance, french)}**.`
    : `🎁 Challenge complete${boosted ? " with the ×2 token" : ""}: **+${formatCoins(coins, french)}**. ` +
      `Your private balance is now **${formatCoins(balance, french)}**.`;
}

export async function showGameChallenges(interaction: ChatInputCommandInteraction): Promise<void> {
  const french = getEffectiveLanguage(interaction.guildId, interaction.user.id) === "fr";
  const cadences: GameChallengeCadence[] = ["daily", "weekly"];
  const challenges = await Promise.all(cadences.map(cadence =>
    casinoWallet.gameChallengeProgress(interaction.user.id, cadence)));
  await interaction.editReply(buildGameChallengesReply(challenges, french));
}

export async function claimGameChallenge(
  interaction: ChatInputCommandInteraction,
  cadence: GameChallengeCadence,
  useBoost: boolean,
): Promise<void> {
  const french = getEffectiveLanguage(interaction.guildId, interaction.user.id) === "fr";
  const status = await casinoWallet.gameChallengeProgress(interaction.user.id, cadence);
  const definition = GAME_CHALLENGES[cadence];
  if (!status.complete) {
    await interaction.editReply(
      casinoChallengeIncompleteReply(cadence, status.progress, definition.requiredGames, french),
    );
    return;
  }
  if (status.claimed) {
    await interaction.editReply(french
      ? "La récompense de ce défi a déjà été réclamée pour cette période UTC."
      : "This challenge's reward was already claimed for this UTC period.");
    return;
  }
  if (useBoost && status.boostsAvailable < 1) {
    await interaction.editReply(french
      ? "Tu n’as pas de jeton défi ×2. Achète-en un dans `/profile shop`."
      : "You don't have a ×2 challenge token. Buy one in `/profile shop`.");
    return;
  }
  let reward: Awaited<ReturnType<typeof casinoWallet.claimGameChallenge>>;
  try {
    reward = await casinoWallet.claimGameChallenge(interaction.user.id, cadence, status.periodKey, useBoost);
  } catch (error) {
    if (error instanceof RangeError) {
      if (/boost/i.test(error.message)) {
        await interaction.editReply(french
          ? "Le jeton défi ×2 n’est plus disponible. Consulte `/profile inventory`."
          : "The ×2 challenge token is no longer available. Check `/profile inventory`.");
        return;
      }
      await interaction.editReply(french
        ? "La période UTC vient de changer. Consulte à nouveau `/casino defis` pour voir les défis actuels."
        : "The UTC period just changed. Check `/casino defis` again for the current challenges.");
      return;
    }
    throw error;
  }
  if (!reward.claimed) {
    await interaction.editReply(french
      ? "La récompense de ce défi a déjà été réclamée pour cette période UTC."
      : "This challenge's reward was already claimed for this UTC period.");
    return;
  }
  await interaction.editReply(casinoChallengeRewardReply(reward.coins, reward.balance, reward.boosted ?? false, french));
}
