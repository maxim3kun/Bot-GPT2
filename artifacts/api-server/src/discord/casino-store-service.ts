import {
  casinoGamesCol,
  casinoWalletsCol,
  isMongoConnected,
} from "../lib/db.js";
import {
  createCasinoWalletContext,
  type CasinoWalletService,
  type GameCollection,
  type WalletCollection,
} from "./casino-store-shared.js";
import { createCasinoCosmeticsMethods } from "./casino-store-cosmetics.js";
import { createCasinoWalletMethods } from "./casino-store-wallet.js";
import { createCasinoChallengeMethods } from "./casino-store-challenges.js";

export function createCasinoWalletService(
  getCollection: () => WalletCollection | null,
  isReady: () => boolean,
  now: () => Date = () => new Date(),
  getGamesCollection: () => GameCollection | null = () => casinoGamesCol,
): CasinoWalletService {
  const context = createCasinoWalletContext(getCollection, isReady, now, getGamesCollection);
  const wallet = createCasinoWalletMethods(context);
  const cosmetics = createCasinoCosmeticsMethods(context);
  const challenges = createCasinoChallengeMethods(context);
  return {
    balance: wallet.balance,
    profileCosmetics: cosmetics.profileCosmetics,
    buyProfileCosmetic: cosmetics.buyProfileCosmetic,
    checkoutProfileCosmetics: cosmetics.checkoutProfileCosmetics,
    equipProfileCosmetic: cosmetics.equipProfileCosmetic,
    buyChallengeRewardBoost: cosmetics.buyChallengeRewardBoost,
    change: wallet.change,
    tip: wallet.tip,
    tipSummary: wallet.tipSummary,
    claimDailyPlayReward: challenges.claimDailyPlayReward,
    gameChallengeProgress: challenges.gameChallengeProgress,
    claimGameChallenge: challenges.claimGameChallenge,
    claimDaily: wallet.claimDaily,
    lockGame: wallet.lockGame,
    unlockGame: wallet.unlockGame,
    activeGame: wallet.activeGame,
  };
}

export const casinoWallet = createCasinoWalletService(
  () => casinoWalletsCol,
  () => isMongoConnected(),
);
