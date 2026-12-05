import assert from "node:assert/strict";
import test from "node:test";
import { parseDirectMessagePlan } from "../src/discord/direct-message-request.js";

const shared = {
  requesterId: "100",
  botId: "101",
  prefix: "!",
};

test("Natural mention request prepares a message without sending it automatically", () => {
  const plan = parseDirectMessagePlan({
    ...shared,
    naturalRequestAllowed: true,
    content: "<@101> Dis à <@102> de me donner des sushis",
    mentionIds: ["101", "102"],
  });
  assert.deepEqual(plan, {
    kind: "send",
    targetId: "102",
    body: "Tu peux me donner des sushis ?",
  });
});

test("Natural request syntax does not activate without addressing the bot", () => {
  const plan = parseDirectMessagePlan({
    ...shared,
    naturalRequestAllowed: false,
    content: "Dis à <@102> de me donner des sushis",
    mentionIds: ["102"],
  });
  assert.equal(plan, null);
});

test("a conversational 'dis-moi' question mentioning only the bot is not mistaken for a DM", () => {
  const plan = parseDirectMessagePlan({
    ...shared,
    naturalRequestAllowed: true,
    content: "Dis moi pour mon exposé sur quoi se basent les complotistes ? <@101>",
    mentionIds: ["101"],
  });
  assert.equal(plan, null);
});

test("Explicit !dm request preserves the requested text and neutralizes mentions", () => {
  const plan = parseDirectMessagePlan({
    ...shared,
    naturalRequestAllowed: false,
    content: "!dm <@102> Salut @everyone, regarde <@103> et <#104>",
    mentionIds: ["102", "103"],
  });
  assert.deepEqual(plan, {
    kind: "send",
    targetId: "102",
    body: "Salut @[groupe], regarde [mention] et [salon]",
  });
});

test("Request requires exactly one recipient", () => {
  const plan = parseDirectMessagePlan({
    ...shared,
    naturalRequestAllowed: true,
    content: "<@101> Envoie à <@102> et <@103> salut",
    mentionIds: ["101", "102", "103"],
  });
  assert.deepEqual(plan, { kind: "invalid", reason: "one-target" });
});

test("Request requires a non-empty message within Discord size bounds", () => {
  const empty = parseDirectMessagePlan({
    ...shared,
    naturalRequestAllowed: false,
    content: "!dm <@102>",
    mentionIds: ["102"],
  });
  const tooLong = parseDirectMessagePlan({
    ...shared,
    naturalRequestAllowed: false,
    content: `!dm <@102> ${"a".repeat(1_501)}`,
    mentionIds: ["102"],
  });
  assert.deepEqual(empty, { kind: "invalid", reason: "empty" });
  assert.deepEqual(tooLong, { kind: "invalid", reason: "too-long" });
});
