import assert from "node:assert/strict";
import {
  buildInviteUrl,
  buildPublicStatus,
  resolveActivityClientId,
} from "../src/lib/public-status.js";

// Offline / not yet logged in: no invite URL, still a clean payload.
const offline = buildPublicStatus(
  { guildCount: 0, startedAt: 0, botTag: "Bot", botAvatarUrl: null, botId: "" },
  12,
);
assert.equal(offline.online, false);
assert.equal(offline.inviteUrl, null);
assert.equal(offline.websiteUrl, "https://www.maximegpt.com/");

// Online: aggregate fields only, invite URL built from the bot id.
const online = buildPublicStatus(
  {
    guildCount: 3,
    startedAt: 0,
    botTag: "MaximeGPT4#2660",
    botAvatarUrl: "https://cdn.example/avatar.png",
    botId: "123456789012345678",
  },
  3661.9,
);
assert.equal(online.online, true);
assert.equal(online.uptimeSeconds, 3661);
assert.equal(online.guildCount, 3);
assert.ok(online.inviteUrl?.startsWith("https://discord.com/oauth2/authorize?"));
assert.ok(online.inviteUrl?.includes("client_id=123456789012345678"));
// Nothing private leaks into the public payload.
assert.deepEqual(Object.keys(online).sort(), [
  "activityClientId", "botTag", "guildCount", "inviteUrl", "online",
  "uptimeSeconds", "websiteUrl",
]);

// Activity app id: env wins, bot id is the fallback, junk never leaks.
assert.equal(
  resolveActivityClientId({ DISCORD_ACTIVITY_CLIENT_ID: "111111111111111111" }, "123456789012345678"),
  "111111111111111111",
);
assert.equal(resolveActivityClientId({}, "123456789012345678"), "123456789012345678");
assert.equal(resolveActivityClientId({ DISCORD_CLIENT_ID: "nope" }, ""), null);

// Malformed ids never produce an invite URL.
assert.equal(buildInviteUrl(""), null);
assert.equal(buildInviteUrl("not-an-id"), null);
assert.equal(buildInviteUrl("123"), null);

console.log("public-status: ok");
