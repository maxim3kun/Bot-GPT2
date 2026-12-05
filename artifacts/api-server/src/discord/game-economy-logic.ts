import { randomInt } from "node:crypto";

export const MAX_GAME_WAGER = 5_000;
export const DAILY_GAME_COINS = 200;
export const DAILY_GAME_COOLDOWN_MS = 24 * 60 * 60 * 1000;
export const DAILY_PLAY_REWARD_COINS = 50;
export const MAX_CASINO_SHOP_PRICE = 100_000;

export type RouletteBet = "red" | "black" | "odd" | "even" | "number";

const RED_NUMBERS = new Set([
  1, 3, 5, 7, 9, 12, 14, 16, 18,
  19, 21, 23, 25, 27, 30, 32, 34, 36,
]);

export function rouletteColor(number: number): "green" | "red" | "black" {
  if (!Number.isInteger(number) || number < 0 || number > 36) throw new RangeError("Roulette result must be from 0 to 36.");
  if (number === 0) return "green";
  return RED_NUMBERS.has(number) ? "red" : "black";
}

export function roulettePayout(
  wager: number,
  bet: RouletteBet,
  result: number,
  chosenNumber?: number,
): { payout: number; won: boolean; netCoins: number } {
  if (!Number.isSafeInteger(wager) || wager < 1 || wager > MAX_GAME_WAGER) {
    throw new RangeError(`Wager must be an integer from 1 to ${MAX_GAME_WAGER}.`);
  }
  const color = rouletteColor(result);
  const won = bet === "number"
    ? Number.isInteger(chosenNumber) && chosenNumber === result
    : bet === "red" || bet === "black"
      ? color === bet
      : result !== 0 && (bet === "even" ? result % 2 === 0 : result % 2 === 1);
  const payout = won ? (bet === "number" ? wager * 36 : wager * 2) : 0;
  return { payout, won, netCoins: payout - wager };
}

export function spinRoulette(randomBelow: (maxExclusive: number) => number = randomInt): number {
  return randomBelow(37);
}

export type CardRank = "A" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "10" | "J" | "Q" | "K";
export type CardSuit = "♠" | "♥" | "♦" | "♣";
export interface PlayingCard { rank: CardRank; suit: CardSuit }

const CARD_RANKS: CardRank[] = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
const CARD_SUITS: CardSuit[] = ["♠", "♥", "♦", "♣"];

export function createShuffledDeck(randomBelow: (maxExclusive: number) => number = randomInt): PlayingCard[] {
  const deck = CARD_SUITS.flatMap(suit => CARD_RANKS.map(rank => ({ rank, suit })));
  for (let index = deck.length - 1; index > 0; index -= 1) {
    const other = randomBelow(index + 1);
    [deck[index], deck[other]] = [deck[other]!, deck[index]!];
  }
  return deck;
}

export function cardLabel(card: PlayingCard): string {
  return `${card.rank}${card.suit}`;
}

export function handValue(cards: PlayingCard[]): { total: number; soft: boolean } {
  let total = 0;
  let aces = 0;
  for (const card of cards) {
    if (card.rank === "A") {
      total += 1;
      aces += 1;
    } else if (["J", "Q", "K"].includes(card.rank)) {
      total += 10;
    } else {
      total += Number(card.rank);
    }
  }
  const soft = aces > 0 && total + 10 <= 21;
  return { total: total + (soft ? 10 : 0), soft };
}

export function isNaturalBlackjack(cards: PlayingCard[]): boolean {
  return cards.length === 2 && handValue(cards).total === 21;
}

export type BlackjackOutcome = "blackjack" | "win" | "push" | "lose";

export function settleBlackjack(
  playerCards: PlayingCard[],
  dealerCards: PlayingCard[],
  wager: number,
): { outcome: BlackjackOutcome; payout: number; netCoins: number } {
  if (!Number.isSafeInteger(wager) || wager < 1 || wager > MAX_GAME_WAGER) {
    throw new RangeError(`Wager must be an integer from 1 to ${MAX_GAME_WAGER}.`);
  }
  const player = handValue(playerCards).total;
  const dealer = handValue(dealerCards).total;
  const playerNatural = isNaturalBlackjack(playerCards);
  const dealerNatural = isNaturalBlackjack(dealerCards);

  let outcome: BlackjackOutcome;
  if (player > 21) outcome = "lose";
  else if (dealerNatural && !playerNatural) outcome = "lose";
  else if (playerNatural && !dealerNatural) outcome = "blackjack";
  else if (dealer > 21 || player > dealer) outcome = "win";
  else if (player === dealer) outcome = "push";
  else outcome = "lose";

  const payout = outcome === "blackjack"
    ? wager + Math.floor(wager * 1.5)
    : outcome === "win" ? wager * 2
      : outcome === "push" ? wager : 0;
  return { outcome, payout, netCoins: payout - wager };
}

export function dealerShouldHit(cards: PlayingCard[]): boolean {
  return handValue(cards).total < 17;
}

/**
 * Asset generation swaps specific cup objects by their original index.
 * Track the original ball cup's final slot, not the slot index as if it
 * were itself a cup identity.
 */
