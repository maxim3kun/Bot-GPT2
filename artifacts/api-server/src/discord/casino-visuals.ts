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

function signedCoins(amount: number): string {
  if (amount > 0) return `+${formatCasinoCoins(amount)}`;
  if (amount < 0) return `−${formatCasinoCoins(Math.abs(amount))}`;
  return formatCasinoCoins(0);
}

function blackjackResultLabel(result?: string): string {
  const labels: Record<string, string> = {
    blackjack: "✨ Blackjack naturel",
    win: "🏆 Victoire",
    push: "🤝 Égalité",
    lose: "💥 Défaite",
    bust: "💥 Plus de 21",
  };
  return result ? labels[result] ?? "Partie terminée" : "Partie terminée";
}

function cardRow(cards: PlayingCard[]): string {
  return cards.map(cardLabel).join("　");
}

export function buildBlackjackEmbed(
  game: Pick<CasinoGameDoc, "wager" | "netCoins" | "dailyPlayRewardCoins">,
  state: Pick<{ playerCards: PlayingCard[]; dealerCards: PlayingCard[] }, "playerCards" | "dealerCards">,
  finished: boolean,
  result?: string,
): EmbedBuilder {
  const player = handValue(state.playerCards);
  const dealer = handValue(state.dealerCards);
  const title = finished ? blackjackResultLabel(result) : "À toi de jouer";
  const color = !finished
    ? BOT_EMBED_COLORS.brand
    : result === "lose" || result === "bust"
      ? 0xef4444
      : result === "push"
        ? BOT_EMBED_COLORS.neutral
        : BOT_EMBED_COLORS.reward;
  const dealerCards = finished ? cardRow(state.dealerCards) : `${cardRow([state.dealerCards[0]!])}　🂠`;
  const dealerTotal = finished ? `Total · **${dealer.total}**` : "Une carte est cachée";
  const embed = addBotSectionBrand(new EmbedBuilder()
    .setColor(color)
    .setTitle("🂡 Blackjack")
    .setDescription(`${title}${finished ? "" : "\nChoisis une action avec les boutons."}`)
    .addFields(
      {
        name: `🙋 Ta main · ${player.total}`,
        value: `**${cardRow(state.playerCards)}**`,
        inline: true,
      },
      {
        name: `🎩 Croupier · ${finished ? dealer.total : "?"}`,
        value: `**${dealerCards}**\n${dealerTotal}`,
        inline: true,
      },
      { name: "🪙 Mise", value: `**${formatCasinoCoins(game.wager)}**`, inline: true },
    )
    .setFooter({ text: "Solde global · /casino solde" }), "CASINO", true);

  if (finished) {
    embed.addFields({
      name: "📊 Gain net",
      value: `**${signedCoins(game.netCoins ?? 0)}**`,
      inline: true,
    });
  }
  if (finished && (game.dailyPlayRewardCoins ?? 0) > 0) {
    embed.addFields({
      name: "🎁 Bonus quotidien",
      value: `**+${formatCasinoCoins(game.dailyPlayRewardCoins ?? 0)}**`,
      inline: true,
    });
  }
  return embed;
}

function rouletteBetLabel(bet: RouletteBet, chosenNumber?: number): string {
  if (bet === "number") return `Numéro ${chosenNumber ?? "?"}`;
  return ({ red: "Rouge", black: "Noir", odd: "Impair", even: "Pair" } as const)[bet];
}

export function buildRouletteResultEmbed(input: {
  number: number;
  bet: RouletteBet;
  chosenNumber?: number;
  wager: number;
  netCoins: number;
  won: boolean;
  dailyPlayRewardCoins?: number;
}): EmbedBuilder {
  const color = rouletteColor(input.number);
  const colorLabel = color === "green" ? "Vert" : color === "red" ? "Rouge" : "Noir";
  const colorIcon = color === "green" ? "🟢" : color === "red" ? "🔴" : "⚫";
  const embed = addBotSectionBrand(new EmbedBuilder()
    .setColor(input.won ? BOT_EMBED_COLORS.reward : 0xef4444)
    .setTitle(`🎡 ${input.number} · ${colorIcon} ${colorLabel}`)
    .setDescription(input.won ? "🎉 Bien joué, ton pari est gagnant." : "La bille n’a pas suivi ton pari.")
    .addFields(
      { name: "🎯 Ton pari", value: `**${rouletteBetLabel(input.bet, input.chosenNumber)}**`, inline: true },
      { name: "🪙 Mise", value: `**${formatCasinoCoins(input.wager)}**`, inline: true },
      { name: "📊 Gain net", value: `**${signedCoins(input.netCoins)}**`, inline: true },
    )
    .setFooter({ text: "Solde global consultable en privé · /casino solde" }), "CASINO", true);

  if ((input.dailyPlayRewardCoins ?? 0) > 0) {
    embed.addFields({
      name: "🎁 Bonus quotidien",
      value: `**+${formatCasinoCoins(input.dailyPlayRewardCoins ?? 0)}**`,
      inline: true,
    });
  }
  return embed;
}
