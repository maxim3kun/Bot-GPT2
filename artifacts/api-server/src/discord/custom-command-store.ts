import type { Collection, Document } from "mongodb";
import { decrypt, encrypt, getCustomBotCommandsCollection, hashUserId } from "../lib/db.js";
import {
  CUSTOM_COMMAND_MAX_COUNT,
  type BotCustomCommand,
  type BotCustomCommandInput,
  parseCustomCommandAction,
  normalizeCustomCommandName,
  normalizeCustomCommandResponse,
} from "./custom-command-policy.js";

interface CustomCommandDocument extends Document {
  _id: string;
  botKey: string;
  commandKey: string;
  encryptedData: string;
  enabled?: boolean;
  updatedAt: Date;
}

interface StoreDependencies {
  collection: () => Collection<CustomCommandDocument> | null;
  hash: (value: string) => string;
  encrypt: (value: string) => string;
  decrypt: (value: string) => string;
}

export type CustomCommandSaveResult = "saved" | "limit" | "unavailable";
export type CustomCommandEnableResult = "updated" | "missing" | "unavailable";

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
    const enabledValue = document.enabled ?? candidate["enabled"];
    if (!name || enabledValue !== undefined && typeof enabledValue !== "boolean") throw new Error("Invalid custom command data");
    const enabled = enabledValue === undefined ? true : enabledValue;
    if (candidate["type"] === "action") {
      const action = parseCustomCommandAction(candidate["action"]);
      if (!action) throw new Error("Invalid custom command action");
      return { name, type: "action", action, enabled };
    }
    if (candidate["type"] !== undefined && candidate["type"] !== "text") throw new Error("Invalid custom command type");
    const response = normalizeCustomCommandResponse(String(candidate["response"] ?? ""));
    if (!response) throw new Error("Invalid custom command response");
    return { name, type: "text", response, enabled };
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

    async save(botId: string, command: BotCustomCommandInput): Promise<CustomCommandSaveResult> {
      const collection = dependencies.collection();
      if (!collection) return "unavailable";
      const name = normalizeCustomCommandName(command.name);
      if (!name) return "unavailable";
      const enabled = command.enabled ?? true;
      if (typeof enabled !== "boolean") return "unavailable";
      let serialized: BotCustomCommand;
      if (command.type === "action") {
        const action = parseCustomCommandAction(command.action);
        if (!action) return "unavailable";
        serialized = { name, type: "action", action, enabled };
      } else {
        const response = normalizeCustomCommandResponse(command.response);
        if (!response) return "unavailable";
        serialized = { name, type: "text", response, enabled };
      }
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
            encryptedData: dependencies.encrypt(JSON.stringify(serialized)),
            enabled,
            updatedAt: new Date(),
          },
        },
        { upsert: true },
      );
      return "saved";
    },

    async setEnabled(botId: string, name: string, enabled: boolean): Promise<CustomCommandEnableResult> {
      const collection = dependencies.collection();
      if (!collection) return "unavailable";
      const normalizedName = normalizeCustomCommandName(name);
      if (!normalizedName) return "missing";
      const result = await collection.updateOne(
        { _id: keys(botId, normalizedName).id },
        { $set: { enabled, updatedAt: new Date() } },
      );
      return result.matchedCount > 0 ? "updated" : "missing";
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
