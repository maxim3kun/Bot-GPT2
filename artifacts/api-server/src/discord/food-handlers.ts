import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, type Message } from "discord.js";
import type OpenAI from "openai";
import { logger } from "../lib/logger.js";
import { clearFoodHistory, isMongoConnected } from "../lib/db.js";
import { foodLanguage, foodText, isBarcode } from "./food-shared.js";
import { fetchByBarcode, smartSearch } from "./food-off.js";
import { buildProductEmbed } from "./food-embed.js";
import { detectBarcode, downloadImageBuffer, extractProductQuery, ocrImageBuffer } from "./food-image.js";
import { storePendingVision } from "./food-vision.js";
import { handleFoodHistory, recordToHistory } from "./food-history.js";

// ── Core lookup (shared by both handlers) ─────────────────────────────────────

async function lookupAndReply(
  message: Message,
  query: string,
  showRate: boolean,
  openai: OpenAI | null,
  detectedAs?: string,
): Promise<void> {
  const language = foodLanguage(message);
  const text = (en: string, fr: string) => foodText(language, en, fr);
  const waitMsg = await message.reply(
    showRate
      ? text(`⚖️ Checking **${query}**…`, `⚖️ Recherche de **${query}**…`)
      : text("🔍 Searching Open Food Facts…", "🔍 Recherche sur Open Food Facts…"),
  );

  const product = isBarcode(query)
    ? await fetchByBarcode(query)
    : await smartSearch(query);

  if (!product) {
    await waitMsg.edit(text(`❌ No product found for **${query}**. Try another name or use its barcode.`, `❌ Aucun produit trouvé pour **${query}**. Essaie un autre nom ou son code-barres.`));
    return;
  }

  recordToHistory(message.author.id, product, detectedAs ?? "manual", language);

  const embed = buildProductEmbed(product, showRate, detectedAs, language);
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setLabel(text("🔗 View on Open Food Facts", "🔗 Voir sur Open Food Facts"))
      .setStyle(ButtonStyle.Link)
      .setURL(product.url ?? `https://world.openfoodfacts.org/product/${product.code ?? ""}`),
  );

  await waitMsg.delete().catch(() => null);
  await message.reply({ embeds: [embed], components: [row] });
}

// ── Public handlers ─────────────────────────────────────────────────────────────

export async function handleFood(message: Message, args: string[], openai: OpenAI | null): Promise<void> {
  const language = foodLanguage(message);
  const text = (en: string, fr: string) => foodText(language, en, fr);
  const sub = args[0]?.toLowerCase();

  // !food history
  if (sub === "history") {
    await handleFoodHistory(message);
    return;
  }

  // !food clear
  if (sub === "clear") {
    if (!isMongoConnected()) {
      await message.reply(text("❌ History is unavailable because the database is not connected.", "❌ L’historique est indisponible, car la base de données n’est pas connectée."));
      return;
    }
    await clearFoodHistory(message.author.id);
    await message.reply(text("🗑️ Your food history has been cleared.", "🗑️ Ton historique alimentaire a été effacé."));
    return;
  }

  // !food rate <product> → rate mode
  if (sub === "rate") {
    args.shift();
    await handleFoodRate(message, args, openai);
    return;
  }

  // Photo detection — image attached with no text query
  const attachment = message.attachments.first();
  const query = args.join(" ").trim();

  if (attachment && !query) {
    const isImage = attachment.contentType?.startsWith("image/") ?? false;
    if (!isImage) {
      await message.reply(text("❌ Please attach an image file (JPG, PNG, WEBP…).", "❌ Joins un fichier image (JPG, PNG, WEBP…)."));
      return;
    }

    const waitMsg = await message.reply(text("📸 Scanning photo…", "📸 Analyse de la photo…"));

    const buffer = await downloadImageBuffer(attachment.url, 2000);
    if (!buffer) {
      await waitMsg.edit(text("❌ Couldn't download the image. Try again.", "❌ Impossible de télécharger l’image. Réessaie."));
      return;
    }

    // ── Step 1: Barcode (most reliable — EAN/UPC on every food product) ────────
    const barcode = await detectBarcode(buffer);
    logger.info({ barcode }, "Barcode detection result");

    if (barcode) {
      await waitMsg.edit(text(`🔢 Barcode detected: **${barcode}** — searching Open Food Facts…`, `🔢 Code-barres détecté : **${barcode}** — recherche sur Open Food Facts…`));
      const product = await fetchByBarcode(barcode);
      if (product) {
        recordToHistory(message.author.id, product, `barcode: ${barcode}`, language);
        const embed = buildProductEmbed(product, false, `${language === "fr" ? "🔢 Code-barres" : "🔢 Barcode"} : ${barcode}`, language);
        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setLabel(text("🔗 View on Open Food Facts", "🔗 Voir sur Open Food Facts"))
            .setStyle(ButtonStyle.Link)
            .setURL(product.url ?? `https://world.openfoodfacts.org/product/${barcode}`),
        );
        await waitMsg.delete().catch(() => null);
        await message.reply({ embeds: [embed], components: [row] });
        return;
      }
      await waitMsg.edit(text(`🔢 Barcode **${barcode}** not found on Open Food Facts. Trying text recognition…`, `🔢 Code-barres **${barcode}** introuvable sur Open Food Facts. Essai de reconnaissance du texte…`));
    }

    // ── Step 2: OCR text recognition ──────────────────────────────────────────
    await waitMsg.edit(text("🔍 Trying text recognition (OCR)…", "🔍 Reconnaissance du texte (OCR)…"));
    const ocrText = await ocrImageBuffer(buffer);
    const ocrQuery = extractProductQuery(ocrText);
    logger.info({ ocrQuery, ocrLines: ocrText.split("\n").length }, "OCR result");

    if (ocrQuery) {
      await waitMsg.edit(text(`🔍 Read: **${ocrQuery}** — searching Open Food Facts…`, `🔍 Texte détecté : **${ocrQuery}** — recherche sur Open Food Facts…`));

      const product = isBarcode(ocrQuery)
        ? await fetchByBarcode(ocrQuery)
        : await smartSearch(ocrQuery);

      if (product) {
        recordToHistory(message.author.id, product, `OCR: "${ocrQuery}"`, language);
        const embed = buildProductEmbed(product, false, `📷 OCR : "${ocrQuery}"`, language);
        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setLabel(text("🔗 View on Open Food Facts", "🔗 Voir sur Open Food Facts"))
            .setStyle(ButtonStyle.Link)
            .setURL(product.url ?? `https://world.openfoodfacts.org/product/${product.code ?? ""}`),
        );
        await waitMsg.delete().catch(() => null);
        await message.reply({ embeds: [embed], components: [row] });
        return;
      }

      // OCR found text but no product match — offer AI or manual search
      const noMatchMsg = text(
        `🔍 OCR read "**${ocrQuery}**" but found no match on Open Food Facts.\n• Search manually: \`!food ${ocrQuery}\``,
        `🔍 Aucun résultat Open Food Facts pour "**${ocrQuery}**".\n• Recherche manuelle : \`!food ${ocrQuery}\``,
      );

      if (openai) {
        storePendingVision(message.author.id, attachment.url);
        const aiRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(`food_vision_${message.author.id}`)
            .setLabel(text("🤖 Try with AI", "🤖 Essayer avec l’IA"))
            .setStyle(ButtonStyle.Primary),
        );
        await waitMsg.edit({ content: noMatchMsg, components: [aiRow] });
      } else {
        await waitMsg.edit(noMatchMsg);
      }
      return;
    }

    // ── Step 2: OCR found nothing — offer AI button or manual search ───────────
    const noOcrMsg = text(
      "📷 OCR couldn't read any text from this photo.\n• Type the product name: `!food <name>`",
      "📷 Aucun texte détecté sur la photo.\n• Saisis le nom du produit : `!food <nom>`",
    );

    if (openai) {
      storePendingVision(message.author.id, attachment.url);
      const aiRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`food_vision_${message.author.id}`)
          .setLabel(text("🤖 Try with AI", "🤖 Essayer avec l’IA"))
          .setStyle(ButtonStyle.Primary),
      );
      await waitMsg.edit({ content: noOcrMsg, components: [aiRow] });
    } else {
      await waitMsg.edit(noOcrMsg);
    }
    return;
  }

  // No query and no image → show help
  if (!query && !attachment) {
    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle(text("🍽️ Food", "🍽️ Alimentation"))
      .setDescription(text(
        "Look up a product on Open Food Facts:\n`!food <name or barcode>` · `!food rate <name>`\n`!food` + 📎 photo · `!food history` · `!food clear`\n\nExamples: `!food nutella` · `!food 3017620422003`",
        "Recherche un produit sur Open Food Facts :\n`!food <nom ou code-barres>` · `!food rate <nom>`\n`!food` + 📎 photo · `!food history` · `!food clear`\n\nExemples : `!food nutella` · `!food 3017620422003`",
      ))
      .setFooter({ text: text("Data: Open Food Facts • openfoodfacts.org", "Données : Open Food Facts • openfoodfacts.org") });
    await message.reply({ embeds: [embed] });
    return;
  }

  await lookupAndReply(message, query, false, openai);
}

export async function handleFoodRate(message: Message, args: string[], openai: OpenAI | null): Promise<void> {
  const query = args.join(" ").trim();
  if (!query) {
    await message.reply(foodText(foodLanguage(message), "❓ Enter a product name to check. Example: `!food rate nutella`", "❓ Indique le nom d’un produit. Exemple : `!food rate nutella`"));
    return;
  }
  await lookupAndReply(message, query, true, openai);
}
