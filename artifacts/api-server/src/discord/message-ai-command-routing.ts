import type { UserLang } from "./user-lang-store.js";

const MESSAGE_AI_COMMANDS = new Set(["conspiracy", "ai", "gemini", "persona", "ask", "ia", "souvenir", "memory"]);

export type GeminiCommandInput =
  | { type: "setting"; value: "on" | "off" | "reset" | "status" }
  | { type: "question"; text: string };

export function parseGeminiCommandInput(args: string[]): GeminiCommandInput {
  const text = args.join(" ").trim();
  const setting = text.toLowerCase();
  if (setting === "on" || setting === "yes") return { type: "setting", value: "on" };
  if (setting === "off" || setting === "no") return { type: "setting", value: "off" };
  if (setting === "reset") return { type: "setting", value: "reset" };
  if (setting === "status" || !setting) return { type: "setting", value: "status" };
  return { type: "question", text };
}

export function isMessageAiCommand(command: string | undefined): boolean {
  return MESSAGE_AI_COMMANDS.has(command ?? "");
}

export function resolvePersonalCommandLanguage(
  personalLanguage: UserLang | undefined,
  fallbackLanguage: UserLang,
): UserLang {
  return personalLanguage ?? fallbackLanguage;
}

export function splitDiscordMessage(text: string, chunkSize = 1_800): string[] {
  const chunks: string[] = [];
  for (let offset = 0; offset < text.length; offset += chunkSize) {
    chunks.push(text.slice(offset, offset + chunkSize));
  }
  return chunks;
}
