import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
} from "discord.js";
import { addBotSectionBrand, BOT_EMBED_COLORS } from "./bot-visual-style.js";
import {
  buildBlackjackEmbed,
  formatCasinoCoins as formatCoins,
} from "./casino-visuals.js";
import {
  InsufficientCoinsError,
  casinoWallet,
  cancelAndRefundCasinoGame,
  completeCasinoSettlement,
  createCasinoGame,
  findCasinoGame,
  updateCasinoGame,
} from "./casino-store.js";
import {
  createShuffledDeck,
  dealerShouldHit,
  handValue,
  isNaturalBlackjack,
  settleBlackjack,
  type PlayingCard,
} from "./game-economy-logic.js";
import { makeBaseGame, validateWager } from "./casino-shared.js";
import { getEffectiveLanguage } from "./effective-language.js";

export type CasinoBlackjackMessage =
  | "gameInProgress" | "notSaved" | "cancelled" | "rejected" | "cannotResume"
  | "invalidAction" | "notYours" | "staleButton" | "notActive"
  | "expiredTitle" | "expiredRefunded" | "expiredChecking"
  | "invalidSaved" | "alreadyHandled";

const BLACKJACK_MESSAGES: Record<CasinoBlackjackMessage, { fr: string; en: string }> = {
  gameInProgress: {
    fr: "Tu as déjà une partie en cours. Termine-la avant d’en lancer une autre.",
    en: "You already have a game in progress. Finish it before starting another.",
  },
  notSaved: {
    fr: "La partie n’a pas pu être enregistrée. Aucune mise n’a été prélevée.",
    en: "The game couldn't be saved. No wager was taken.",
  },
  cancelled: {
    fr: "Cette partie a été annulée et sa mise a été rendue.",
    en: "This game was cancelled and its wager was refunded.",
  },
  rejected: { fr: "Mise refusée : ton solde était insuffisant.", en: "Wager refused: your balance was insufficient." },
  cannotResume: { fr: "Cette partie ne peut plus être reprise.", en: "This game can no longer be resumed." },
  invalidAction: { fr: "Action de blackjack invalide.", en: "Invalid blackjack action." },
  notYours: {
    fr: "Cette partie n’existe plus ou ne t’appartient pas.",
    en: "This game no longer exists or doesn't belong to you.",
  },
  staleButton: {
    fr: "Ce bouton ne correspond plus à ta partie active.",
    en: "This button no longer matches your active game.",
  },
  notActive: { fr: "Cette partie n’est plus active.", en: "This game is no longer active." },
  expiredTitle: { fr: "🕒 Blackjack terminé", en: "🕒 Blackjack over" },
  expiredRefunded: { fr: "La partie a expiré. Ta mise a été rendue.", en: "The game expired. Your wager was refunded." },
  expiredChecking: {
    fr: "La banque vérifie la partie et régularisera ton solde.",
    en: "The bank is checking the game and will settle your balance.",
  },
  invalidSaved: {
    fr: "La partie enregistrée est invalide. Contacte un administrateur.",
    en: "The saved game is invalid. Please contact an admin.",
  },
  alreadyHandled: {
    fr: "Cette action a déjà été traitée. Regarde l’état actuel de la partie.",
    en: "This action was already handled. Check the game's current state.",
  },
};

export function casinoBlackjackReply(message: CasinoBlackjackMessage, french = true): string {
  return BLACKJACK_MESSAGES[message][french ? "fr" : "en"];
}

const BLACKJACK_EXPIRY_MS = 10 * 60 * 1000;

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

export function blackjackButtons(gameId: string, disabled = false, french = true): ActionRowBuilder<ButtonBuilder>[] {
  if (disabled) return [];
  return [new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`casino:blackjack:hit:${gameId}`)
      .setLabel(french ? "Tirer" : "Hit")
      .setEmoji("🃏")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`casino:blackjack:stand:${gameId}`)
      .setLabel(french ? "Rester" : "Stand")
      .setEmoji("✋")
      .setStyle(ButtonStyle.Secondary),
  )];
}

export async function startBlackjack(interaction: ChatInputCommandInteraction): Promise<void> {
  const wager = interaction.options.getInteger("mise", true);
  const french = getEffectiveLanguage(interaction.guildId, interaction.user.id) === "fr";
  const wagerError = validateWager(wager, french);
  if (wagerError) { await interaction.editReply(wagerError); return; }

  const gameId = interaction.id;
  const locked = await casinoWallet.lockGame(interaction.user.id, gameId);
  if (!locked) {
    await interaction.editReply(casinoBlackjackReply("gameInProgress", french));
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
      await interaction.editReply(casinoBlackjackReply("notSaved", french));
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
          embeds: [buildBlackjackEmbed(settled, state, true, result.outcome, french)],
          components: blackjackButtons(gameId, true),
        });
        return;
      }
      const message = await interaction.editReply({
        embeds: [buildBlackjackEmbed(stored, state, false, undefined, french)],
        components: blackjackButtons(gameId, false, french),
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
        embeds: [buildBlackjackEmbed(settled, state, true, settled.result, french)],
        components: blackjackButtons(gameId, true),
      });
      return;
    }
    if (stored.status === "cancelled" || stored.status === "rejected") {
      await casinoWallet.unlockGame(interaction.user.id, gameId);
      await interaction.editReply(casinoBlackjackReply(stored.status === "cancelled" ? "cancelled" : "rejected", french));
      return;
    }
    if (stored.status !== "starting") {
      await interaction.editReply(casinoBlackjackReply("cannotResume", french));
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
        embeds: [buildBlackjackEmbed(settled, state, true, result.outcome, french)],
        components: blackjackButtons(gameId, true),
      });
      return;
    }

    const message = await interaction.editReply({
      embeds: [buildBlackjackEmbed(current, state, false, undefined, french)],
      components: blackjackButtons(gameId, false, french),
    });
    await updateCasinoGame(gameId, { messageId: message.id });
  } catch (error) {
    if (error instanceof InsufficientCoinsError) {
      await updateCasinoGame(gameId, { status: "rejected", result: "Insufficient balance", revision: game.revision + 1 }, "starting", game.revision);
      await casinoWallet.unlockGame(interaction.user.id, gameId);
      await interaction.editReply(french ? `Solde insuffisant : tu as **${formatCoins(error.balance, french)}**.` : `Insufficient balance: you have **${formatCoins(error.balance, french)}**.`);
      return;
    }
    throw error;
  }
}

export async function handleCasinoButton(interaction: ButtonInteraction): Promise<void> {
  const parts = interaction.customId.split(":");
  const action = parts[2];
  const gameId = parts[3];
  const french = getEffectiveLanguage(interaction.guildId, interaction.user.id) === "fr";
  if (!gameId || (action !== "hit" && action !== "stand")) {
    await interaction.reply({ content: casinoBlackjackReply("invalidAction", french), ephemeral: true });
    return;
  }
  await interaction.deferUpdate();

  const game = await findCasinoGame(gameId, interaction.user.id);
  if (!game || game.game !== "blackjack") {
    await interaction.followUp({ content: casinoBlackjackReply("notYours", french), ephemeral: true });
    return;
  }
  if (game.messageId && interaction.message.id !== game.messageId) {
    await interaction.followUp({ content: casinoBlackjackReply("staleButton", french), ephemeral: true });
    return;
  }
  if (game.status === "settling") {
    const settled = await completeCasinoSettlement(gameId, {
      payout: game.payout ?? 0,
      netCoins: game.netCoins ?? 0,
      result: game.result ?? "Settled",
      won: game.won ?? false,
    });
    const state = asBlackjackState(settled.state);
    if (!state) throw new Error("Invalid saved blackjack state.");
    await interaction.editReply({
      embeds: [buildBlackjackEmbed(settled, state, true, settled.result, french)],
      components: blackjackButtons(gameId, true),
    });
    return;
  }
  if (game.status !== "active") {
    await interaction.followUp({ content: casinoBlackjackReply("notActive", french), ephemeral: true });
    return;
  }
  if (Date.now() - game.updatedAt.getTime() >= BLACKJACK_EXPIRY_MS) {
    const refunded = await cancelAndRefundCasinoGame(gameId, interaction.user.id, "Expired; wager refunded.");
    await interaction.editReply({
      embeds: [addBotSectionBrand(new EmbedBuilder()
        .setColor(BOT_EMBED_COLORS.neutral)
        .setTitle(casinoBlackjackReply("expiredTitle", french))
        .setDescription(casinoBlackjackReply(refunded ? "expiredRefunded" : "expiredChecking", french))
        .setFooter({ text: french ? "Solde global · /casino solde" : "Global balance · /casino solde" }), "CASINO", true)],
      components: blackjackButtons(gameId, true),
    });
    return;
  }

  const state = asBlackjackState(game.state);
  if (!state) {
    await interaction.followUp({ content: casinoBlackjackReply("invalidSaved", french), ephemeral: true });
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
    await interaction.followUp({ content: casinoBlackjackReply("alreadyHandled", french), ephemeral: true });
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
      embeds: [buildBlackjackEmbed(settled, state, true, settlement.outcome, french)],
      components: blackjackButtons(gameId, true),
    });
  } else {
    const latest = await findCasinoGame(gameId, interaction.user.id);
    await interaction.editReply({
      embeds: [buildBlackjackEmbed(latest ?? game, state, false, undefined, french)],
      components: blackjackButtons(gameId, false, french),
    });
  }
}
