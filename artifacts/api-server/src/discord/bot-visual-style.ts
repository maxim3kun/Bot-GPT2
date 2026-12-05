import { EmbedBuilder } from "discord.js";

export const BOT_EMBED_COLORS = {
  brand: 0x5865f2,
  profile: 0x8b5cf6,
  quests: 0x3b82f6,
  shop: 0x14b8a6,
  reward: 0x10b981,
  warning: 0xf59e0b,
  neutral: 0x64748b,
} as const;

export function addBotSectionBrand(
  embed: EmbedBuilder,
  section: string,
  french: boolean,
): EmbedBuilder {
  return embed.setAuthor({
    name: french ? `MAXIMEGPT  ·  ${section.toLocaleUpperCase("fr-FR")}` : `MAXIMEGPT  ·  ${section.toLocaleUpperCase("en")}`,
  });
}

export function safeEmbedName(value: string, maxLength = 80): string {
  return value
    .replace(/@/g, "@\u200b")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

export function limitEmbedText(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}
