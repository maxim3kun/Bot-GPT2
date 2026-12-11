import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type ButtonInteraction } from "discord.js";
import type OpenAI from "openai";
import { logger } from "../lib/logger.js";
import { incrementGroqCalls } from "../lib/bot-stats.js";
import { getEffectiveLanguage } from "./effective-language.js";
import { foodText, isBarcode } from "./food-shared.js";
import { fetchByBarcode, smartSearch } from "./food-off.js";
import { buildProductEmbed } from "./food-embed.js";
import { downloadImageBuffer } from "./food-image.js";
import { recordToHistory } from "./food-history.js";

// ── Pending vision requests (RAM only, TTL 10 min) ────────────────────────────

interface PendingVision {
  cdnUrl: string;
  ts: number;
}

const pendingVisionMap = new Map<string, PendingVision>();

// Periodic cleanup of expired entries
setInterval(() => {
  const now = Date.now();
  for (const [key, val] of pendingVisionMap) {
    if (now - val.ts > 10 * 60 * 1000) pendingVisionMap.delete(key);
  }
}, 5 * 60 * 1000).unref();

export function storePendingVision(userId: string, cdnUrl: string): void {
  pendingVisionMap.set(userId, { cdnUrl, ts: Date.now() });
}

function popPendingVision(userId: string): string | null {
  const v = pendingVisionMap.get(userId);
  pendingVisionMap.delete(userId);
  if (!v || Date.now() - v.ts > 10 * 60 * 1000) return null;
  return v.cdnUrl;
}

// ── AI Vision fallback (Groq, base64 only — external URLs always return 403) ──

const VISION_MODEL = "meta-llama/llama-4-scout-17b-16e-instruct";

const VISION_PROMPT =
  "This is a food product photo. Identify the product and reply with ONLY the brand + product name " +
  "(examples: 'Haribo Goldbears', 'Nutella hazelnut spread', 'Coca-Cola Zero'). " +
  "If you clearly see a barcode number, reply with ONLY those digits. " +
  "No explanation. If you truly cannot identify any food product, reply exactly: UNKNOWN";

async function identifyWithAI(cdnUrl: string, openai: OpenAI): Promise<string | null> {
  const buffer = await downloadImageBuffer(cdnUrl, 400);
  if (!buffer) { logger.warn("AI vision: image download failed"); return null; }

  const mimeType = "image/jpeg";
  const dataUrl = `data:${mimeType};base64,${buffer.toString("base64")}`;
  logger.info({ sizeKb: Math.round(buffer.length / 1024) }, "Sending base64 to Groq Vision");

  try {
    const response = await openai.chat.completions.create({
      model: VISION_MODEL,
      max_completion_tokens: 80,
      messages: [{
        role: "user",
        content: [
          { type: "image_url", image_url: { url: dataUrl } },
          { type: "text", text: VISION_PROMPT },
        ],
      }],
    });
    incrementGroqCalls();
    const content = response.choices[0]?.message?.content?.trim() ?? "";
    logger.info({ content }, "Groq Vision result");
    if (content && content.toUpperCase() !== "UNKNOWN") return content;
  } catch (err) {
    logger.warn({ err }, "Groq Vision error");
  }
  return null;
}

// ── Button handler — called from bot.ts when user clicks "Try with AI" ────────

export async function handleFoodVisionButton(
  interaction: ButtonInteraction,
  openai: OpenAI | null,
): Promise<void> {
  const language = getEffectiveLanguage(interaction.guildId, interaction.user.id) === "fr" ? "fr" : "en";
  const text = (en: string, fr: string) => foodText(language, en, fr);
  const cdnUrl = popPendingVision(interaction.user.id);

  if (!cdnUrl) {
    await interaction.reply({ content: text("❌ This request has expired. Send the photo again with `!food`.", "❌ Cette demande a expiré. Renvoie la photo avec `!food`."), ephemeral: true });
    return;
  }
  if (!openai) {
    await interaction.reply({ content: text("❌ AI is unavailable right now.", "❌ L’IA est indisponible pour le moment."), ephemeral: true });
    return;
  }

  await interaction.deferReply();

  const identified = await identifyWithAI(cdnUrl, openai);
  if (!identified) {
    await interaction.editReply(text("❌ AI couldn't identify a food product. Try a clearer photo or type its name: `!food <name>`", "❌ L’IA n’a pas identifié de produit alimentaire. Essaie une photo plus nette ou saisis son nom : `!food <nom>`"));
    return;
  }

  await interaction.editReply(text(`🤖 AI detected: **${identified}** — searching Open Food Facts…`, `🤖 Produit identifié : **${identified}** — recherche sur Open Food Facts…`));

  const product = isBarcode(identified)
    ? await fetchByBarcode(identified)
    : await smartSearch(identified);

  if (!product) {
    await interaction.editReply(text(`❌ AI detected "**${identified}**" but no match was found. Try: \`!food ${identified}\``, `❌ Aucun résultat pour "**${identified}**". Essaie : \`!food ${identified}\``));
    return;
  }

  recordToHistory(interaction.user.id, product, `AI: "${identified}"`, language);
  const embed = buildProductEmbed(
    product,
    false,
    `${language === "fr" ? "🤖 IA" : "🤖 AI"} : "${identified}"`,
    language,
  );
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setLabel(text("🔗 View on Open Food Facts", "🔗 Voir sur Open Food Facts"))
      .setStyle(ButtonStyle.Link)
      .setURL(product.url ?? `https://world.openfoodfacts.org/product/${product.code ?? ""}`),
  );
  await interaction.editReply({ content: "", embeds: [embed], components: [row] });
}
