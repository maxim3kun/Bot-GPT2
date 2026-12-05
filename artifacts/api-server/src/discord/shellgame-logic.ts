export type ShellGameRevealOutcome = "win" | "lose";

/**
 * Reveal files are indexed by the cup's original identity, not its final slot.
 * The ball starts under original cup 1 and follows it through every shuffle;
 * metadata.winningCup is the numbered slot where that cup ends up.
 */
export function shellGameRevealAssetFilename(outcome: ShellGameRevealOutcome): string {
  return `reveal_${outcome}_1.gif`;
}
