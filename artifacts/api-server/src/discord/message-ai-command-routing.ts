import type { UserLang } from "./user-lang-store.js";

const MESSAGE_AI_COMMANDS = new Set(["conspiracy", "ai", "gemini", "persona", "ask", "ia"]);

export function isMessageAiCommand(command: string | undefined): boolean {
  return MESSAGE_AI_COMMANDS.has(command ?? "");
}

export function resolvePersonalCommandLanguage(
  personalLanguage: UserLang | undefined,
  fallbackLanguage: UserLang,
): UserLang {
  return personalLanguage ?? fallbackLanguage;
}
