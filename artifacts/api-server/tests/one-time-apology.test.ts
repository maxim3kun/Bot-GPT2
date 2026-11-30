import { test } from "node:test";
import assert from "node:assert/strict";
import { handleOneTimeApologyCommand, ONE_TIME_APOLOGY_TEXT } from "../src/discord/one-time-apology.js";

function fixture(overrides: Record<string, unknown> = {}) {
  const sent: unknown[] = [];
  const target = {
    author: { bot: false },
    content: "mais casse toi",
    guildId: "guild-id",
    channelId: "channel-id",
    reply: async (payload: unknown) => { sent.push(payload); },
  };
  const message = {
    author: { id: "562005937884233730" },
    guild: { name: "Las Nochas" },
    guildId: "guild-id",
    channelId: "channel-id",
    channel: { name: "welcome" },
    reference: { messageId: "target-message", channelId: "channel-id", guildId: "guild-id" },
    fetchReference: async () => target,
    reply: async (payload: unknown) => { sent.push(payload); },
    ...overrides,
  };
  return { message, target, sent };
}

test("the owner can send the fixed apology once as a reply to the exact target message", async () => {
  const { message, target, sent } = fixture();
  let claims = 0;
  await handleOneTimeApologyCommand(message as any, async () => { claims += 1; return "claimed"; });
  assert.equal(claims, 1);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], {
    content: ONE_TIME_APOLOGY_TEXT,
    allowedMentions: { parse: [] },
  });
  assert.equal((target as any).reply instanceof Function, true);
});

test("the command rejects non-owners without claiming or sending the apology", async () => {
  const { message, sent } = fixture({ author: { id: "other-user" } });
  let claims = 0;
  await handleOneTimeApologyCommand(message as any, async () => { claims += 1; return "claimed"; });
  assert.equal(claims, 0);
  assert.match(String((sent[0] as any).content), /réservée au propriétaire/i);
});

test("the command refuses another server, channel, or message before claiming", async () => {
  for (const overrides of [
    { guild: { name: "Autre serveur" } },
    { channel: { name: "general" } },
    { fetchReference: async () => ({ author: { bot: false }, content: "autre message", guildId: "guild-id", channelId: "channel-id", reply: async () => {} }) },
  ]) {
    const { message, sent } = fixture(overrides);
    let claims = 0;
    await handleOneTimeApologyCommand(message as any, async () => { claims += 1; return "claimed"; });
    assert.equal(claims, 0);
    assert.equal(sent.length, 1);
  }
});

test("the command does not send again after its one-time action was claimed", async () => {
  const { message, sent } = fixture();
  let replies = 0;
  const target = (await (message as any).fetchReference());
  target.reply = async () => { replies += 1; };
  await handleOneTimeApologyCommand(message as any, async () => "already_claimed");
  assert.equal(replies, 0);
  assert.match(String((sent[0] as any).content), /déjà été envoyée une fois/i);
});
