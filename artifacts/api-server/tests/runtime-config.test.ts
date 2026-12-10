import assert from "node:assert/strict";
import test from "node:test";
import { getServerPort, isDiscordBotEnabled } from "../src/bootstrap/runtime-config.js";

test("PORT parses valid values", () => {
  assert.equal(getServerPort({ PORT: "3000" }), 3000);
  assert.equal(getServerPort({ PORT: "1" }), 1);
  assert.equal(getServerPort({ PORT: "65535" }), 65_535);
});

test("PORT rejects missing, non-integer and out-of-range values clearly", () => {
  assert.throws(() => getServerPort({}), /PORT environment variable is required/);
  for (const bogus of ["", "abc", "3000.5", "0", "-1", "65536", "99999", "NaN", "Infinity"]) {
    // Empty string counts as missing; the rest must name the bad value.
    assert.throws(() => getServerPort({ PORT: bogus }), /PORT/, bogus);
  }
  assert.throws(() => getServerPort({ PORT: "99999" }), /between 1 and 65535/);
});

test("Discord bot is enabled unless explicitly disabled", () => {
  assert.equal(isDiscordBotEnabled({}), true);
  assert.equal(isDiscordBotEnabled({ DISCORD_BOT_ENABLED: "true" }), true);
  assert.equal(isDiscordBotEnabled({ DISCORD_BOT_ENABLED: "false" }), false);
  assert.equal(isDiscordBotEnabled({ DISCORD_BOT_ENABLED: " FALSE " }), false);
});
