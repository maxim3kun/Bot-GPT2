import assert from "node:assert/strict";
import test from "node:test";
import { formatBirthdayDate, getBirthdayCopy } from "../src/discord/birthday-copy.js";
import { canDeleteBirthday, getGuildBirthdayEntries } from "../src/discord/birthday-scope.js";

test("Birthday command and announcements have French copy", () => {
  const copy = getBirthdayCopy("fr");
  assert.match(copy.addUsage, /Utilisation/);
  assert.match(copy.serverOnly, /Utilise cette commande dans un serveur/);
  assert.match(copy.invalidDate, /Date invalide/);
  assert.equal(copy.saved("Maxime", formatBirthdayDate(25, 12, "fr")), "🎂 Anniversaire enregistré ! **Maxime** — **25 décembre** 🎉");
  assert.equal(copy.inDays(2), " *(dans 2 jours)*");
  assert.equal(copy.listTitle, "🎂 Anniversaires des membres du serveur");
  assert.equal(copy.registered(2), "2 anniversaires enregistrés");
  assert.match(copy.helpDescription, /Enregistrer un anniversaire/);
  assert.equal(copy.removeOwnOnly, "❌ Tu peux uniquement supprimer ton propre anniversaire.");
  assert.equal(copy.announcementTitle("🎂"), "🎂 Joyeux anniversaire !");
  assert.match(copy.announcementDescription("123", "Maxime"), /souhaite un très joyeux anniversaire/);
});

test("English remains available and French dates use French month names", () => {
  const copy = getBirthdayCopy("en");
  assert.equal(copy.saved("Maxime", formatBirthdayDate(25, 12, "en")), "🎂 Birthday saved! **Maxime** — **December 25** 🎉");
  assert.equal(formatBirthdayDate(25, 12, "fr"), "25 décembre");
  assert.equal(copy.announcementTitle("🎉"), "🎉 Happy Birthday!");
});

test("birthday lists show globally stored dates only for current server members", () => {
  const sharedUser = { userId: "42", userName: "Max", day: 25, month: 12 };
  const otherUser = { userId: "99", userName: "Alex", day: 2, month: 4 };
  const birthdays = new Map([
    [sharedUser.userId, sharedUser],
    [otherUser.userId, otherUser],
  ]);

  assert.deepEqual(
    getGuildBirthdayEntries(birthdays, new Set(["42"])),
    [sharedUser],
  );
  assert.deepEqual(
    getGuildBirthdayEntries(birthdays, new Set(["42", "99"])),
    [sharedUser, otherUser],
  );
  assert.deepEqual(getGuildBirthdayEntries(birthdays, new Set(["123"])), []);
});

test("a birthday can only be deleted by its owner", () => {
  assert.equal(canDeleteBirthday("42", "42"), true);
  assert.equal(canDeleteBirthday("42", "99"), false);
});
