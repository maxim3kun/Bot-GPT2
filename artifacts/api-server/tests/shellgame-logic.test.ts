import assert from "node:assert/strict";
import { shellGameRevealAssetFilename } from "../src/discord/shellgame-logic.js";

assert.equal(shellGameRevealAssetFilename("win"), "reveal_win_1.gif");
assert.equal(shellGameRevealAssetFilename("lose"), "reveal_lose_1.gif");

console.log("Shell Game reveal assets follow the ball-carrying cup, not the final slot number.");
