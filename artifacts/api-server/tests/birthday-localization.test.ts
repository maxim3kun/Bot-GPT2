import assert from "node:assert/strict";
import test from "node:test";
import { formatBirthdayDate, getBirthdayCopy } from "../src/discord/birthday-copy.js";
import { getGuildBirthdayEntries, parseLegacyBirthdayCommand } from "../src/discord/birthday-scope.js";

test("Birthday command and announcements have French copy", () => {
  const copy = getBirthdayCopy("fr");
  assert.match(copy.addUsage, /Utilisation/);
  assert.match(copy.serverOnly, /séparés par serveur/);
  assert.match(copy.invalidDate, /Date invalide/);
  assert.equal(copy.saved("Maxime", formatBirthdayDate(25, 12, "fr")), "🎂 Anniversaire enregistré ! **Maxime** — **25 décembre** 🎉");
  assert.equal(copy.inDays(2), " *(dans 2 jours)*");
  assert.equal(copy.listTitle, "🎂 Anniversaires du serveur");
  assert.equal(copy.registered(2), "2 anniversaires enregistrés");
  assert.match(copy.helpDescription, /Enregistrer un anniversaire/);
  assert.equal(copy.announcementTitle("🎂"), "🎂 Joyeux anniversaire !");
  assert.match(copy.announcementDescription("123", "Maxime"), /souhaite un très joyeux anniversaire/);
});

test("English remains available and French dates use French month names", () => {
  const copy = getBirthdayCopy("en");
  assert.equal(copy.saved("Maxime", formatBirthdayDate(25, 12, "en")), "🎂 Birthday saved! **Maxime** — **December 25** 🎉");
  assert.equal(formatBirthdayDate(25, 12, "fr"), "25 décembre");
  assert.equal(copy.announcementTitle("🎉"), "🎉 Happy Birthday!");
});

test("birthday lists and announcements can only read entries for the requested guild", () => {
  const sharedUser = { userId: "42", userName: "Max", day: 25, month: 12 };
  const otherUser = { userId: "99", userName: "Alex", day: 2, month: 4 };
  const byGuild = new Map([
    ["guild-a", new Map([[sharedUser.userId, sharedUser]])],
    ["guild-b", new Map([[otherUser.userId, otherUser]])],
  ]);

  assert.deepEqual(getGuildBirthdayEntries(byGuild, "guild-a"), [sharedUser]);
  assert.deepEqual(getGuildBirthdayEntries(byGuild, "guild-b"), [otherUser]);
  assert.deepEqual(getGuildBirthdayEntries(byGuild, "guild-c"), []);
});

test("legacy birthday commands identify the user and exact date without inferring a server", () => {
  assert.deepEqual(
    parseLegacyBirthdayCommand("!anniversaire add 26/08", "user-1", ["!"]),
    { userId: "user-1", userName: "", day: 26, month: 8 },
  );
  assert.deepEqual(
    parseLegacyBirthdayCommand("?b add 4-2 <@!12345>", "user-1", ["?", "!"]),
    { userId: "12345", userName: "", day: 4, month: 2 },
  );
  assert.equal(parseLegacyBirthdayCommand("!birthday add 32/02", "user-1", ["!"]), null);
  assert.equal(parseLegacyBirthdayCommand("I was born 26/08", "user-1", ["!"]), null);
});
