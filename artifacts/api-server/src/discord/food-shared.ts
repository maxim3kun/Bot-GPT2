import type { Message } from "discord.js";
import { getEffectiveLanguage } from "./effective-language.js";

export interface OffProduct {
  product_name?: string;
  product_name_en?: string;
  product_name_fr?: string;
  brands?: string;
  quantity?: string;
  nutriscore_grade?: string;
  nova_group?: number;
  ecoscore_grade?: string;
  image_front_url?: string;
  image_url?: string;
  url?: string;
  ingredients_text_en?: string;
  ingredients_text_fr?: string;
  ingredients_text?: string;
  nutriments?: {
    "energy-kcal_100g"?: number;
    proteins_100g?: number;
    fat_100g?: number;
    saturated_fat_100g?: number;
    sugars_100g?: number;
    fiber_100g?: number;
    salt_100g?: number;
  };
  code?: string;
}

// ── Helpers ────────────────────────────────────────────────────────────────────

export type FoodLanguage = "en" | "fr";

export function foodText(language: FoodLanguage, english: string, french: string): string {
  return language === "fr" ? french : english;
}

export function foodLanguage(message: Pick<Message, "guildId" | "author">): FoodLanguage {
  return getEffectiveLanguage(message.guildId, message.author.id) === "fr" ? "fr" : "en";
}

export function isBarcode(query: string): boolean {
  return /^\d{8,14}$/.test(query.trim());
}
