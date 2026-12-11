/**
 * Shell Game — Three Cup Monte Discord mini-game
 *
 * Flow:
 *  1. /shellgame [difficulty] → startShellGame()
 *  2. Intro GIF: ball visible under cup 1 (2.5s)
 *  3. Shuffle GIF: cups move around
 *  4. Choice buttons: player picks a cup (15s timeout)
 *  5. Reveal GIF: win or lose + rewards
 */

/**
 * Façade Shell Game : ré-exporte l'API publique depuis les modules shellgame-*.
 */

export type { Difficulty } from "./shellgame-shared.js";
export { startShellGame, handleShellGameButton } from "./shellgame-game.js";
export { handleAnimationTest } from "./shellgame-assets.js";
export { showShellGameStats } from "./shellgame-stats.js";
