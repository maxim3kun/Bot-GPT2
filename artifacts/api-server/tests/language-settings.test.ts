import assert from "node:assert/strict";
import { rm, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fixture } from "./fixtures/language-settings.js";
import {
  clearUserLang,
  getUserLangOverride,
  initUserLangStore,
  setUserLang,
  USER_LANGUAGES,
} from "../src/discord/user-lang-store.js";
import { getEffectiveLanguage } from "../src/discord/effective-language.js";
import { handleSetLanguageCommand } from "../src/discord/server-language-command.js";
import { resolveAiResponseLanguage } from "../src/discord/ai-language-guard.js";

const storePath = path.join(process.cwd(), "data", "user-langs.json");

test.beforeEach(async () => {
  fixture.mongoReady = true;
  fixture.mongoReadFails = false;
  fixture.mongoWriteFails = false;
  fixture.guildWriteFails = false;
  fixture.preferences.clear();
  fixture.guildLanguages.clear();
  fixture.isAdmin = false;
  fixture.canManageGuild = false;
  await rm(path.dirname(storePath), { recursive: true, force: true });
  await initUserLangStore();
});

function commandMessage(options: {
  guildId?: string | null;
  admin?: boolean;
  manageGuild?: boolean;
} = {}) {
  const replies: string[] = [];
  return {
    replies,
    message: {
      guildId: options.guildId === undefined ? "123456789012345678" : options.guildId,
      member: {
        permissions: {
          has: (permission: bigint) => permission === 1n
            ? options.admin ?? false
            : permission === 2n ? options.manageGuild ?? false : false,
        },
      },
      reply: async (content: string) => { replies.push(content); },
    } as never,
  };
}

test("personal language saves in MongoDB, reloads after restart, and reset inherits the server", async () => {
  fixture.guildLanguages.set("123456789012345678", "de");
  assert.equal(await setUserLang("member-1", "fr"), true);
  assert.equal(getUserLangOverride("member-1"), "fr");

  await rm(storePath, { force: true });
  await initUserLangStore();
  assert.equal(getUserLangOverride("member-1"), "fr");
  assert.equal(getEffectiveLanguage("123456789012345678", "member-1"), "fr");

  assert.equal(await clearUserLang("member-1"), true);
  assert.equal(fixture.preferences.has("member-1"), false);
  assert.equal(getEffectiveLanguage("123456789012345678", "member-1"), "de");
  await initUserLangStore();
  assert.equal(getUserLangOverride("member-1"), undefined);
});

test("existing JSON preferences are kept as fallback and migrated when MongoDB is ready", async () => {
  fixture.mongoReady = false;
  await mkdir(path.dirname(storePath), { recursive: true });
  await writeFile(storePath, JSON.stringify({ legacyUser: "es", invalidUser: "xx" }), "utf8");
  await initUserLangStore();
  assert.equal(getUserLangOverride("legacyUser"), "es");
  assert.equal(getUserLangOverride("invalidUser"), undefined);

  fixture.mongoReady = true;
  await initUserLangStore();
  assert.equal(fixture.preferences.get("legacyUser"), "es");
  assert.equal(getUserLangOverride("legacyUser"), "es");
});

test("JSON fallback reloads preferences and failed MongoDB writes do not report success", async () => {
  fixture.mongoReady = false;
  assert.equal(await setUserLang("localUser", "it"), true);
  await initUserLangStore();
  assert.equal(getUserLangOverride("localUser"), "it");

  fixture.mongoReady = true;
  fixture.mongoWriteFails = true;
  assert.equal(await setUserLang("failedUser", "pl"), false);
  assert.equal(getUserLangOverride("failedUser"), undefined);
  fixture.preferences.set("existingUser", "fr");
  await initUserLangStore();
  assert.equal(await clearUserLang("existingUser"), false);
  assert.equal(getUserLangOverride("existingUser"), "fr");
});

test("conversation language detection remains ahead of personal and server defaults", () => {
  assert.equal(resolveAiResponseLanguage("bonjour", "en", "de"), "fr");
  assert.equal(resolveAiResponseLanguage("hmm", "pl", "de"), "pl");
  assert.equal(resolveAiResponseLanguage("hmm", undefined, "en"), "fr");
});

test("!set lang accepts every supported code, but only server admins can change it", async () => {
  fixture.guildLanguages.set("123456789012345678", "de");
  const { message, replies } = commandMessage({ manageGuild: true });
  for (const lang of USER_LANGUAGES) {
    await handleSetLanguageCommand(message, ["lang", lang], "!", "en");
    assert.match(replies.at(-1) ?? "", /Server default language changed|Langue par défaut du serveur réglée/u);
    assert.equal(fixture.guildLanguages.get("123456789012345678"), lang);
  }

  const denied = commandMessage();
  await handleSetLanguageCommand(denied.message, ["lang", "fr"], "!", "en");
  assert.match(denied.replies[0] ?? "", /Only admins|administrateurs/u);

  const invalid = commandMessage({ admin: true });
  await handleSetLanguageCommand(invalid.message, ["lang", "xx"], "!", "en");
  assert.match(invalid.replies[0] ?? "", /Invalid language|Langue invalide/u);
  assert.match(invalid.replies[0] ?? "", /!set lang/u);
  assert.equal(fixture.guildLanguages.get("123456789012345678"), "tr");
});

test("!set lang reports server status and failed saves without confirming a change", async () => {
  fixture.guildLanguages.set("123456789012345678", "fr");
  const status = commandMessage();
  await handleSetLanguageCommand(status.message, ["lang"], "!", "en");
  assert.match(status.replies[0] ?? "", /Français/u);
  assert.match(status.replies[0] ?? "", /!set lang fr/u);

  fixture.guildWriteFails = true;
  const failed = commandMessage({ admin: true });
  await handleSetLanguageCommand(failed.message, ["lang", "de"], "!", "en");
  assert.match(failed.replies[0] ?? "", /could not be saved/u);
  assert.equal(fixture.guildLanguages.get("123456789012345678"), "fr");
});
