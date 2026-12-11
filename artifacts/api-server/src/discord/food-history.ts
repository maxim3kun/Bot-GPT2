import { EmbedBuilder, type Message } from "discord.js";
import { saveFoodHistory, getFoodHistory, isMongoConnected } from "../lib/db.js";
import { foodLanguage, foodText, type FoodLanguage, type OffProduct } from "./food-shared.js";
import { getProductName } from "./food-embed.js";

// ── History helpers ────────────────────────────────────────────────────────────

export function recordToHistory(discordId: string, product: OffProduct, detectedAs: string, language: FoodLanguage): void {
  const name = getProductName(product, language);
  saveFoodHistory(discordId, {
    productName: name,
    brand: product.brands ?? foodText(language, "Unknown brand", "Marque inconnue"),
    nutriscoreGrade: (product.nutriscore_grade ?? "").toLowerCase(),
    code: product.code ?? "",
    detectedAs,
    lookedUpAt: new Date(),
  }).catch(() => null);
}

const NUTRISCORE_BADGE: Record<string, string> = { a: "🟢 A", b: "🟩 B", c: "🟡 C", d: "🟠 D", e: "🔴 E" };

export async function handleFoodHistory(message: Message): Promise<void> {
  const language = foodLanguage(message);
  const text = (en: string, fr: string) => foodText(language, en, fr);
  if (!isMongoConnected()) {
    await message.reply(text("❌ History is unavailable because the database is not connected.", "❌ L’historique est indisponible, car la base de données n’est pas connectée."));
    return;
  }

  const entries = await getFoodHistory(message.author.id);

  if (entries.length === 0) {
    await message.reply(text("📭 No food history yet. Look up a product with `!food <name>` or a photo.", "📭 Aucun historique pour le moment. Recherche un produit avec `!food <nom>` ou une photo."));
    return;
  }

  const lines = [...entries].reverse().map((e, i) => {
    const badge = NUTRISCORE_BADGE[e.nutriscoreGrade] ?? "❓";
    const ts = `<t:${Math.floor(new Date(e.lookedUpAt).getTime() / 1000)}:R>`;
    return `**${i + 1}.** ${badge} **${e.productName}** — *${e.brand}* ${ts}`;
  });

  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle(text("🍽️ Your food history", "🍽️ Ton historique alimentaire"))
    .setDescription(lines.join("\n"))
    .setFooter({ text: text(`Last ${entries.length} products • !food clear to reset`, `${entries.length} derniers produits • !food clear pour effacer`) });

  await message.reply({ embeds: [embed] });
}
