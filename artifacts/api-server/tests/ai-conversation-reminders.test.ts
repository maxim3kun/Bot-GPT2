import assert from "node:assert/strict";
import test from "node:test";
import {
  createConversationAgendaEvent,
  createConversationReminder,
  listPendingConversationReminders,
  type PrivateAgendaData,
} from "../src/discord/private-agenda.js";
import type { PrivateAgendaDependencies } from "../src/discord/private-agenda.js";
import {
  buildReminderCancelRow,
  parseConversationAgendaEvent,
  parseConversationReminder,
  parseConversationReminderManagement,
} from "../src/discord/ai-conversation-reminders.js";

test("Explicit natural reminder resolves a local date and time using the agenda timezone", () => {
  const now = Date.parse("2026-12-04T12:00:00.000Z");
  assert.deepEqual(
    parseConversationReminder("Rappelle-moi demain à 15h d'appeler le dentiste", now, "Europe/Paris", "explicit"),
    {
      kind: "ready",
      source: "explicit",
      dueAtMs: Date.parse("2026-12-05T14:00:00.000Z"),
      title: "appeler le dentiste",
    },
  );
});

test("Explicit relative reminder uses the requested elapsed duration", () => {
  const now = Date.parse("2026-12-04T12:00:00.000Z");
  assert.deepEqual(
    parseConversationReminder("Rappelle-moi dans 30 minutes d'appeler le dentiste", now, "Europe/Paris", "explicit"),
    {
      kind: "ready",
      source: "explicit",
      dueAtMs: now + 30 * 60_000,
      title: "appeler le dentiste",
    },
  );
});

test("Natural reminder management cancels by date and moves a named reminder", () => {
  const now = Date.parse("2026-12-04T12:00:00.000Z");
  assert.deepEqual(
    parseConversationReminderManagement("Annule le rappel de demain", now, "Europe/Paris"),
    {
      kind: "ready",
      action: "cancel",
      targetDate: "2026-12-05",
      titleTerms: [],
    },
  );
  assert.deepEqual(
    parseConversationReminderManagement("Décale le rappel du dentiste à demain 16h", now, "Europe/Paris"),
    {
      kind: "ready",
      action: "reschedule",
      titleTerms: ["dentiste"],
      dueAtMs: Date.parse("2026-12-05T15:00:00.000Z"),
    },
  );
  assert.deepEqual(
    parseConversationReminderManagement(
      "Décale le rappel de demain à aujourd’hui 16h",
      now,
      "Europe/Paris",
    ),
    {
      kind: "ready",
      action: "reschedule",
      targetDate: "2026-12-05",
      titleTerms: [],
      dueAtMs: Date.parse("2026-12-04T15:00:00.000Z"),
    },
  );
});

test("Pronoun reminder management uses only a recent reminder reference", () => {
  const now = Date.parse("2026-12-04T12:00:00.000Z");
  assert.deepEqual(
    parseConversationReminderManagement("Décale-le à 16h", now, "Europe/Paris", "A1B2C3"),
    {
      kind: "ready",
      action: "reschedule",
      eventId: "A1B2C3",
      titleTerms: [],
      dueAtMs: Date.parse("2026-12-04T15:00:00.000Z"),
    },
  );
  assert.deepEqual(
    parseConversationReminderManagement("Annule-le", now, "Europe/Paris"),
    { kind: "clarify", action: "cancel", reason: "target", requestText: "Annule-le" },
  );
});

test("Natural reminder rescheduling asks for a time instead of guessing", () => {
  const now = Date.parse("2026-12-04T12:00:00.000Z");
  assert.deepEqual(
    parseConversationReminderManagement("Repousse mon rappel", now, "Europe/Paris"),
    { kind: "clarify", action: "reschedule", reason: "time", requestText: "Repousse mon rappel" },
  );
  const pending = parseConversationReminderManagement("Décale-le", now, "Europe/Paris", "A1B2C3");
  assert.deepEqual(pending, {
    kind: "clarify",
    action: "reschedule",
    reason: "time",
    requestText: "Décale-le",
    eventId: "A1B2C3",
  });
  assert.deepEqual(
    parseConversationReminderManagement("Décale-le à 16h", now, "Europe/Paris", pending.kind === "clarify" ? pending.eventId : undefined),
    {
      kind: "ready",
      action: "reschedule",
      eventId: "A1B2C3",
      titleTerms: [],
      dueAtMs: Date.parse("2026-12-04T15:00:00.000Z"),
    },
  );
});

test("Private reminder cancellation button is tied to the reminder ID", () => {
  const row = buildReminderCancelRow("A1B2C3", "fr").toJSON();
  assert.equal(row.components[0]?.custom_id, "private_agenda_cancel:A1B2C3");
  assert.equal(row.components[0]?.label, "Annuler ce rappel");
});

test("Explicit reminders ask for missing or invalid date and time instead of guessing", () => {
  const now = Date.parse("2026-12-04T12:00:00.000Z");
  assert.deepEqual(
    parseConversationReminder("Rappelle-moi demain d'appeler le dentiste", now, "Europe/Paris", "explicit"),
    { kind: "clarify", reason: "date-time" },
  );
  assert.deepEqual(
    parseConversationReminder(
      "Rappelle-moi demain à 2h30 de faire le trajet",
      Date.parse("2026-03-07T12:00:00.000Z"),
      "America/New_York",
      "explicit",
    ),
    { kind: "clarify", reason: "invalid-time" },
  );
});

test("Only clear, dated commitments create a proactive reminder proposal", () => {
  const now = Date.parse("2026-12-04T12:00:00.000Z");
  assert.deepEqual(
    parseConversationReminder("Je dois appeler le dentiste demain à 15h", now, "Europe/Paris", "suggestion"),
    {
      kind: "ready",
      source: "suggestion",
      dueAtMs: Date.parse("2026-12-05T14:00:00.000Z"),
      title: "appeler le dentiste",
    },
  );
  assert.deepEqual(
    parseConversationReminder("Je dois penser à appeler un jour", now, "Europe/Paris", "suggestion"),
    { kind: "none" },
  );
  assert.deepEqual(
    parseConversationReminder("Je dois appeler le dentiste demain à 15h", now, "Europe/Paris", "explicit"),
    { kind: "none" },
  );
});

test("Natural agenda requests ask before correcting a past year and extract the event title", () => {
  const now = Date.parse("2026-12-04T12:00:00.000Z");
  assert.deepEqual(
    parseConversationAgendaEvent(
      "Met dans mon agenda pour le 12/02/2003 Date avec Yomi en visio pour mon anniversaire",
      now,
      "Europe/Paris",
    ),
    {
      kind: "clarify",
      reason: "past-date",
      title: "Date avec Yomi en visio pour mon anniversaire",
      date: "2003-02-12",
      suggestedDate: "2027-02-12",
    },
  );
});

test("Natural agenda requests parse explicit dates and French clock notation", () => {
  const now = Date.parse("2026-12-04T12:00:00.000Z");
  assert.deepEqual(
    parseConversationAgendaEvent(
      "Mets dans mon agenda le 12/02/2027 à 15h30 Date avec Yomi en visio",
      now,
      "Europe/Paris",
    ),
    {
      kind: "ready",
      dueAtMs: Date.parse("2027-02-12T14:30:00.000Z"),
      title: "Date avec Yomi en visio",
    },
  );
});

test("A saved conversation reminder is private, user-owned and scheduled at the exact instant", async () => {
  const now = Date.parse("2026-12-04T12:00:00.000Z");
  const records = new Map<string, PrivateAgendaData>();
  const dependencies: PrivateAgendaDependencies = {
    load: async (userId) => records.get(userId) ?? null,
    save: async (userId, data) => { records.set(userId, structuredClone(data)); },
    list: async () => [...records.values()],
    suggestedTimezone: async () => "Europe/Paris",
    now: () => now,
    sendReminder: async () => undefined,
  };
  const dueAt = now + 30 * 60_000;
  const result = await createConversationReminder("user-1", dueAt, "Appeler le dentiste", true, dependencies);
  assert.equal(result.ok, true);
  assert.match(result.ok ? result.confirmation : "", /Appeler le dentiste/);
  const events = records.get("user-1")?.events ?? [];
  assert.equal(events.length, 1);
  assert.equal(events[0]?.reminderAt, new Date(dueAt).toISOString());
  assert.equal(events[0]?.startsAt, new Date(dueAt).toISOString());
  assert.equal(events[0]?.reminderLeadMs, 0);
  assert.equal(events[0]?.reminderStatus, "pending");
  const pending = await listPendingConversationReminders("user-1", dependencies);
  assert.equal(pending.timezone, "Europe/Paris");
  assert.deepEqual(pending.events.map(event => event.id), [events[0]?.id]);
  assert.equal(records.has("user-2"), false);
});

test("A conversation agenda event is private and gets the standard ten-minute reminder", async () => {
  const now = Date.parse("2026-12-04T12:00:00.000Z");
  const records = new Map<string, PrivateAgendaData>();
  const dependencies: PrivateAgendaDependencies = {
    load: async (userId) => records.get(userId) ?? null,
    save: async (userId, data) => { records.set(userId, structuredClone(data)); },
    list: async () => [...records.values()],
    suggestedTimezone: async () => "Europe/Paris",
    now: () => now,
    sendReminder: async () => undefined,
  };
  const startsAt = now + 60 * 60_000;
  const result = await createConversationAgendaEvent("user-1", startsAt, "Date avec Yomi", true, dependencies);
  assert.equal(result.ok, true);
  assert.match(result.ok ? result.confirmation : "", /Événement ajouté/);
  const event = records.get("user-1")?.events[0];
  assert.equal(event?.kind, "event");
  assert.equal(event?.startsAt, new Date(startsAt).toISOString());
  assert.equal(event?.reminderAt, new Date(startsAt - 10 * 60_000).toISOString());
  assert.equal(event?.reminderLeadMs, 10 * 60_000);
});
