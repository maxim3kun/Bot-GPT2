import { Message } from "discord.js";

// ─────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────

export function normalize(str: string): string {
  return str
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[''`]/g, "")
    .trim();
}

export type DiscordChannel = {
  id: string;
  send: (content: unknown) => Promise<Message>;
  sendTyping: () => Promise<void>;
  awaitMessages: (opts: {
    filter: (m: Message) => boolean;
    max: number;
    time: number;
    errors: string[];
  }) => Promise<Map<string, Message>>;
};

export function toSendable(ch: Message["channel"]): DiscordChannel | null {
  if ("send" in ch && "awaitMessages" in ch) return ch as unknown as DiscordChannel;
  return null;
}
