import type { Collection, Document } from "mongodb";
import { decrypt, encrypt, getCustomBotCommandsCollection, hashUserId } from "../lib/db.js";
import {
  CUSTOM_COMMAND_MAX_COUNT,
  type BotCustomCommand,
  normalizeCustomCommandName,
  normalizeCustomCommandResponse,
} from "./custom-command-policy.js";

interface CustomCommandDocument extends Document {
  _id: string;
  botKey: string;
  commandKey: string;
  encryptedData: string;
  updatedAt: Date;
}

interface StoreDependencies {
  collection: () => Collection<CustomCommandDocument> | null;
  hash: (value: string) => string;
  encrypt: (value: string) => string;
  decrypt: (value: string) => string;
}

export type CustomCommandSaveResult = "saved" | "limit" | "unavailable";

export function createCustomCommandStore(dependencies: StoreDependencies) {
  function keys(botId: string, name: string) {
    const botKey = dependencies.hash(`custom-command-bot:${botId}`);
    const commandKey = dependencies.hash(name);
    return { botKey, commandKey, id: `${botKey}:${commandKey}` };
  }

  function parseDocument(document: CustomCommandDocument): BotCustomCommand {
    const value: unknown = JSON.parse(dependencies.decrypt(document.encryptedData));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid custom command data");
    const candidate = value as Record<string, unknown>;
    const name = normalizeCustomCommandName(String(candidate["name"] ?? ""));
    const response = normalizeCustomCommandResponse(String(candidate["response"] ?? ""));
    if (!name || !response) throw new Error("Invalid custom command data");
    return { name, response };
  }

  return {
    async list(botId: string): Promise<BotCustomCommand[]> {
      const collection = dependencies.collection();
      if (!collection) throw new Error("Custom command storage is unavailable");
      const docs = await collection.find({ botKey: dependencies.hash(`custom-command-bot:${botId}`) }).toArray();
      return docs.map(parseDocument).sort((a, b) => a.name.localeCompare(b.name));
    },

    async get(botId: string, name: string): Promise<BotCustomCommand | null> {
      const collection = dependencies.collection();
      if (!collection) throw new Error("Custom command storage is unavailable");
      const normalizedName = normalizeCustomCommandName(name);
      if (!normalizedName) return null;
      const document = await collection.findOne({ _id: keys(botId, normalizedName).id });
      return document ? parseDocument(document) : null;
    },

    async save(botId: string, command: BotCustomCommand): Promise<CustomCommandSaveResult> {
      const collection = dependencies.collection();
      if (!collection) return "unavailable";
      const name = normalizeCustomCommandName(command.name);
      const response = normalizeCustomCommandResponse(command.response);
      if (!name || !response) return "unavailable";
      const commandKey = keys(botId, name);
      const existing = await collection.findOne({ _id: commandKey.id });
      if (!existing && await collection.countDocuments({ botKey: commandKey.botKey }) >= CUSTOM_COMMAND_MAX_COUNT) {
        return "limit";
      }
      await collection.updateOne(
        { _id: commandKey.id },
        {
          $set: {
            botKey: commandKey.botKey,
            commandKey: commandKey.commandKey,
            encryptedData: dependencies.encrypt(JSON.stringify({ name, response })),
            updatedAt: new Date(),
          },
        },
        { upsert: true },
      );
      return "saved";
    },

    async remove(botId: string, name: string): Promise<boolean> {
      const collection = dependencies.collection();
      if (!collection) throw new Error("Custom command storage is unavailable");
      const normalizedName = normalizeCustomCommandName(name);
      if (!normalizedName) return false;
      const result = await collection.deleteOne({ _id: keys(botId, normalizedName).id });
      return result.deletedCount > 0;
    },
  };
}

export const customCommandStore = createCustomCommandStore({
  collection: () => getCustomBotCommandsCollection<CustomCommandDocument>(),
  hash: hashUserId,
  encrypt,
  decrypt,
});
