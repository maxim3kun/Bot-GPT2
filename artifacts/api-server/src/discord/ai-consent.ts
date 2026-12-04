import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, type Message, type ButtonInteraction } from "discord.js";
import { logger } from "../lib/logger.js";
import type { UserLang } from "./user-lang-store.js";

let _col: { findOne: Function; updateOne: Function } | null = null;
async function getCol() {
  if (_col) return _col;
  try {
    const { aiConsentCol } = await import("../lib/db.js");
    _col = aiConsentCol as typeof _col;
  } catch { _col = null; }
  return _col;
}

type ConsentStatus = "accepted" | "declined" | "unknown";
const AI_CONSENT_VERSION = 6;
type ConsentDoc = {
  userId: string;
  status: ConsentStatus;
  consentVersion?: number;
  memoryStatus?: ConsentStatus;
  geminiRoutingStatus?: ConsentStatus;
  geminiRoutingPromptedAt?: number;
  geminiDirectStatus?: ConsentStatus;
};
const cache = new Map<string, ConsentStatus>();
const geminiRoutingCache = new Map<string, ConsentStatus>();
const geminiDirectCache = new Map<string, ConsentStatus>();
const geminiRoutingPromptedCache = new Set<string>();

export function geminiRoutingDecision(status: ConsentStatus): "ask" | "gemini" | "groq" {
  if (status === "accepted") return "gemini";
  return status === "unknown" ? "ask" : "groq";
}

export function geminiDirectDecision(status: ConsentStatus): "ask" | "gemini" | "blocked" {
  if (status === "accepted") return "gemini";
  return status === "unknown" ? "ask" : "blocked";
}

export async function getConsent(userId: string): Promise<ConsentStatus> {
  const cached = cache.get(userId);
  if (cached) return cached;
  const col = await getCol();
  if (col) {
    try {
      const doc = await col.findOne({ userId }) as ConsentDoc | null;
      if (doc) {
        if (doc.status === "accepted" && doc.consentVersion !== AI_CONSENT_VERSION) {
          return "unknown";
        }
        cache.set(userId, doc.status);
        return doc.status;
      }
    } catch (e) { logger.warn({ e }, "ai-consent: DB read failed"); }
  }
  return "unknown";
}

export async function setConsent(userId: string, status: "accepted" | "declined"): Promise<void> {
  cache.set(userId, status);
  const col = await getCol();
  if (col) {
    try {
      await col.updateOne(
        { userId },
        { $set: { userId, status, consentVersion: AI_CONSENT_VERSION } },
        { upsert: true },
      );
    } catch (e) { logger.warn({ e }, "ai-consent: DB write failed"); }
  }
}

export async function getMemoryConsent(userId: string): Promise<ConsentStatus> {
  const col = await getCol();
  if (!col) return "unknown";
  try {
    const doc = await col.findOne({ userId }) as ConsentDoc | null;
    return doc?.memoryStatus ?? "unknown";
  } catch (e) {
    logger.warn({ e }, "ai-consent: memory consent read failed");
    return "unknown";
  }
}

export async function setMemoryConsent(userId: string, status: "accepted" | "declined"): Promise<void> {
  const col = await getCol();
  if (!col) return;
  try {
    await col.updateOne({ userId }, { $set: { userId, memoryStatus: status } }, { upsert: true });
  } catch (e) {
    logger.warn({ e }, "ai-consent: memory consent write failed");
  }
}

export async function getGeminiRoutingConsent(userId: string): Promise<ConsentStatus> {
  const cached = geminiRoutingCache.get(userId);
  if (cached) return cached;
  const col = await getCol();
  if (col) {
    try {
      const doc = await col.findOne({ userId }) as ConsentDoc | null;
      if (doc?.geminiRoutingStatus === "accepted" || doc?.geminiRoutingStatus === "declined") {
        geminiRoutingCache.set(userId, doc.geminiRoutingStatus);
        return doc.geminiRoutingStatus;
      }
    } catch (e) { logger.warn({ e }, "ai-consent: Gemini routing consent read failed"); }
  }
  return "unknown";
}

export async function getGeminiDirectConsent(userId: string): Promise<ConsentStatus> {
  const cached = geminiDirectCache.get(userId);
  if (cached) return cached;
  const col = await getCol();
  if (col) {
    try {
      const doc = await col.findOne({ userId }) as ConsentDoc | null;
      if (doc?.geminiDirectStatus === "accepted" || doc?.geminiDirectStatus === "declined") {
        geminiDirectCache.set(userId, doc.geminiDirectStatus);
        return doc.geminiDirectStatus;
      }
    } catch (e) { logger.warn({ e }, "ai-consent: Gemini direct consent read failed"); }
  }
  return "unknown";
}

export async function setGeminiDirectConsent(userId: string, status: "accepted" | "declined"): Promise<boolean> {
  geminiDirectCache.set(userId, status);
  const col = await getCol();
  if (!col) return false;
  try {
    await col.updateOne({ userId }, { $set: { userId, geminiDirectStatus: status } }, { upsert: true });
    return true;
  } catch (e) {
    logger.warn({ e }, "ai-consent: Gemini direct consent write failed");
    return false;
  }
}

export async function resetGeminiDirectConsent(userId: string): Promise<boolean> {
  geminiDirectCache.delete(userId);
  const col = await getCol();
  if (!col) return false;
  try {
    await col.updateOne({ userId }, { $unset: { geminiDirectStatus: "" } });
    return true;
  } catch (e) {
    logger.warn({ e }, "ai-consent: Gemini direct consent reset failed");
    return false;
  }
}

export async function hasGeminiRoutingConsentPrompted(userId: string): Promise<boolean> {
  if (geminiRoutingPromptedCache.has(userId)) return true;
  const col = await getCol();
  if (!col) return false;
  try {
    const doc = await col.findOne({ userId }) as ConsentDoc | null;
    if (doc?.geminiRoutingPromptedAt) {
      geminiRoutingPromptedCache.add(userId);
      return true;
    }
  } catch (e) { logger.warn({ e }, "ai-consent: Gemini routing prompt read failed"); }
  return false;
}

export async function markGeminiRoutingConsentPrompted(userId: string): Promise<void> {
  geminiRoutingPromptedCache.add(userId);
  const col = await getCol();
  if (!col) return;
  try {
    await col.updateOne({ userId }, { $set: { userId, geminiRoutingPromptedAt: Date.now() } }, { upsert: true });
  } catch (e) { logger.warn({ e }, "ai-consent: Gemini routing prompt write failed"); }
}

export async function setGeminiRoutingConsent(userId: string, status: "accepted" | "declined"): Promise<boolean> {
  geminiRoutingCache.set(userId, status);
  geminiRoutingPromptedCache.delete(userId);
  const col = await getCol();
  if (!col) return false;
  try {
    await col.updateOne(
      { userId },
      { $set: { userId, geminiRoutingStatus: status }, $unset: { geminiRoutingPromptedAt: "" } },
      { upsert: true },
    );
    return true;
  } catch (e) {
    logger.warn({ e }, "ai-consent: Gemini routing consent write failed");
    return false;
  }
}

export async function resetGeminiRoutingConsent(userId: string): Promise<boolean> {
  geminiRoutingCache.delete(userId);
  geminiRoutingPromptedCache.delete(userId);
  const col = await getCol();
  if (!col) return false;
  try {
    await col.updateOne(
      { userId },
      { $unset: { geminiRoutingStatus: "", geminiRoutingPromptedAt: "" } },
    );
    return true;
  } catch (e) {
    logger.warn({ e }, "ai-consent: Gemini routing consent reset failed");
    return false;
  }
}

export async function resetConsent(userId: string): Promise<void> {
  cache.delete(userId);
  geminiRoutingCache.delete(userId);
  geminiDirectCache.delete(userId);
  geminiRoutingPromptedCache.delete(userId);
  const col = await getCol();
  if (col) {
    try {
      await col.updateOne(
        { userId },
        { $unset: { status: "", geminiRoutingStatus: "", geminiRoutingPromptedAt: "", geminiDirectStatus: "" } },
      );
    } catch { /* ignore */ }
  }
}

export function buildConsentPrompt(language: UserLang = "en"): { embeds: EmbedBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] } {
  const isFrench = language === "fr";
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle(isFrench ? "🤖 Fonction IA — consentement" : "🤖 AI Feature — One-time Consent")
    .setDescription(
      isFrench
        ? "Le texte nécessaire à ta demande sera transmis à **Groq**. Pour séparer certaines demandes mélangées difficiles, le texte pourra aussi être envoyé à **Google Gemini**, mais uniquement si tu l’autorises séparément; sinon le bot continue avec son découpage local et Groq. Gemini ne reçoit ni tes souvenirs privés ni l’historique des conversations pour ce routage. Si tu demandes une image, sa description sera transmise à **Cloudflare Workers AI**, ou à **Hugging Face** en secours si configuré. Le chat vocal n’écoute que les membres qui l’activent avec `!voice chat on`; leur extrait audio est envoyé à **Groq** pour transcription et n’est pas conservé par le bot. Si tu actives les réponses vocales, le texte de la réponse peut être envoyé à **Google Traduction** pour la synthèse vocale. Une analyse peut inclure jusqu’à 100 messages récents accessibles à toi et au bot. Les messages bruts ne sont pas conservés. Les profils de persona et leurs fiches visuelles sont conservés chiffrés dans MongoDB. Si tu confirmes séparément l’apprentissage d’un persona, ses résumés de mémoire sont aussi chiffrés.\n\nAcceptes-tu d’utiliser les fonctions IA ?"
        : "The text needed for your request will be sent to **Groq**. To split some difficult mixed requests, the request text may also be sent to **Google Gemini**, but only if you separately allow it; otherwise the bot keeps using local routing and Groq. Gemini does not receive your private memories or conversation history for this routing. If you request an image, its description will be sent to **Cloudflare Workers AI**, or to **Hugging Face** as a fallback if configured. Voice chat listens only to members who enable it with `!voice chat on`; their audio clips are sent to **Groq** for transcription and are not kept by the bot. If you enable voice replies, reply text may be sent to **Google Translate** for speech synthesis. An analysis may include up to 100 recent messages accessible to you and the bot. Raw messages are not stored. Persona profiles and their visual references are stored encrypted in MongoDB. If you separately confirm persona learning, its memory summaries are encrypted as well.\n\nDo you agree to use AI features?",
    )
    .setFooter({ text: isFrench ? "Ton choix est enregistré. Utilise !ai reset pour le modifier." : "Your choice is saved. Use !ai reset to change it later." });

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`ai_consent:yes:${language}:${AI_CONSENT_VERSION}`).setLabel(isFrench ? "✅ Oui, activer" : "✅ Yes, enable AI").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`ai_consent:no:${language}:${AI_CONSENT_VERSION}`).setLabel(isFrench ? "❌ Non merci" : "❌ No thanks").setStyle(ButtonStyle.Danger),
  );
  return { embeds: [embed], components: [row] };
}

export function buildGeminiRoutingConsentPrompt(
  userId: string,
  language: UserLang = "en",
): { embeds: EmbedBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] } {
  const isFrench = language === "fr";
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle(isFrench ? "🔎 Autoriser le routage Gemini ?" : "🔎 Allow Gemini routing?")
    .setDescription(isFrench
      ? "Pour les prochaines demandes mélangées difficiles, **seul le texte de ta demande actuelle** pourra être envoyé à Google Gemini afin de séparer les questions. Tes souvenirs privés et l’historique ne seront pas transmis. Cette demande-ci reste traitée avec le découpage local et Groq. Si tu refuses, Gemini ne sera pas utilisé."
      : "For future difficult mixed requests, **only the text of your current request** may be sent to Google Gemini to split the questions. Private memories and conversation history are not sent. This request will stay with local routing and Groq. If you decline, Gemini will not be used.")
    .setFooter({ text: isFrench
      ? "Change ton choix avec la commande « ai gemini on|off » et le préfixe habituel du serveur."
      : "Change your choice with “ai gemini on|off” using the server's usual prefix." });

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`ai_gemini_consent:yes:${language}:${userId}`)
      .setLabel(isFrench ? "✅ Autoriser Gemini" : "✅ Allow Gemini")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`ai_gemini_consent:no:${language}:${userId}`)
      .setLabel(isFrench ? "❌ Groq uniquement" : "❌ Groq only")
      .setStyle(ButtonStyle.Secondary),
  );
  return { embeds: [embed], components: [row] };
}

export function buildGeminiDirectConsentPrompt(
  userId: string,
  language: UserLang = "en",
): { embeds: EmbedBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] } {
  const isFrench = language === "fr";
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle(isFrench ? "🔎 Autoriser les questions directes à Gemini ?" : "🔎 Allow direct questions to Gemini?")
    .setDescription(isFrench
      ? "Si tu l’autorises, le texte de ta question `!gemini`, ton nom affiché sur Discord et l’heure d’envoi du message (UTC) seront transmis à Google Gemini. Tes souvenirs privés et l’historique ne seront pas transmis. La question ne sera pas envoyée avant ton accord."
      : "If you allow it, your `!gemini` question, your Discord display name, and the message timestamp (UTC) will be sent to Google Gemini. Private memories and conversation history will not be sent. The question will not be sent before you agree.")
    .setFooter({ text: isFrench
      ? "Change ton choix avec la commande « ai gemini on|off|reset » et le préfixe habituel du serveur."
      : "Change your choice with “ai gemini on|off|reset” using the server's usual prefix." });

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`ai_gemini_direct_consent:yes:${language}:${userId}`)
      .setLabel(isFrench ? "✅ Autoriser Gemini" : "✅ Allow Gemini")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`ai_gemini_direct_consent:no:${language}:${userId}`)
      .setLabel(isFrench ? "❌ Non merci" : "❌ No thanks")
      .setStyle(ButtonStyle.Secondary),
  );
  return { embeds: [embed], components: [row] };
}

export async function handleGeminiRoutingConsentButton(interaction: ButtonInteraction): Promise<void> {
  const [, action, languageTag, requestedBy] = interaction.customId.split(":");
  if (requestedBy !== interaction.user.id || (action !== "yes" && action !== "no")) {
    await interaction.reply({ content: "❌ Cette demande de consentement ne t’est pas destinée.", ephemeral: true });
    return;
  }

  const allowed = action === "yes";
  const isFrench = languageTag === "fr";
  await setGeminiRoutingConsent(interaction.user.id, allowed ? "accepted" : "declined");
  await interaction.update({
    embeds: [new EmbedBuilder()
      .setColor(allowed ? 0x57f287 : 0xed4245)
      .setDescription(allowed
        ? isFrench
          ? "✅ **Gemini est autorisé pour le routage des prochaines demandes mélangées.**"
          : "✅ **Gemini routing is allowed for future mixed requests.**"
        : isFrench
          ? "✅ **Gemini est refusé. Tes demandes resteront sur le découpage local et Groq.**"
          : "✅ **Gemini is declined. Your requests will stay on local routing and Groq.**")],
    components: [],
  });
}

export async function handleGeminiDirectConsentButton(interaction: ButtonInteraction): Promise<void> {
  const [, action, languageTag, requestedBy] = interaction.customId.split(":");
  if (requestedBy !== interaction.user.id || (action !== "yes" && action !== "no")) {
    await interaction.reply({ content: "❌ Cette demande de consentement ne t’est pas destinée.", ephemeral: true });
    return;
  }

  const allowed = action === "yes";
  await setGeminiDirectConsent(interaction.user.id, allowed ? "accepted" : "declined");
  const isFrench = languageTag === "fr";
  await interaction.update({
    embeds: [new EmbedBuilder()
      .setColor(allowed ? 0x57f287 : 0xed4245)
      .setDescription(allowed
        ? isFrench
          ? "✅ **Gemini est autorisé pour tes questions directes. Relance ta commande `!gemini`.**"
          : "✅ **Gemini is allowed for your direct questions. Re-run your `!gemini` command.**"
        : isFrench
          ? "✅ **Gemini est refusé pour les questions directes. Ton message ne lui a pas été envoyé.**"
          : "✅ **Gemini is declined for direct questions. Your message was not sent to it.**")],
    components: [],
  });
}

export function buildMemoryConsentPrompt(userId: string): { embeds: EmbedBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] } {
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle("🧠 Mémoire personnalisée — consentement")
    .setDescription(
      "Veux-tu autoriser l’enregistrement de **ce que tu demandes explicitement de retenir** ?\n\n" +
      "Les souvenirs sont chiffrés dans MongoDB, séparés par serveur, et visibles uniquement par toi. " +
      "Le bot ne mémorise rien automatiquement.",
    )
    .setFooter({ text: "Tu peux supprimer ta mémoire avec !ai forget all." });

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`ai_memory_consent:yes:${userId}`).setLabel("✅ Oui, autoriser").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`ai_memory_consent:no:${userId}`).setLabel("❌ Non merci").setStyle(ButtonStyle.Danger),
  );
  return { embeds: [embed], components: [row] };
}

export async function applyConsentRequirement(
  message: Message,
  status: ConsentStatus,
  language: UserLang = "en",
): Promise<boolean> {
  if (status === "accepted") return true;
  if (status === "declined") return false;
  await message.reply(buildConsentPrompt(language));
  return false;
}

export async function requireConsent(message: Message, language: UserLang = "en"): Promise<boolean> {
  return applyConsentRequirement(message, await getConsent(message.author.id), language);
}

export async function requireMemoryConsent(message: Message): Promise<boolean> {
  const status = await getMemoryConsent(message.author.id);
  if (status === "accepted") return true;
  if (status === "declined") {
    await message.reply("🚫 Tu as refusé la mémoire personnalisée. Utilise `!ai memory reset` si tu veux changer ce choix.");
    return false;
  }
  await message.reply(buildMemoryConsentPrompt(message.author.id));
  return false;
}

export async function handleConsentButton(interaction: ButtonInteraction): Promise<void> {
  const [, action, languageTag, consentVersion] = interaction.customId.split(":");
  const isFrench = languageTag === "fr";
  if (action === "yes" && consentVersion !== String(AI_CONSENT_VERSION)) {
    const currentPrompt = buildConsentPrompt(isFrench ? "fr" : "en");
    await interaction.update({
      embeds: currentPrompt.embeds,
      components: currentPrompt.components,
    });
    return;
  }
  if (action === "yes") {
    await setConsent(interaction.user.id, "accepted");
    await interaction.update({
      embeds: [new EmbedBuilder().setColor(0x57f287).setDescription(isFrench
        ? "✅ **Fonctions IA activées !** Relance ta commande pour continuer."
        : "✅ **AI features enabled!** Re-run your command and it will work now.")],
      components: [],
    });
  } else {
    await setConsent(interaction.user.id, "declined");
    await interaction.update({
      embeds: [new EmbedBuilder().setColor(0xed4245).setDescription(isFrench
        ? "❌ **Fonctions IA désactivées.** Utilise `!ai reset` pour les réactiver."
        : "❌ **AI features disabled.** Use `!ai reset` anytime to re-enable them.")],
      components: [],
    });
  }
}

export async function handleMemoryConsentButton(interaction: ButtonInteraction): Promise<void> {
  const [, action, requestedBy] = interaction.customId.split(":");
  if (requestedBy !== interaction.user.id) {
    await interaction.reply({ content: "❌ Cette demande de consentement ne t’est pas destinée.", ephemeral: true });
    return;
  }
  if (action === "yes") {
    await setMemoryConsent(interaction.user.id, "accepted");
    await interaction.update({
      embeds: [new EmbedBuilder().setColor(0x57f287).setDescription("✅ **Mémoire personnalisée autorisée.** Relance ta commande `!ai remember ...`.")],
      components: [],
    });
  } else {
    await setMemoryConsent(interaction.user.id, "declined");
    await interaction.update({
      embeds: [new EmbedBuilder().setColor(0xed4245).setDescription("❌ **Mémoire personnalisée désactivée.** Rien ne sera enregistré.")],
      components: [],
    });
  }
}
