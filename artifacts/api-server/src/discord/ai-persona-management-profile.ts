import {
  type Message,
} from "discord.js";
import {
  deleteAiPersona,
  deleteAiPersonaPublicProfile,
  getAiPersonaPublicProfile,
  listAiPersonasOwnedBy,
  saveAiPersona,
  saveAiPersonaPublicProfile,
} from "../lib/db.js";
import {
  canManageAiPersonaPublicProfile,
} from "../lib/ai-persona-public-view.js";
import {
  type UserLang,
} from "./user-lang-store.js";
import {
  MAX_PUBLIC_CREATOR_PROFILE_LENGTH,
  escapeMarkdown,
  findOwnedPersona,
  isDiscordApplicationOwner,
  localized,
  safeReply,
  sendPrivately,
  shortId,
} from "./ai-persona-core.js";

export async function manageCreatorProfile(message: Message, args: string[], language: UserLang): Promise<void> {
  if (!message.guildId) {
    await safeReply(message, localized(
      language,
      "Gère ta fiche depuis le serveur où l’un de tes personas est public.",
      "Manage your profile from the server where one of your personas is public.",
    ));
    return;
  }
  const ownedPersonas = await listAiPersonasOwnedBy(message.author.id);
  if (!canManageAiPersonaPublicProfile(ownedPersonas, message.author.id, message.guildId)) {
    await safeReply(message, localized(
      language,
      "Tu dois d’abord avoir un persona public dans ce serveur avec `!persona privacy <nom> public`.",
      "You need a public persona in this server first: `!persona privacy <name> public`.",
    ));
    return;
  }
  const submitted = args.join(" ").trim();
  if (!submitted || ["show", "voir"].includes(submitted.toLowerCase())) {
    const profile = await getAiPersonaPublicProfile(message.author.id, message.guildId);
    await sendPrivately(
      message,
      profile
        ? localized(language, `Ta fiche publique dans ce serveur :\n\n${profile.text}`, `Your public profile in this server:\n\n${profile.text}`)
        : localized(language, "Tu n’as pas encore créé de fiche publique.", "You haven't created a public profile yet."),
      language,
    );
    await safeReply(message, localized(
      language,
      `Pour la créer ou la modifier : \`!persona profile <texte public>\` (8 à ${MAX_PUBLIC_CREATOR_PROFILE_LENGTH} caractères). Le texte sera visible avec tes personas publics de ce serveur.`,
      `To create or edit it: \`!persona profile <public text>\` (8–${MAX_PUBLIC_CREATOR_PROFILE_LENGTH} characters). It will be visible with your public personas in this server.`,
    ));
    return;
  }
  if (["clear", "effacer", "supprimer"].includes(submitted.toLowerCase())) {
    await deleteAiPersonaPublicProfile(message.author.id, message.guildId);
    await safeReply(message, localized(language, "✅ Ta fiche publique a été supprimée de ce serveur.", "✅ Your public profile was removed from this server."));
    return;
  }
  if (submitted.length < 8 || submitted.length > MAX_PUBLIC_CREATOR_PROFILE_LENGTH) {
    await safeReply(message, localized(
      language,
      `La fiche doit contenir entre 8 et ${MAX_PUBLIC_CREATOR_PROFILE_LENGTH} caractères.`,
      `The profile must contain 8–${MAX_PUBLIC_CREATOR_PROFILE_LENGTH} characters.`,
    ));
    return;
  }
  await saveAiPersonaPublicProfile(message.author.id, message.guildId, submitted);
  await safeReply(message, localized(
    language,
    "✅ Fiche publique créée ou mise à jour. Elle ne contient que le texte que tu as choisi et n’est visible qu’avec tes personas publics dans ce serveur.",
    "✅ Public profile created or updated. It contains only the text you chose and is visible only with your public personas in this server.",
  ));
}

export async function changeVisibility(
  message: Message,
  selector: string,
  requestedVisibility: string | undefined,
  language: UserLang,
): Promise<void> {
  const persona = await findOwnedPersona(message, selector);
  if (!persona) {
    await safeReply(message, localized(language, "Persona introuvable ou tu n’en es pas le créateur.", "Persona not found or you are not its creator."));
    return;
  }
  const visibility = requestedVisibility?.toLowerCase();
  if (visibility !== "public" && visibility !== "private" && visibility !== "privé" && visibility !== "prive") {
    await safeReply(message, localized(language, "Utilisation : `!persona privacy <id> public|private`.", "Usage: `!persona privacy <id> public|private`."));
    return;
  }
  const makePublic = visibility === "public";
  if (makePublic) {
    if (persona.name.toLowerCase() === "maxime" && !await isDiscordApplicationOwner(message)) {
      await safeReply(message, localized(
        language,
        "Seul le propriétaire du bot peut publier le persona officiel Maxime.",
        "Only the bot owner can publish the official Maxime persona.",
      ));
      return;
    }
    if (!message.guildId) {
      await safeReply(message, localized(language, "Tu dois lancer cette commande dans le serveur où le persona sera visible.", "Run this command in the server where the persona should be visible."));
      return;
    }
    if (persona.guildId && persona.guildId !== message.guildId) {
      await safeReply(message, localized(language, "Un persona public reste limité au serveur où il a été créé.", "A public persona stays limited to the server where it was created."));
      return;
    }
    persona.guildId = message.guildId;
    persona.visibility = "public";
  } else {
    persona.visibility = "private";
  }
  persona.authorizedGuildIds = makePublic ? [message.guildId!] : [];
  await saveAiPersona(persona);
  await safeReply(message, makePublic
    ? localized(language, "✅ Persona public dans ce serveur uniquement.", "✅ Persona is public in this server only.")
    : localized(language, "✅ Persona privé. Seul toi peux l’activer ; ses réponses apparaîtront dans le contexte où tu l’actives.", "✅ Persona is private. Only you can activate it; replies appear in the context where you activate it."));
}

export async function changeAvatarConsent(
  message: Message,
  selector: string,
  choice: string | undefined,
  language: UserLang,
): Promise<void> {
  const persona = await findOwnedPersona(message, selector);
  if (!persona) {
    await safeReply(message, localized(language, "Persona introuvable ou tu n’en es pas le créateur.", "Persona not found or you are not its creator."));
    return;
  }
  const normalizedChoice = choice?.toLowerCase();
  if (["allow", "autoriser", "oui", "on"].includes(normalizedChoice ?? "")) {
    persona.avatarConsent = true;
    persona.avatarCdnUrl = undefined;
    persona.avatarCdnUpdatedAt = undefined;
    await saveAiPersona(persona);
    await safeReply(message, localized(
      language,
      "✅ Tu autorises ce persona à utiliser ta photo de profil si aucune image personnalisée n’est définie. Les réponses restent envoyées par le compte du bot.",
      "✅ This persona may use your profile photo when no custom image is set. Replies still come from the bot account.",
    ));
    return;
  }
  if (["revoke", "retirer", "non", "off", "deny"].includes(normalizedChoice ?? "")) {
    persona.avatarConsent = false;
    persona.avatarCdnUrl = undefined;
    persona.avatarCdnUpdatedAt = undefined;
    await saveAiPersona(persona);
    await safeReply(message, localized(language, "✅ Autorisation retirée. Le persona utilisera son image personnalisée ou son avatar généré.", "✅ Permission revoked. The persona will use its custom or generated image."));
    return;
  }
  if (["clear", "effacer", "reset"].includes(normalizedChoice ?? "")) {
    persona.customAvatarBase64 = undefined;
    persona.avatarImageOptimized = false;
    persona.avatarCdnUrl = undefined;
    persona.avatarCdnUpdatedAt = undefined;
    await saveAiPersona(persona);
    await safeReply(message, localized(language, "✅ Image personnalisée retirée ; l’avatar autorisé ou généré sera repris.", "✅ Custom image removed; the permitted or generated avatar will be used."));
    return;
  }
  await safeReply(message, localized(
    language,
    "Utilisation : joins une image avec `!persona avatar <nom>` pour la remplacer, ou `!persona avatar <nom> allow|revoke|clear`.",
    "Usage: attach an image with `!persona avatar <name>` to replace it, or use `!persona avatar <name> allow|revoke|clear`.",
  ));
}

export async function deletePersona(
  message: Message,
  selector: string,
  confirmation: string | undefined,
  language: UserLang,
): Promise<void> {
  const persona = await findOwnedPersona(message, selector);
  if (!persona) {
    await safeReply(message, localized(language, "Persona introuvable ou tu n’en es pas le créateur.", "Persona not found or you are not its creator."));
    return;
  }
  if (confirmation?.toLowerCase() !== "confirm") {
    await safeReply(message, localized(
      language,
      `⚠️ Cela supprimera **${escapeMarkdown(persona.name)}**, son avatar, ses paramètres et tous ses résumés d’apprentissage. Confirme avec \`!persona delete ${shortId(persona.id)} confirm\`.`,
      `⚠️ This deletes **${escapeMarkdown(persona.name)}**, its avatar, settings, and all learning summaries. Confirm with \`!persona delete ${shortId(persona.id)} confirm\`.`,
    ));
    return;
  }
  await deleteAiPersona(persona.id, message.author.id);
  await safeReply(message, localized(language, "🗑️ Persona et données associées supprimés.", "🗑️ Persona and associated data deleted."));
}
