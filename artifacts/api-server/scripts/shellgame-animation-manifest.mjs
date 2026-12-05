export const GAME_ANIMATIONS = {
  easy: [
    { swaps: [[0,1],[1,2],[0,2],[0,1],[1,2],[0,2],[1,2],[0,1],[0,2],[0,1]] },
    { swaps: [[1,2],[0,1],[0,2],[1,2],[0,1],[1,2],[0,2],[0,1],[1,2],[0,2]] },
    { swaps: [[0,2],[0,1],[1,2],[0,2],[1,2],[0,1],[0,2],[1,2],[0,1],[1,2]] },
    { swaps: [[0,1],[0,2],[1,2],[0,1],[0,2],[1,2],[0,2],[0,1],[1,2],[0,1]] },
    { swaps: [[1,2],[0,2],[0,1],[0,2],[1,2],[0,1],[0,2],[0,1],[1,2],[0,2]] },
  ],
  medium: [
    { swaps: [[0,1],[2,3],[1,2],[0,3],[1,3],[0,2],[1,2],[0,1],[2,3],[0,3],[1,2],[0,1]] },
    { swaps: [[0,2],[1,3],[0,1],[2,3],[1,2],[0,3],[2,3],[0,1],[1,3],[0,2],[1,2],[2,3]] },
    { swaps: [[1,2],[0,3],[0,2],[1,3],[0,1],[2,3],[1,2],[0,3],[0,1],[1,3],[2,3],[0,2]] },
    { swaps: [[0,2],[0,1],[1,3],[2,3],[0,2],[1,2],[0,3],[1,3],[0,1],[2,3],[1,2],[0,2]] },
    { swaps: [[0,1],[1,2],[2,3],[0,3],[1,3],[0,2],[1,2],[0,1],[2,3],[0,3],[1,3],[0,2]] },
  ],
  hard: [
    { swaps: [[0,1],[3,4],[1,2],[2,4],[0,3],[1,3],[0,2],[1,4],[0,1],[3,4],[1,2],[2,3],[0,4],[1,3]] },
    { swaps: [[0,4],[1,3],[0,2],[2,4],[0,1],[3,4],[1,2],[0,3],[2,3],[1,4],[0,2],[3,4],[1,3],[0,4]] },
    { swaps: [[0,2],[1,4],[0,3],[2,4],[1,3],[0,4],[2,3],[0,1],[1,2],[3,4],[0,3],[1,4],[2,4],[0,2]] },
    { swaps: [[1,2],[0,4],[2,3],[0,2],[1,4],[3,4],[0,3],[1,3],[0,2],[2,4],[0,1],[1,4],[3,4],[0,3]] },
    { swaps: [[0,3],[1,2],[0,4],[2,3],[1,4],[0,1],[3,4],[0,2],[1,3],[2,4],[0,1],[3,4],[1,2],[0,3]] },
  ],
};

export const TEST_SWAPS = [[0,1],[1,2],[0,2],[0,1],[1,2],[0,2],[1,2],[0,1],[0,2],[1,2]];

/**
 * The generator keeps cup objects indexed by their original identity and
 * swaps their final coordinates by the listed indices. Cup 1 carries the
 * ball for the entire shuffle, so its final coordinate determines the answer.
 */
export function shellGameWinningCup(cupCount, swaps) {
  if (!Number.isInteger(cupCount) || cupCount < 2 || cupCount > 5) {
    throw new RangeError("Cup count must be from 2 to 5.");
  }
  const finalPositions = Array.from({ length: cupCount }, (_, index) => index);
  for (const [left, right] of swaps) {
    if (!Number.isInteger(left) || !Number.isInteger(right) || left < 0 || right < 0 || left >= cupCount || right >= cupCount) {
      throw new RangeError("Swap indices must refer to existing cups.");
    }
    [finalPositions[left], finalPositions[right]] = [finalPositions[right], finalPositions[left]];
  }
  return finalPositions[0] + 1;
}
