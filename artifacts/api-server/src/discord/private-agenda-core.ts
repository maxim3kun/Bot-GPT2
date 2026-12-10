import { randomBytes } from "node:crypto";
import type { Client, Message } from "discord.js";
import {
  getAiTimezone,
  getAllPrivateAgendas,
  getPrivateAgenda,
  savePrivateAgenda,
  type PrivateAgendaData,
  type PrivateAgendaEvent,
} from "../lib/db.js";
import { getEffectiveLanguage } from "./effective-language.js";
import { isValidTimeZone } from "./private-agenda-time.js";
import { buildReminderSnoozeRow } from "./private-agenda-ui.js";

export const DEFAULT_TIMEZONE = "Europe/Paris";

export const DEFAULT_REMINDER_LEAD_MS = 10 * 60_000;

export interface PrivateAgendaDependencies {
  load: (userId: string) => Promise<PrivateAgendaData | null>;
  save: (userId: string, data: PrivateAgendaData) => Promise<void>;
  list: () => Promise<PrivateAgendaData[]>;
  suggestedTimezone: (userId: string) => Promise<string | null>;
  now: () => number;
  sendReminder: (client: Client, userId: string, content: string, buttonEventId?: string, french?: boolean) => Promise<void>;
}

export const defaultDependencies: PrivateAgendaDependencies = {
  load: getPrivateAgenda,
  save: savePrivateAgenda,
  list: getAllPrivateAgendas,
  suggestedTimezone: async userId => (await getAiTimezone(userId))?.timezone ?? null,
  now: () => Date.now(),
  sendReminder: async (client, userId, content, buttonEventId, french = false) => {
    const user = await client.users.fetch(userId);
    if (user.id !== userId) throw new Error("Recipient identity did not match");
    const components = buttonEventId ? [buildReminderSnoozeRow(buttonEventId, french)] : [];
    await user.send({ content, components, allowedMentions: { parse: [] } });
  },
};

const userLocks = new Map<string, Promise<void>>();

export function language(message: Message): "fr" | "en" {
  return getEffectiveLanguage(message.guildId, message.author.id) === "fr" ? "fr" : "en";
}

export function freshId(events: PrivateAgendaEvent[], reservedIds: string[] = []): string {
  let id = "";
  do {
    id = randomBytes(4).toString("hex").slice(0, 6).toUpperCase();
  } while (reservedIds.includes(id) || events.some(event => event.id === id || event.currentOccurrenceId === id));
  return id;
}

async function createAgenda(userId: string, dependencies: PrivateAgendaDependencies): Promise<PrivateAgendaData> {
  const suggested = await dependencies.suggestedTimezone(userId).catch(() => null);
  return {
    userId,
    timezone: suggested && isValidTimeZone(suggested) ? suggested : DEFAULT_TIMEZONE,
    events: [],
    updatedAt: new Date(dependencies.now()).toISOString(),
  };
}

export async function withAgendaLock<T>(
  userId: string,
  dependencies: PrivateAgendaDependencies,
  operation: (agenda: PrivateAgendaData) => Promise<{ changed: boolean; value: T }> | { changed: boolean; value: T },
): Promise<T> {
  const previous = userLocks.get(userId) ?? Promise.resolve();
  let value!: T;
  const run = previous.catch(() => undefined).then(async () => {
    const agenda = await dependencies.load(userId) ?? await createAgenda(userId, dependencies);
    const result = await operation(agenda);
    value = result.value;
    if (result.changed) {
      agenda.updatedAt = new Date(dependencies.now()).toISOString();
      await dependencies.save(userId, agenda);
    }
  });
  const tail = run.then(() => undefined, () => undefined);
  userLocks.set(userId, tail);
  try {
    await run;
    return value;
  } finally {
    if (userLocks.get(userId) === tail) userLocks.delete(userId);
  }
}

export async function readAgenda(userId: string, dependencies: PrivateAgendaDependencies): Promise<PrivateAgendaData> {
  return await dependencies.load(userId) ?? createAgenda(userId, dependencies);
}
