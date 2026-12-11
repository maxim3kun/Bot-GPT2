import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, type Message, type ButtonInteraction } from "discord.js";
import { logger } from "../lib/logger.js";
import { isValidUserLang, type UserLang } from "./user-lang-store.js";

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
export const AI_CONSENT_VERSION = 7;
export const AI_CONSENT_PAGE_COUNT = 3;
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

export function buildConsentPrompt(
  userId: string,
  language: UserLang = "en",
  requestedPage = 0,
): { embeds: EmbedBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] } {
  const isFrench = language === "fr";
  const page = Number.isFinite(requestedPage)
    ? Math.max(0, Math.min(AI_CONSENT_PAGE_COUNT - 1, Math.trunc(requestedPage)))
    : 0;
  const pageCopy = isFrench
    ? [
      "**Réponses et fournisseurs**\nLe texte nécessaire à ta demande est transmis à **Groq**. Pour séparer certaines demandes mélangées difficiles, seul le texte de la demande actuelle peut être transmis à **Google Gemini**, après une autorisation distincte. Les questions directes `!gemini` ont aussi leur propre autorisation : le texte, ton nom affiché sur Discord et l’heure UTC peuvent lui être envoyés. Ces autorisations Gemini ne sont pas incluses dans ce consentement.",
      "**Images, voix et recherches**\nSi tu demandes une image, sa description est envoyée à **Cloudflare Workers AI**, ou à **Hugging Face** en secours si configuré; Gemini ne génère pas d’images. Le chat vocal et les sous-titres ne s’activent que si tu les demandes avec `!voice chat on` ou `!subtitles`; l’extrait audio part à **Groq** pour transcription et n’est pas conservé par le bot. Les réponses vocales peuvent transmettre le texte à **Google Traduction**. Une recherche peut analyser jusqu’à 100 messages récents accessibles à toi et au bot. Le bot ne conserve pas les messages bruts.",
      "**Mémoire**\nCe consentement IA n’active pas la mémoire. `!ai remember` enregistre seulement l’information que tu demandes explicitement de retenir; `!ai memory auto on` active les résumés personnels chiffrés, désactivables avec `!ai memory auto off`. Les notes et résumés personnels sont isolés par auteur et par serveur; `!ai forget all` les efface. Un administrateur peut activer les notes collectives avec `!ai server memory auto on`; dans ce cas, une insulte légère clairement dirigée contre le bot peut créer un marqueur chiffré par membre, sans conserver la phrase. Il disparaît sur excuse, demande d’arrêter ou désactivation. Une critique utile n’est pas une rancune. Les souvenirs et profils de persona sont chiffrés; l’apprentissage d’un persona demande son propre accord.",
    ]
    : [
      "**AI replies and providers**\nThe text needed for your request is sent to **Groq**. To split some difficult mixed requests, only the current request text may be sent to **Google Gemini**, after separate permission. Direct `!gemini` questions also need their own permission; the question text, your Discord display name, and its UTC timestamp may be sent. These Gemini permissions are not included in this consent.",
      "**Images, voice, and research**\nIf you request an image, its description is sent to **Cloudflare Workers AI**, or to **Hugging Face** as a fallback if configured; Gemini does not generate images. Voice chat and subtitles start only if you enable them with `!voice chat on` or `!subtitles`; the audio clip is sent to **Groq** for transcription and is not kept by the bot. Voice replies may send text to **Google Translate**. Research may analyze up to 100 recent messages accessible to you and the bot. The bot does not keep raw messages.",
      "**Memory**\nThis AI consent does not turn memory on. `!ai remember` stores only information you explicitly ask it to remember; `!ai memory auto on` enables encrypted personal summaries, which you can disable with `!ai memory auto off`. Personal notes and summaries are separated by author and server; `!ai forget all` erases them. A server admin can enable collective notes with `!ai server memory auto on`; then a clear, mild insult directed at the bot may create an encrypted per-member marker without storing the wording. It clears after an apology, a request to stop, or when memory is disabled. Useful criticism is not a grudge. Persona memories and profiles are encrypted; persona learning needs separate permission.",
    ];
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle(isFrench
      ? `🤖 Fonctions IA — consentement (${page + 1}/${AI_CONSENT_PAGE_COUNT})`
      : `🤖 AI features — consent (${page + 1}/${AI_CONSENT_PAGE_COUNT})`)
    .setDescription(`${pageCopy[page]}\n\n${isFrench ? "Acceptes-tu d’utiliser les fonctions IA ?" : "Do you agree to use AI features?"}`)
    .setFooter({ text: isFrench
      ? `Page ${page + 1}/${AI_CONSENT_PAGE_COUNT}. Tu peux répondre oui ou non sans lire les autres pages. Utilise !ai reset pour changer ton choix.`
      : `Page ${page + 1}/${AI_CONSENT_PAGE_COUNT}. You can accept or decline without reading the other pages. Use !ai reset to change your choice.` });

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`ai_consent:page:${language}:${AI_CONSENT_VERSION}:${userId}:${Math.max(0, page - 1)}`)
      .setLabel(isFrench ? "◀ Précédent" : "◀ Previous")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page === 0),
    new ButtonBuilder()
      .setCustomId(`ai_consent:page:${language}:${AI_CONSENT_VERSION}:${userId}:${Math.min(AI_CONSENT_PAGE_COUNT - 1, page + 1)}`)
      .setLabel(isFrench ? "Suivant ▶" : "Next ▶")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page === AI_CONSENT_PAGE_COUNT - 1),
    new ButtonBuilder()
      .setCustomId(`ai_consent:yes:${language}:${AI_CONSENT_VERSION}:${userId}`)
      .setLabel(isFrench ? "✅ Oui" : "✅ Yes")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`ai_consent:no:${language}:${AI_CONSENT_VERSION}:${userId}`)
      .setLabel(isFrench ? "❌ Non" : "❌ No")
      .setStyle(ButtonStyle.Danger),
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
      ? "Si tu l’autorises, le texte de ta question `!gemini`, ton nom affiché sur Discord et l’heure d’envoi (UTC) seront transmis à Google Gemini. Pour les questions factuelles ou une recherche demandée, le texte sera aussi envoyé au moteur de recherche web du bot; les sources trouvées seront montrées. Tes souvenirs privés et l’historique ne seront pas transmis. Rien ne sera envoyé avant ton accord."
      : "If you allow it, your `!gemini` question, your Discord display name, and the message timestamp (UTC) will be sent to Google Gemini. For factual questions or an explicit search request, the question text will also be sent to the bot's web search provider and retrieved sources will be shown. Private memories and conversation history will not be sent. Nothing will be sent before you agree.")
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

export async function applyConsentRequirement(
  message: Message,
  status: ConsentStatus,
  language: UserLang = "en",
): Promise<boolean> {
  if (status === "accepted") return true;
  if (status === "declined") return false;
  await message.reply(buildConsentPrompt(message.author.id, language));
  return false;
}

export async function requireConsent(message: Message, language: UserLang = "en"): Promise<boolean> {
  return applyConsentRequirement(message, await getConsent(message.author.id), language);
}

export async function requireMemoryConsent(message: Message, language: UserLang = "en"): Promise<boolean> {
  if (!await requireConsent(message, language)) return false;
  const status = await getMemoryConsent(message.author.id);
  if (status === "accepted") return true;
  if (status === "declined") {
    await message.reply(language === "fr"
      ? "🚫 Tu as désactivé la mémoire personnelle. Utilise `!ai memory auto on` si tu veux la réactiver."
      : "🚫 Personal memory is disabled for you. Use `!ai memory auto on` if you want to re-enable it.");
    return false;
  }
  // The explicit remember command or auto-memory activation is the user's
  // memory choice; the general AI consent is the only consent message.
  await setMemoryConsent(message.author.id, "accepted");
  return true;
}

export async function handleConsentButton(interaction: ButtonInteraction): Promise<void> {
  const [, action, languageTag, consentVersion, requestedBy, requestedPage] = interaction.customId.split(":");
  const language: UserLang = isValidUserLang(languageTag ?? "") ? languageTag as UserLang : "en";
  const isFrench = language === "fr";

  // Old consent messages were not tied to a user. Convert them to a fresh,
  // user-bound prompt rather than applying somebody else's choice.
  if (!requestedBy) {
    await interaction.update(buildConsentPrompt(interaction.user.id, language));
    return;
  }
  if (requestedBy !== interaction.user.id) {
    await interaction.reply({
      content: isFrench ? "❌ Ce consentement ne t’est pas destiné." : "❌ This consent prompt is not for you.",
      ephemeral: true,
    });
    return;
  }

  if (action === "page") {
    if (consentVersion !== String(AI_CONSENT_VERSION)) {
      await interaction.update(buildConsentPrompt(interaction.user.id, language));
      return;
    }
    const page = Number(requestedPage);
    if (!Number.isInteger(page) || page < 0 || page >= AI_CONSENT_PAGE_COUNT) {
      await interaction.reply({
        content: isFrench ? "❌ Cette page de consentement n’existe pas." : "❌ That consent page does not exist.",
        ephemeral: true,
      });
      return;
    }
    await interaction.update(buildConsentPrompt(interaction.user.id, language, page));
    return;
  }

  if (action !== "yes" && action !== "no") {
    await interaction.reply({
      content: isFrench ? "❌ Cette action de consentement n’existe pas." : "❌ That consent action does not exist.",
      ephemeral: true,
    });
    return;
  }
  if (consentVersion !== String(AI_CONSENT_VERSION)) {
    const currentPrompt = buildConsentPrompt(interaction.user.id, language);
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
  const [, , requestedBy] = interaction.customId.split(":");
  if (requestedBy !== interaction.user.id) {
    await interaction.reply({ content: "❌ Cette demande de consentement ne t’est pas destinée.", ephemeral: true });
    return;
  }
  // Finish any older, separate memory prompt by replacing it with the current
  // paginated AI consent instead of asking a second consent question.
  await interaction.update(buildConsentPrompt(interaction.user.id, "fr"));
}
