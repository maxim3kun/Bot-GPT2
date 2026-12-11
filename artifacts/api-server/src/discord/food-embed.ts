import { EmbedBuilder } from "discord.js";
import { foodText, type FoodLanguage, type OffProduct } from "./food-shared.js";

const NUTRISCORE_COLORS: Record<string, number> = {
  a: 0x1e8f4e,
  b: 0x76c442,
  c: 0xffc107,
  d: 0xff9800,
  e: 0xd32f2f,
};

const NUTRISCORE_EMOJIS: Record<string, string> = {
  a: "🟢",
  b: "🟩",
  c: "🟡",
  d: "🟠",
  e: "🔴",
};

const ECOSCORE_EMOJIS: Record<string, string> = {
  a: "🌿",
  b: "🌱",
  c: "🍃",
  d: "🍂",
  e: "🍁",
};

function fmt(val: number | undefined, unit: string, language: FoodLanguage, decimals = 1): string {
  if (val === undefined || val === null) return "—";
  const formatted = val.toLocaleString(language === "fr" ? "fr-FR" : "en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return `${formatted} ${unit}`;
}

// ── Embed builder ─────────────────────────────────────────────────────────────

export function getProductName(product: OffProduct, language: FoodLanguage = "en"): string {
  return language === "fr"
    ? product.product_name_fr || product.product_name || product.product_name_en || "Produit inconnu"
    : product.product_name_en || product.product_name || product.product_name_fr || "Unknown product";
}

function getIngredients(product: OffProduct, language: FoodLanguage): string | undefined {
  return language === "fr"
    ? product.ingredients_text_fr || product.ingredients_text || product.ingredients_text_en
    : product.ingredients_text_en || product.ingredients_text || product.ingredients_text_fr;
}

function nutriscoreLabel(grade: string, language: FoodLanguage): string {
  const labels: Record<string, { en: string; fr: string }> = {
    a: { en: "Excellent nutritional quality", fr: "Qualité nutritionnelle excellente" },
    b: { en: "Good nutritional quality", fr: "Bonne qualité nutritionnelle" },
    c: { en: "Average nutritional quality", fr: "Qualité nutritionnelle moyenne" },
    d: { en: "Lower nutritional quality", fr: "Qualité nutritionnelle moins favorable" },
    e: { en: "Lowest nutritional quality", fr: "Qualité nutritionnelle peu favorable" },
  };
  const label = labels[grade];
  return label ? foodText(language, label.en, label.fr) : foodText(language, "Not available", "Non disponible");
}

function novaLabel(group: number, language: FoodLanguage): string {
  const labels: Record<number, { en: string; fr: string }> = {
    1: { en: "🥦 NOVA 1 — Unprocessed or minimally processed", fr: "🥦 NOVA 1 — Non transformé ou peu transformé" },
    2: { en: "🧂 NOVA 2 — Processed culinary ingredient", fr: "🧂 NOVA 2 — Ingrédient culinaire transformé" },
    3: { en: "🥫 NOVA 3 — Processed food", fr: "🥫 NOVA 3 — Aliment transformé" },
    4: { en: "🏭 NOVA 4 — Ultra-processed food", fr: "🏭 NOVA 4 — Aliment ultra-transformé" },
  };
  const label = labels[group];
  return label ? foodText(language, label.en, label.fr) : foodText(language, "Not available", "Non disponible");
}

export function buildProductEmbed(
  product: OffProduct,
  showRate = false,
  detectedAs?: string,
  language: FoodLanguage = "en",
): EmbedBuilder {
  const text = (en: string, fr: string) => foodText(language, en, fr);
  const name = getProductName(product, language);
  const brand = product.brands || text("Unknown brand", "Marque inconnue");
  const quantity = product.quantity ? ` — ${product.quantity}` : "";
  const nutrigrade = (product.nutriscore_grade ?? "").toLowerCase();
  const nova = product.nova_group;
  const ecoscore = (product.ecoscore_grade ?? "").toLowerCase();
  const nutriments = product.nutriments ?? {};

  const color = NUTRISCORE_COLORS[nutrigrade] ?? 0x5865f2;

  const description = detectedAs
    ? `**${brand}**${quantity}\n*📸 ${text(`Identified from photo as: "${detectedAs}"`, `Identifié sur la photo : "${detectedAs}"`)}*`
    : `**${brand}**${quantity}`;

  const embed = new EmbedBuilder()
    .setColor(color)
    .setTitle(`🍽️ ${name}`)
    .setURL(product.url ?? `https://world.openfoodfacts.org/product/${product.code ?? ""}`)
    .setDescription(description)
    .setFooter({ text: text("Data: Open Food Facts • openfoodfacts.org", "Données : Open Food Facts • openfoodfacts.org") });

  const image = product.image_front_url || product.image_url;
  if (image) embed.setThumbnail(image);

  // Nutri-Score
  if (nutrigrade && NUTRISCORE_EMOJIS[nutrigrade]) {
    embed.addFields({
      name: "Nutri-Score",
      value: `${NUTRISCORE_EMOJIS[nutrigrade]} **${nutrigrade.toUpperCase()}** — ${nutriscoreLabel(nutrigrade, language)}`,
      inline: true,
    });
  } else {
    embed.addFields({ name: "Nutri-Score", value: text("❓ Not available", "❓ Non disponible"), inline: true });
  }

  // NOVA group
  if (nova && nova >= 1 && nova <= 4) {
    embed.addFields({ name: text("Processing level", "Niveau de transformation"), value: novaLabel(nova, language), inline: true });
  } else {
    embed.addFields({ name: text("Processing level", "Niveau de transformation"), value: text("❓ Not available", "❓ Non disponible"), inline: true });
  }

  // Eco-Score
  if (ecoscore && ECOSCORE_EMOJIS[ecoscore]) {
    embed.addFields({
      name: "Eco-Score",
      value: `${ECOSCORE_EMOJIS[ecoscore]} **${ecoscore.toUpperCase()}** · ${text("environmental indicator", "indicateur environnemental")}`,
      inline: true,
    });
  }

  // Nutritional values per 100g
  const energy = nutriments["energy-kcal_100g"];
  const proteins = nutriments.proteins_100g;
  const fat = nutriments.fat_100g;
  const saturatedFat = nutriments.saturated_fat_100g;
  const sugars = nutriments.sugars_100g;
  const fiber = nutriments.fiber_100g;
  const salt = nutriments.salt_100g;

  const hasNutrients = [energy, proteins, fat, sugars, salt].some((v) => v !== undefined);

  if (hasNutrients) {
    const colon = language === "fr" ? " : " : ": ";
    const lines = [
      `🔥 ${text("Energy", "Énergie")}${colon}**${fmt(energy, "kcal", language)}**`,
      `💪 ${text("Protein", "Protéines")}${colon}**${fmt(proteins, "g", language)}**`,
      `🧈 ${text("Fat", "Matières grasses")}${colon}**${fmt(fat, "g", language)}** (${text("saturated", "dont saturées")}${colon}${fmt(saturatedFat, "g", language)})`,
      `🍬 ${text("Sugar", "Sucres")}${colon}**${fmt(sugars, "g", language)}**`,
      fiber !== undefined ? `🌾 ${text("Fiber", "Fibres")}${colon}**${fmt(fiber, "g", language)}**` : null,
      `🧂 ${text("Salt", "Sel")}${colon}**${fmt(salt, "g", language)}**`,
    ].filter(Boolean).join("\n");

    embed.addFields({ name: text("📊 Nutritional values (per 100 g)", "📊 Valeurs nutritionnelles (pour 100 g)"), value: lines, inline: false });
  }

  // Rate verdict
  if (showRate) {
    embed.addFields({ name: text("⚖️ Summary", "⚖️ Résumé"), value: buildVerdict(nutrigrade, language), inline: false });
  }

  // Ingredients (truncated)
  const ingredients = getIngredients(product, language);
  if (ingredients) {
    const truncated = ingredients.length > 300 ? ingredients.slice(0, 300) + "…" : ingredients;
    embed.addFields({ name: text("🧪 Ingredients", "🧪 Ingrédients"), value: truncated, inline: false });
  }

  return embed;
}

function buildVerdict(nutrigrade: string, language: FoodLanguage): string {
  const labels: Record<string, { en: string; fr: string }> = {
    a: { en: "the most favorable grade in this indicator", fr: "la classe la plus favorable de cet indicateur" },
    b: { en: "a favorable grade in this indicator", fr: "une classe favorable de cet indicateur" },
    c: { en: "the middle grade in this indicator", fr: "la classe intermédiaire de cet indicateur" },
    d: { en: "a less favorable grade in this indicator", fr: "une classe moins favorable de cet indicateur" },
    e: { en: "the least favorable grade in this indicator", fr: "la classe la moins favorable de cet indicateur" },
  };
  const grade = labels[nutrigrade];
  if (!grade) {
    return foodText(
      language,
      "Nutri-Score is unavailable. The listed nutrition data may still help; product information can be incomplete.",
      "Nutri-Score indisponible. Les valeurs nutritionnelles restent consultables, mais les données du produit peuvent être incomplètes.",
    );
  }
  return foodText(
    language,
    `Nutri-Score ${nutrigrade.toUpperCase()}: ${grade.en}. This indicator alone does not assess the whole product.`,
    `Nutri-Score ${nutrigrade.toUpperCase()} : ${grade.fr}. Cet indicateur ne résume pas à lui seul l’ensemble du produit.`,
  );
}
