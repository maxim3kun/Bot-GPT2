import type { Message } from "discord.js";
import type { CivicLanguage } from "./civic-data.js";

export function cleanExternalText(value: string, maxLength = 900): string {
  return value.replace(/<@!?\d+>/g, "@user")
    .replace(/@everyone|@here/g, (match) => `@\u200b${match.slice(1)}`)
    .replace(/([\\`*_~|>])/g, "\\$1")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

export function cleanLegalText(value: string, maxLength = 3_800): string {
  return value.replace(/<@!?\d+>/g, "@user")
    .replace(/@everyone|@here/g, (match) => `@\u200b${match.slice(1)}`)
    .replace(/([\\`*_~|>])/g, "\\$1")
    .replace(/[ \t]+\n/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, maxLength);
}

export async function sendTyping(message: Message): Promise<void> {
  const channel = message.channel as typeof message.channel & { sendTyping?: () => Promise<void> };
  await channel.sendTyping?.().catch(() => undefined);
}

export function dateText(date: string, language: CivicLanguage): string {
  const value = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(value.getTime())) return date;
  try {
    return new Intl.DateTimeFormat(language, { timeZone: "UTC", dateStyle: "medium" }).format(value);
  } catch {
    return date;
  }
}

export function retrievedText(timestamp: number, language: CivicLanguage): string {
  const locale = language === "en" ? "en-GB" : language;
  try {
    return new Intl.DateTimeFormat(locale, {
      timeZone: "UTC",
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toISOString();
  }
}

export function sourceFooter(source: string, timestamp: number, language: CivicLanguage): string {
  return `${source} · ${retrievedText(timestamp, language)}`.slice(0, 2_048);
}
