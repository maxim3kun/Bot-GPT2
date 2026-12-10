import {
  type Message,
} from "discord.js";
import {
  saveAiPersona,
  type AiPersonaRecord,
} from "../lib/db.js";
import {
  logger,
} from "../lib/logger.js";
import {
  generatePersonaIllustration,
  stablePersonaImageSeed,
} from "./persona-image-provider.js";
import {
  type UserLang,
} from "./user-lang-store.js";
import {
  MAX_AVATAR_SOURCE_BYTES,
  MAX_STORED_AVATAR_BYTES,
  PERSONA_AVATAR_CDN_TTL_MS,
  escapeMarkdown,
  findOwnedPersona,
  localized,
  safeReply,
  splitSelectorAndMode,
} from "./ai-persona-core.js";
import {
  changeAvatarConsent,
} from "./ai-persona-management.js";

export async function generatePersonaAvatar(persona: AiPersonaRecord): Promise<string> {
  const generated = await generatePersonaIllustration({
    name: persona.name,
    description: persona.description,
    visualDescription: persona.visualDescription,
    visualSeed: persona.visualSeed ?? stablePersonaImageSeed(persona.id),
    purpose: "avatar",
  });
  if (generated.buffer.length > MAX_AVATAR_SOURCE_BYTES) {
    throw new Error("Generated persona avatar had an invalid size");
  }
  return (await compressPersonaAvatar(generated.buffer)).toString("base64");
}

export async function compressPersonaAvatar(source: Buffer): Promise<Buffer> {
  const sharp = (await import("sharp")).default;
  const render = (quality: number, size: number) => sharp(source, {
    limitInputPixels: 16_777_216,
    failOn: "warning",
  })
    .rotate()
    .resize(size, size, { fit: "cover" })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality, mozjpeg: true })
    .toBuffer();
  let compressed = await render(68, 256);
  if (compressed.length > MAX_STORED_AVATAR_BYTES) compressed = await render(52, 224);
  if (compressed.length > MAX_STORED_AVATAR_BYTES) {
    throw new Error("Compressed persona avatar exceeds the storage limit");
  }
  return compressed;
}

export function isImageAttachment(attachment: { contentType: string | null; name: string }): boolean {
  const contentType = attachment.contentType?.toLowerCase() ?? "";
  return contentType.startsWith("image/")
    || /\.(?:avif|gif|jpe?g|png|webp)$/i.test(attachment.name);
}

export async function setPersonaAvatarFromAttachment(
  message: Message,
  persona: AiPersonaRecord,
  language: UserLang,
): Promise<void> {
  if (message.author.id !== persona.ownerId) {
    await safeReply(message, localized(language, "Seul le créateur peut modifier l’image de ce persona.", "Only its creator can change this persona's image."));
    return;
  }
  const attachment = message.attachments.find(isImageAttachment);
  if (!attachment) {
    await safeReply(message, localized(language, "Joins une image JPEG, PNG, WebP, GIF ou AVIF.", "Attach a JPEG, PNG, WebP, GIF, or AVIF image."));
    return;
  }
  if (attachment.size > MAX_AVATAR_SOURCE_BYTES) {
    await safeReply(message, localized(language, "L’image doit faire 8 Mo ou moins.", "The image must be 8 MB or smaller."));
    return;
  }
  try {
    const response = await fetch(attachment.url, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`Discord CDN returned HTTP ${response.status}`);
    const source = Buffer.from(await response.arrayBuffer());
    if (source.length === 0 || source.length > MAX_AVATAR_SOURCE_BYTES) {
      throw new Error("Uploaded avatar has an invalid size");
    }
    const compressed = await compressPersonaAvatar(source);
    persona.customAvatarBase64 = compressed.toString("base64");
    persona.generatedAvatarBase64 = undefined;
    persona.avatarImageOptimized = true;
    persona.avatarCdnUrl = undefined;
    persona.avatarCdnUpdatedAt = undefined;
    await saveAiPersona(persona);
    await safeReply(message, localized(
      language,
      `✅ Image du persona **${escapeMarkdown(persona.name)}** mise à jour. Une version JPEG de 256 px est conservée ; son lien est réutilisé pendant environ 12 h puis renouvelé pour éviter un nouvel envoi à chaque réponse.`,
      `✅ Updated **${escapeMarkdown(persona.name)}**'s image. A 256 px JPEG is stored; its link is reused for about 12 hours and renewed periodically instead of re-uploading it for every reply.`,
    ));
  } catch (error) {
    logger.warn({ error, personaId: persona.id }, "Could not process uploaded persona avatar");
    await safeReply(message, localized(language, "Je n’ai pas pu traiter cette image. Essaie un autre fichier.", "I couldn't process that image. Please try another file."));
  }
}

export async function handlePersonaAvatarCommand(
  message: Message,
  args: string[],
  language: UserLang,
): Promise<void> {
  const { selector, mode } = splitSelectorAndMode(args, [
    "allow", "autoriser", "oui", "on",
    "revoke", "retirer", "non", "off", "deny",
    "clear", "effacer", "reset",
  ]);
  if (!selector) {
    await safeReply(message, localized(language, "Indique le nom ou l’id du persona.", "Provide the persona name or id."));
    return;
  }
  if (!mode && message.attachments.some(isImageAttachment)) {
    const persona = await findOwnedPersona(message, selector);
    if (!persona) {
      await safeReply(message, localized(language, "Persona introuvable ou tu n’en es pas le créateur.", "Persona not found or you are not its creator."));
      return;
    }
    await setPersonaAvatarFromAttachment(message, persona, language);
    return;
  }
  await changeAvatarConsent(message, selector, mode, language);
}

export async function getStoredPersonaAvatarBuffer(
  persona: AiPersonaRecord,
  encoded: string,
): Promise<Buffer> {
  const stored = Buffer.from(encoded, "base64");
  if (persona.avatarImageOptimized) return stored;
  const compressed = await compressPersonaAvatar(stored);
  if (persona.customAvatarBase64) persona.customAvatarBase64 = compressed.toString("base64");
  else persona.generatedAvatarBase64 = compressed.toString("base64");
  persona.avatarImageOptimized = true;
  persona.avatarCdnUrl = undefined;
  persona.avatarCdnUpdatedAt = undefined;
  await saveAiPersona(persona);
  return compressed;
}

export async function getPersonaAvatar(
  message: Message,
  persona: AiPersonaRecord,
): Promise<{ iconURL?: string; buffer?: Buffer; unavailable: boolean }> {
  const avatarCdnIsFresh = (): boolean => {
    const updatedAt = Date.parse(persona.avatarCdnUpdatedAt ?? "");
    return Boolean(
      persona.avatarCdnUrl
      && Number.isFinite(updatedAt)
      && Date.now() - updatedAt < PERSONA_AVATAR_CDN_TTL_MS,
    );
  };
  if (persona.customAvatarBase64) {
    return avatarCdnIsFresh()
      ? { iconURL: persona.avatarCdnUrl, unavailable: false }
      : { buffer: await getStoredPersonaAvatarBuffer(persona, persona.customAvatarBase64), unavailable: false };
  }
  if (persona.avatarConsent) {
    try {
      const owner = await message.client.users.fetch(persona.ownerId);
      return { iconURL: owner.displayAvatarURL({ extension: "png", size: 256 }), unavailable: false };
    } catch (error) {
      logger.warn({ personaId: persona.id, error }, "Could not load authorized persona creator avatar");
    }
  }
  if (persona.generatedAvatarBase64) {
    return avatarCdnIsFresh()
      ? { iconURL: persona.avatarCdnUrl, unavailable: false }
      : { buffer: await getStoredPersonaAvatarBuffer(persona, persona.generatedAvatarBase64), unavailable: false };
  }
  try {
    persona.generatedAvatarBase64 = await generatePersonaAvatar(persona);
    persona.avatarImageOptimized = true;
    persona.avatarCdnUrl = undefined;
    persona.avatarCdnUpdatedAt = undefined;
    await saveAiPersona(persona);
    return { buffer: Buffer.from(persona.generatedAvatarBase64, "base64"), unavailable: false };
  } catch (error) {
    logger.warn({ personaId: persona.id, error }, "Could not generate or store persona avatar");
    return { unavailable: true };
  }
}
