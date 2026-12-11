import { EmbedBuilder } from "discord.js";
import type { CasinoGameDoc } from "../lib/db.js";
import {
  cardLabel,
  handValue,
  rouletteColor,
  type PlayingCard,
  type RouletteBet,
} from "./game-economy-logic.js";
import { addBotSectionBrand, BOT_EMBED_COLORS } from "./bot-visual-style.js";

export function formatCasinoCoins(amount: number, french = true): string {
  return french
    ? `${amount.toLocaleString("fr-FR")} pièce${amount === 1 ? "" : "s"}`
    : `${amount.toLocaleString("en-US")} coin${amount === 1 ? "" : "s"}`;
}

function signedCoins(amount: number, french = true): string {
  if (amount > 0) return `+${formatCasinoCoins(amount, french)}`;
  if (amount < 0) return `−${formatCasinoCoins(Math.abs(amount), french)}`;
  return formatCasinoCoins(0, french);
}

function blackjackResultLabel(result?: string, french = true): string {
  const labels: Record<string, { fr: string; en: string }> = {
    blackjack: { fr: "✨ Blackjack naturel", en: "✨ Natural blackjack" },
    win: { fr: "🏆 Victoire", en: "🏆 Win" },
    push: { fr: "🤝 Égalité", en: "🤝 Push" },
    lose: { fr: "💥 Défaite", en: "💥 Defeat" },
    bust: { fr: "💥 Plus de 21", en: "💥 Bust — over 21" },
  };
  const fallback = french ? "Partie terminée" : "Game over";
  return result ? labels[result]?.[french ? "fr" : "en"] ?? fallback : fallback;
}

function cardRow(cards: PlayingCard[]): string {
  return cards.map(cardLabel).join("　");
}

export function buildBlackjackEmbed(
  game: Pick<CasinoGameDoc, "wager" | "netCoins" | "dailyPlayRewardCoins">,
  state: Pick<{ playerCards: PlayingCard[]; dealerCards: PlayingCard[] }, "playerCards" | "dealerCards">,
  finished: boolean,
  result?: string,
  french = true,
): EmbedBuilder {
  const player = handValue(state.playerCards);
  const dealer = handValue(state.dealerCards);
  const title = finished ? blackjackResultLabel(result, french) : french ? "À toi de jouer" : "Your turn";
  const color = !finished
    ? BOT_EMBED_COLORS.brand
    : result === "lose" || result === "bust"
      ? 0xef4444
      : result === "push"
        ? BOT_EMBED_COLORS.neutral
        : BOT_EMBED_COLORS.reward;
  const dealerCards = finished ? cardRow(state.dealerCards) : `${cardRow([state.dealerCards[0]!])}　🂠`;
  const dealerTotal = finished ? `Total · **${dealer.total}**` : french ? "Une carte est cachée" : "One card is hidden";
  const embed = addBotSectionBrand(new EmbedBuilder()
    .setColor(color)
    .setTitle("🂡 Blackjack")
    .setDescription(`${title}${finished ? "" : french ? "\nChoisis une action avec les boutons." : "\nChoose an action with the buttons."}`)
    .addFields(
      {
        name: `${french ? "🙋 Ta main" : "🙋 Your hand"} · ${player.total}`,
        value: `**${cardRow(state.playerCards)}**`,
        inline: true,
      },
      {
        name: `${french ? "🎩 Croupier" : "🎩 Dealer"} · ${finished ? dealer.total : "?"}`,
        value: `**${dealerCards}**\n${dealerTotal}`,
        inline: true,
      },
      { name: french ? "🪙 Mise" : "🪙 Wager", value: `**${formatCasinoCoins(game.wager, french)}**`, inline: true },
    )
    .setFooter({ text: french ? "Solde global · /casino solde" : "Global balance · /casino solde" }), "CASINO", true);

  if (finished) {
    embed.addFields({
      name: french ? "📊 Gain net" : "📊 Net gain",
      value: `**${signedCoins(game.netCoins ?? 0, french)}**`,
      inline: true,
    });
  }
  if (finished && (game.dailyPlayRewardCoins ?? 0) > 0) {
    embed.addFields({
      name: french ? "🎁 Bonus quotidien" : "🎁 Daily bonus",
      value: `**+${formatCasinoCoins(game.dailyPlayRewardCoins ?? 0, french)}**`,
      inline: true,
    });
  }
  return embed;
}

function rouletteBetLabel(bet: RouletteBet, chosenNumber?: number, french = true): string {
  if (bet === "number") return `${french ? "Numéro" : "Number"} ${chosenNumber ?? "?"}`;
  return french
    ? ({ red: "Rouge", black: "Noir", odd: "Impair", even: "Pair" } as const)[bet]
    : ({ red: "Red", black: "Black", odd: "Odd", even: "Even" } as const)[bet];
}

export function buildRouletteResultEmbed(input: {
  number: number;
  bet: RouletteBet;
  chosenNumber?: number;
  wager: number;
  netCoins: number;
  won: boolean;
  dailyPlayRewardCoins?: number;
  french?: boolean;
}): EmbedBuilder {
  const french = input.french ?? true;
  const color = rouletteColor(input.number);
  const colorLabel = french
    ? color === "green" ? "Vert" : color === "red" ? "Rouge" : "Noir"
    : color === "green" ? "Green" : color === "red" ? "Red" : "Black";
  const colorIcon = color === "green" ? "🟢" : color === "red" ? "🔴" : "⚫";
  const embed = addBotSectionBrand(new EmbedBuilder()
    .setColor(input.won ? BOT_EMBED_COLORS.reward : 0xef4444)
    .setTitle(`🎡 ${input.number} · ${colorIcon} ${colorLabel}`)
    .setDescription(input.won
      ? french ? "🎉 Bien joué, ton pari est gagnant." : "🎉 Nice one, your bet won."
      : french ? "La bille n’a pas suivi ton pari." : "The ball didn't land on your bet.")
    .addFields(
      { name: french ? "🎯 Ton pari" : "🎯 Your bet", value: `**${rouletteBetLabel(input.bet, input.chosenNumber, french)}**`, inline: true },
      { name: french ? "🪙 Mise" : "🪙 Wager", value: `**${formatCasinoCoins(input.wager, french)}**`, inline: true },
      { name: french ? "📊 Gain net" : "📊 Net gain", value: `**${signedCoins(input.netCoins, french)}**`, inline: true },
    )
    .setFooter({ text: french ? "Solde global consultable en privé · /casino solde" : "Check your global balance privately · /casino solde" }), "CASINO", true);

  if ((input.dailyPlayRewardCoins ?? 0) > 0) {
    embed.addFields({
      name: french ? "🎁 Bonus quotidien" : "🎁 Daily bonus",
      value: `**+${formatCasinoCoins(input.dailyPlayRewardCoins ?? 0, french)}**`,
      inline: true,
    });
  }
  return embed;
}
