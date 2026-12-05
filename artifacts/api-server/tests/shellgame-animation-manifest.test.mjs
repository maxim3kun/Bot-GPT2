import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GAME_ANIMATIONS, shellGameWinningCup } from "../scripts/shellgame-animation-manifest.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const assetRoot = path.resolve(here, "../public/shellgame");
let checked = 0;

for (const [difficulty, animations] of Object.entries(GAME_ANIMATIONS)) {
  for (const [index, animation] of animations.entries()) {
    const animationName = `animation${String(index + 1).padStart(3, "0")}`;
    const directory = path.join(assetRoot, difficulty, animationName);
    const metadata = JSON.parse(await readFile(path.join(directory, "metadata.json"), "utf8"));
    const expectedCup = shellGameWinningCup(difficulty === "easy" ? 3 : difficulty === "medium" ? 4 : 5, animation.swaps);
    assert.equal(metadata.winningCup, expectedCup, `${difficulty}/${animationName} metadata must match the rendered ball position`);
    await readFile(path.join(directory, "animation.gif"));
    await readFile(path.join(directory, "final.png"));
    await readFile(path.join(directory, `reveal_win_${expectedCup}.gif`));
    await readFile(path.join(directory, `reveal_lose_${expectedCup}.gif`));
    checked += 1;
  }
}

console.log(`Validated ${checked} Shell Game animation sets against their visual winning cup.`);
