import assert from "node:assert/strict";
import test from "node:test";
import { isVirtualTipReference } from "../src/discord/casino-tip-memory.js";

test("virtual tip context activates for the speaker's own tip history", () => {
  assert.equal(isVirtualTipReference("Tu te souviens de mes tips ?"), true);
  assert.equal(isVirtualTipReference("I tipped you last week"), true);
  assert.equal(isVirtualTipReference("Merci pour mon soutien au bot"), true);
});

test("unrelated advice and another member's tip do not load private tip context", () => {
  assert.equal(isVirtualTipReference("Do you have any tips for cooking rice?"), false);
  assert.equal(isVirtualTipReference("How much did Alex tip you?"), false);
  assert.equal(isVirtualTipReference("Je veux acheter un rôle cosmétique"), false);
});
