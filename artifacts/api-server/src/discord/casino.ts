import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  escapeMarkdown,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
} from "discord.js";
import { addBotSectionBrand, BOT_EMBED_COLORS, safeEmbedName } from "./bot-visual-style.js";
import { getEffectiveLanguage } from "./effective-language.js";
import type { CasinoGameDoc } from "../lib/db.js";
import {
  CasinoStorageUnavailableError,
  InsufficientCoinsError,
  casinoWallet,
  cancelAndRefundCasinoGame,
  completeCasinoSettlement,
  createCasinoGame,
  findCasinoGame,
  getCasinoLeaderboard,
  recoverUserCasinoGame,
  updateCasinoGame,
} from "./casino-store.js";
import {
  DAILY_GAME_COINS,
  DAILY_PLAY_REWARD_COINS,
  GAME_CHALLENGES,
  CASINO_GAME_LABELS,
  type GameChallengeCadence,
  MAX_GAME_WAGER,
  cardLabel,
  createShuffledDeck,
  dealerShouldHit,
  handValue,
  isNaturalBlackjack,
  rouletteColor,
  roulettePayout,
  settleBlackjack,
  spinRoulette,
  type PlayingCard,
  type RouletteBet,
} from "./game-economy-logic.js";
import {
  handleCasinoShopCommand,
  validateCasinoTipAmount,
} from "./casino-shop.js";
import { handleCasinoNicknameCommand } from "./casino-nickname-shop.js";

const BLACKJACK_EXPIRY_MS = 10 * 60 * 1000;
const GAME_COLOR = 0x5865f2;

interface BlackjackState {
  deck: PlayingCard[];
  playerCards: PlayingCard[];
  dealerCards: PlayingCard[];
  nextCard: number;
}

function asBlackjackState(state: Record<string, unknown> | undefined): BlackjackState | null {
  if (!state || !Array.isArray(state.deck) || !Array.isArray(state.playerCards) || !Array.isArray(state.dealerCards)) return null;
  const nextCard = Number(state.nextCard);
  if (!Number.isInteger(nextCard) || nextCard < 0 || nextCard > state.deck.length) return null;
  return {
    deck: state.deck as PlayingCard[],
    playerCards: state.playerCards as PlayingCard[],
    dealerCards: state.dealerCards as PlayingCard[],
    nextCard,
  };
}

function drawCard(state: BlackjackState): PlayingCard {
  const card = state.deck[state.nextCard];
  if (!card) throw new Error("The blackjack deck is empty.");
  state.nextCard += 1;
  return card;
}

function playDealerHand(state: BlackjackState): void {
  while (dealerShouldHit(state.dealerCards)) state.dealerCards.push(drawCard(state));
}

function formatCoins(amount: number): string {
  return `${amount.toLocaleString("fr-FR")} pièce${amount === 1 ? "" : "s"}`;
}

function resultLabel(result: string): string {
  const labels: Record<string, string> = {
    blackjack: "Blackjack naturel",
    win: "Victoire",
    push: "Égalité, mise rendue",
    lose: "Défaite",
    bust: "Plus de 21",
  };
  return labels[result] ?? result;
}

function buildBlackjackEmbed(game: CasinoGameDoc, state: BlackjackState, finished: boolean, result?: string): EmbedBuilder {
  const player = handValue(state.playerCards);
  const dealer = handValue(state.dealerCards);
  const dealerCards = finished
    ? state.dealerCards.map(cardLabel).join(" · ")
    : `${cardLabel(state.dealerCards[0]!)} · 🂠`;
  const description = [
    `Mise : **${formatCoins(game.wager)}**`,
    `Ta main : **${state.playerCards.map(cardLabel).join(" · ")}** (${player.total})`,
    `Croupier : **${dealerCards}**${finished ? ` (${dealer.total})` : ""}`,
    finished && result ? `\n**${resultLabel(result)}**` : "",
    finished && (game.dailyPlayRewardCoins ?? 0) > 0
      ? `🎁 Bonus de jeu quotidien : +${game.dailyPlayRewardCoins} pièces.`
      : "",
  ].filter(Boolean).join("\n");

  return new EmbedBuilder()
    .setColor(finished ? (result === "lose" || result === "bust" ? 0xed4245 : 0x57f287) : GAME_COLOR)
    .setTitle("🂡 Blackjack")
    .setDescription(description)
    .setFooter({ text: "Le croupier tire jusqu’à 17. Un blackjack naturel paie 3:2, arrondi à la pièce inférieure." });
}

function blackjackButtons(gameId: string, disabled = false): ActionRowBuilder<ButtonBuilder>[] {
  return [new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`casino:blackjack:hit:${gameId}`)
      .setLabel("Tirer")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId(`casino:blackjack:stand:${gameId}`)
      .setLabel("Rester")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled),
  )];
}

function replyBalance(balance: number): string {
  return `🪙 Solde global : **${formatCoins(balance)}**. Réclame \`/casino quotidien\` pour 200 pièces, gagne **${DAILY_PLAY_REWARD_COINS} pièces** après ta première partie terminée de la journée, et consulte \`/casino defis\` pour les défis de jeu.`;
}

async function showGameChallenges(interaction: ChatInputCommandInteraction): Promise<void> {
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

async function claimGameChallenge(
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

function validateWager(wager: number): string | null {
  return Number.isSafeInteger(wager) && wager >= 1 && wager <= MAX_GAME_WAGER
    ? null
    : `La mise doit être un nombre entier entre 1 et ${MAX_GAME_WAGER.toLocaleString("fr-FR")} pièces.`;
}

function makeBaseGame(
  id: string,
  userId: string,
  guildId: string,
  username: string,
  game: CasinoGameDoc["game"],
  wager: number,
  state?: Record<string, unknown>,
): CasinoGameDoc {
  const now = new Date();
  return {
    _id: id,
    userId,
    guildId,
    username,
    game,
    wager,
    status: "starting",
    state,
    revision: 0,
    createdAt: now,
    updatedAt: now,
  };
}

async function showLeaderboard(interaction: ChatInputCommandInteraction): Promise<void> {
  const french = getEffectiveLanguage(interaction.guildId, interaction.user.id) === "fr";
  if (!interaction.guildId) {
    await interaction.editReply(french ? "Le classement est disponible uniquement dans un serveur." : "The leaderboard is only available in a server.");
    return;
  }
  const entries = await getCasinoLeaderboard(interaction.guildId);
  if (entries.length === 0) {
    await interaction.editReply(french ? "📊 Aucune partie terminée dans ce serveur pour le moment." : "📊 No completed games on this server yet.");
    return;
  }
  const rows = entries.map((entry, index) => {
    const result = entry.netCoins > 0
      ? `+${formatCoins(entry.netCoins)}`
      : formatCoins(entry.netCoins);
    const name = escapeMarkdown(safeEmbedName(entry.username || (french ? "Joueur" : "Player"), 60));
    return `**${index + 1}. ${name}** · ${result} ${french ? "nets" : "net"} · ${entry.wins} ${french ? (entry.wins === 1 ? "victoire" : "victoires") : (entry.wins === 1 ? "win" : "wins")} · ${entry.gamesPlayed} ${french ? "parties" : "games"}`;
  });
  const embed = addBotSectionBrand(new EmbedBuilder()
    .setColor(BOT_EMBED_COLORS.warning)
    .setTitle(french
      ? `🏆 Classement · ${safeEmbedName(interaction.guild?.name ?? "Serveur", 70)}`
      : `🏆 Leaderboard · ${safeEmbedName(interaction.guild?.name ?? "Server", 70)}`)
    .setDescription(rows.join("\n"))
    .setFooter({ text: french
      ? "Résultats de ce serveur uniquement · les soldes globaux restent privés."
      : "Results from this server only · global wallet balances stay private." }),
  french ? "JEUX" : "GAMES", french);
  await interaction.editReply({ embeds: [embed] });
}

async function playRoulette(interaction: ChatInputCommandInteraction): Promise<void> {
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
    const color = rouletteColor(actualResult);
    const colorLabel = color === "green" ? "vert" : color === "red" ? "rouge" : "noir";
    const choice = actualBet === "number"
      ? `le numéro **${actualNumber}**`
      : `**${({ red: "rouge", black: "noir", odd: "impair", even: "pair" } as const)[actualBet]}**`;
    const outcome = settledGame.won
      ? `Tu gagnes **${formatCoins(settledGame.netCoins ?? 0)} nets**.`
      : "La mise est perdue.";
    const activityBonus = (settledGame.dailyPlayRewardCoins ?? 0) > 0
      ? ` 🎁 Bonus de jeu quotidien : +${settledGame.dailyPlayRewardCoins} pièces.`
      : "";
    await interaction.editReply(
      `🎡 La roulette s’arrête sur **${actualResult} ${colorLabel}**. Ton pari : ${choice}, mise : **${formatCoins(stored.wager)}**. ${outcome}${activityBonus}\nConsulte \`/casino solde\` pour voir ton solde en privé.`,
    );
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

async function startBlackjack(interaction: ChatInputCommandInteraction): Promise<void> {
  const wager = interaction.options.getInteger("mise", true);
  const wagerError = validateWager(wager);
  if (wagerError) { await interaction.editReply(wagerError); return; }

  const gameId = interaction.id;
  const locked = await casinoWallet.lockGame(interaction.user.id, gameId);
  if (!locked) {
    await interaction.editReply("Tu as déjà une partie en cours. Termine-la avant d’en lancer une autre.");
    return;
  }

  const deck = createShuffledDeck();
  const initialState: BlackjackState = { deck, playerCards: [], dealerCards: [], nextCard: 0 };
  initialState.playerCards.push(drawCard(initialState), drawCard(initialState));
  initialState.dealerCards.push(drawCard(initialState), drawCard(initialState));
  const game = makeBaseGame(gameId, interaction.user.id, interaction.guildId!, interaction.user.displayName, "blackjack", wager, initialState as unknown as Record<string, unknown>);

  try {
    const created = await createCasinoGame(game);
    const stored = created ? game : await findCasinoGame(gameId, interaction.user.id);
    if (!stored || stored.game !== "blackjack") {
      await casinoWallet.unlockGame(interaction.user.id, gameId);
      await interaction.editReply("La partie n’a pas pu être enregistrée. Aucune mise n’a été prélevée.");
      return;
    }
    if (stored.status === "active") {
      const state = asBlackjackState(stored.state);
      if (!state) throw new Error("Invalid saved blackjack state.");
      if (isNaturalBlackjack(state.playerCards) || isNaturalBlackjack(state.dealerCards)) {
        const result = settleBlackjack(state.playerCards, state.dealerCards, stored.wager);
        const settled = await completeCasinoSettlement(gameId, {
          payout: result.payout,
          netCoins: result.netCoins,
          result: result.outcome,
          won: result.netCoins > 0,
        });
        await interaction.editReply({
          embeds: [buildBlackjackEmbed(settled, state, true, result.outcome)],
          components: blackjackButtons(gameId, true),
        });
        return;
      }
      const message = await interaction.editReply({
        embeds: [buildBlackjackEmbed(stored, state, false)],
        components: blackjackButtons(gameId),
      });
      await updateCasinoGame(gameId, { messageId: message.id });
      return;
    }
    if (stored.status === "settling" || stored.status === "settled") {
      const state = asBlackjackState(stored.state);
      if (!state) throw new Error("Invalid saved blackjack state.");
      const settled = stored.status === "settled"
        ? stored
        : await completeCasinoSettlement(gameId, {
          payout: stored.payout ?? 0,
          netCoins: stored.netCoins ?? 0,
          result: stored.result ?? "Settled",
          won: stored.won ?? false,
        });
      await interaction.editReply({
        embeds: [buildBlackjackEmbed(settled, state, true, settled.result)],
        components: blackjackButtons(gameId, true),
      });
      return;
    }
    if (stored.status === "cancelled" || stored.status === "rejected") {
      await casinoWallet.unlockGame(interaction.user.id, gameId);
      await interaction.editReply(stored.status === "cancelled"
        ? "Cette partie a été annulée et sa mise a été rendue."
        : "Mise refusée : ton solde était insuffisant.");
      return;
    }
    if (stored.status !== "starting") {
      await interaction.editReply("Cette partie ne peut plus être reprise.");
      return;
    }

    await casinoWallet.change(interaction.user.id, -wager, `wager:${gameId}`);
    const active = await updateCasinoGame(gameId, { status: "active", revision: stored.revision + 1 }, "starting", stored.revision);
    const current = await findCasinoGame(gameId, interaction.user.id);
    if (!active && current?.status !== "active") throw new Error("Could not activate blackjack game.");
    if (!current) throw new Error("Blackjack game was not saved.");
    const state = asBlackjackState(current.state);
    if (!state) throw new Error("Invalid saved blackjack state.");

    const natural = isNaturalBlackjack(state.playerCards) || isNaturalBlackjack(state.dealerCards);
    if (natural) {
      const result = settleBlackjack(state.playerCards, state.dealerCards, wager);
      const settled = await completeCasinoSettlement(gameId, {
        payout: result.payout,
        netCoins: result.netCoins,
        result: result.outcome,
        won: result.netCoins > 0,
      });
      await interaction.editReply({
        embeds: [buildBlackjackEmbed(settled, state, true, result.outcome)],
        components: blackjackButtons(gameId, true),
      });
      return;
    }

    const message = await interaction.editReply({
      embeds: [buildBlackjackEmbed(current, state, false)],
      components: blackjackButtons(gameId),
    });
    await updateCasinoGame(gameId, { messageId: message.id });
  } catch (error) {
    if (error instanceof InsufficientCoinsError) {
      await updateCasinoGame(gameId, { status: "rejected", result: "Insufficient balance", revision: game.revision + 1 }, "starting", game.revision);
      await casinoWallet.unlockGame(interaction.user.id, gameId);
      await interaction.editReply(`Solde insuffisant : tu as **${formatCoins(error.balance)}**.`);
      return;
    }
    throw error;
  }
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

export async function handleCasinoButton(interaction: ButtonInteraction): Promise<void> {
  const parts = interaction.customId.split(":");
  const action = parts[2];
  const gameId = parts[3];
  if (!gameId || (action !== "hit" && action !== "stand")) {
    await interaction.reply({ content: "Action de blackjack invalide.", ephemeral: true });
    return;
  }
  await interaction.deferUpdate();

  const game = await findCasinoGame(gameId, interaction.user.id);
  if (!game || game.game !== "blackjack") {
    await interaction.followUp({ content: "Cette partie n’existe plus ou ne t’appartient pas.", ephemeral: true });
    return;
  }
  if (game.messageId && interaction.message.id !== game.messageId) {
    await interaction.followUp({ content: "Ce bouton ne correspond plus à ta partie active.", ephemeral: true });
    return;
  }
  if (game.status === "settling") {
    const settled = await completeCasinoSettlement(gameId, {
      payout: game.payout ?? 0,
      netCoins: game.netCoins ?? 0,
      result: game.result ?? "Settled",
      won: game.won ?? false,
    });
    await interaction.editReply({ embeds: [new EmbedBuilder().setTitle("🂡 Blackjack").setDescription(resultLabel(settled.result ?? ""))], components: blackjackButtons(gameId, true) });
    return;
  }
  if (game.status !== "active") {
    await interaction.followUp({ content: "Cette partie n’est plus active.", ephemeral: true });
    return;
  }
  if (Date.now() - game.updatedAt.getTime() >= BLACKJACK_EXPIRY_MS) {
    const refunded = await cancelAndRefundCasinoGame(gameId, interaction.user.id, "Expired; wager refunded.");
    await interaction.editReply({
      embeds: [new EmbedBuilder().setColor(0x747f8d).setTitle("🂡 Partie expirée").setDescription(refunded
        ? "La mise a été rendue."
        : "La banque vérifie la partie et régularisera le solde.")],
      components: blackjackButtons(gameId, true),
    });
    return;
  }

  const state = asBlackjackState(game.state);
  if (!state) {
    await interaction.followUp({ content: "La partie enregistrée est invalide. Contacte un administrateur.", ephemeral: true });
    return;
  }

  if (action === "hit") state.playerCards.push(drawCard(state));
  if (action === "stand" || handValue(state.playerCards).total >= 21) playDealerHand(state);

  const playerTotal = handValue(state.playerCards).total;
  const finished = action === "stand" || playerTotal >= 21;
  let settlement: ReturnType<typeof settleBlackjack> | null = null;
  if (finished) settlement = settleBlackjack(state.playerCards, state.dealerCards, game.wager);

  const update = await updateCasinoGame(gameId, {
    state: state as unknown as Record<string, unknown>,
    revision: game.revision + 1,
    ...(settlement ? {
      status: "settling" as const,
      payout: settlement.payout,
      netCoins: settlement.netCoins,
      result: settlement.outcome,
      won: settlement.netCoins > 0,
    } : {}),
  }, "active", game.revision);
  if (!update) {
    await interaction.followUp({ content: "Cette action a déjà été traitée. Regarde l’état actuel de la partie.", ephemeral: true });
    return;
  }

  if (settlement) {
    const settled = await completeCasinoSettlement(gameId, {
      payout: settlement.payout,
      netCoins: settlement.netCoins,
      result: settlement.outcome,
      won: settlement.netCoins > 0,
    });
    await interaction.editReply({
      embeds: [buildBlackjackEmbed(settled, state, true, settlement.outcome)],
      components: blackjackButtons(gameId, true),
    });
  } else {
    const latest = await findCasinoGame(gameId, interaction.user.id);
    await interaction.editReply({
      embeds: [buildBlackjackEmbed(latest ?? game, state, false)],
      components: blackjackButtons(gameId),
    });
  }
}

export async function recoverOrphanedShellGame(gameId: string, userId: string): Promise<boolean> {
  const game = await findCasinoGame(gameId, userId);
  if (!game) return false;
  if (game.status === "settling") {
    const settled = await completeCasinoSettlement(gameId, {
      payout: game.payout ?? 0,
      netCoins: game.netCoins ?? 0,
      result: game.result ?? "Settled",
      won: game.won ?? false,
    });
    return settled.status === "settled" || settled.status === "cancelled";
  }
  return cancelAndRefundCasinoGame(gameId, userId, "Interrupted; wager refunded.");
}
