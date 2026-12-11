import {
  type Message,
} from "discord.js";
import {
  listAiPersonasOwnedBy,
  listVisibleAiPersonas,
  saveAiPersona,
} from "../lib/db.js";
import {
  updateAiPersonaGuildAccess,
} from "../lib/ai-persona-public-view.js";
import {
  getPrefix,
} from "./prefix-store.js";
import {
  type UserLang,
} from "./user-lang-store.js";
import {
  selectPersonaSession,
  stopPersonaSession,
} from "./ai-persona-session-policy.js";
import {
  hasMaximeCreatorContributionConsent,
} from "./ai-persona-memory-policy.js";
import {
  hasPersonaLearningConsent,
  isDiscordApplicationOwner,
  loadPersonaSession,
  localized,
  persistPersonaSession,
  resolvePersona,
  safeReply,
} from "./ai-persona-core.js";

export async function manageMaximePersona(
  message: Message,
  mode: string | undefined,
  language: UserLang,
): Promise<void> {
  const guildId = message.guildId;
  const prefix = getPrefix(guildId);
  if (!guildId) {
    await safeReply(message, localized(
      language,
      `L’autorisation de Maxime se règle dans un serveur. Crée d’abord le persona avec \`${prefix}persona create public | Maxime | ...\`.`,
      `Maxime is authorized per server. First create the persona with \`${prefix}persona create public | Maxime | ...\`.`,
    ));
    return;
  }

  const normalizedMode = mode?.trim().toLowerCase();
  const ownedPersona = resolvePersona(await listAiPersonasOwnedBy(message.author.id), "Maxime");
  if (["off", "disable", "désactiver", "desactiver", "retirer"].includes(normalizedMode ?? "")) {
    if (!ownedPersona || !await isDiscordApplicationOwner(message)) {
      await safeReply(message, localized(
        language,
        "Seul le propriétaire du bot peut retirer l’accès de Maxime à un serveur.",
        "Only the bot owner can remove Maxime's access to a server.",
      ));
      return;
    }
    const before = ownedPersona.authorizedGuildIds
      ?? (ownedPersona.guildId ? [ownedPersona.guildId] : []);
    if (!before.includes(guildId)) {
      await safeReply(message, localized(language, "Maxime n’est pas autorisé dans ce serveur.", "Maxime is not enabled in this server."));
      return;
    }
    const updated = updateAiPersonaGuildAccess(ownedPersona, guildId, false);
    await saveAiPersona(updated);
    const session = await loadPersonaSession(message.author.id, guildId);
    if (session?.activePersonaId === updated.id) {
      await persistPersonaSession(stopPersonaSession(session));
    }
    await safeReply(message, localized(
      language,
      `✅ Maxime n’est plus accessible dans ce serveur. Les souvenirs privés ne sont pas supprimés. Pour les effacer : \`${prefix}persona learn Maxime revoke\`.`,
      `✅ Maxime is no longer available in this server. Private memories were not deleted. To erase them: \`${prefix}persona learn Maxime revoke\`.`,
    ));
    return;
  }

  if (normalizedMode && !["on", "enable", "activer", "autoriser"].includes(normalizedMode)) {
    await safeReply(message, localized(
      language,
      `Utilisation : \`${prefix}persona maxime\` pour autoriser ou activer, \`${prefix}persona maxime off\` pour retirer l’accès du serveur.`,
      `Usage: \`${prefix}persona maxime\` to authorize or activate it, \`${prefix}persona maxime off\` to remove this server's access.`,
    ));
    return;
  }

  if (ownedPersona && await isDiscordApplicationOwner(message)) {
    const updated = updateAiPersonaGuildAccess(ownedPersona, guildId, true);
    await saveAiPersona(updated);
    await persistPersonaSession(selectPersonaSession(message.author.id, guildId, updated.id));
    await safeReply(message, localized(
      language,
      `✅ Maxime est autorisé dans ce serveur et activé pour toi. Tous les membres peuvent le choisir avec \`${prefix}persona list\` ou \`${prefix}persona maxime\`. Seuls tes souvenirs à toi restent dans ton espace privé.`,
      `✅ Maxime is enabled in this server and active for you. All members can choose it with \`${prefix}persona list\` or \`${prefix}persona maxime\`. Your memories remain in your private space.`,
    ));
    return;
  }

  const visiblePersonas = await listVisibleAiPersonas(guildId, message.author.id);
  const publicMatches = visiblePersonas.filter((persona) =>
    persona.visibility === "public" && persona.name.trim().toLowerCase() === "maxime");
  const visiblePersona = publicMatches.length === 1
    ? publicMatches[0]!
    : publicMatches.length > 1
      ? null
      : resolvePersona(visiblePersonas, "Maxime");
  if (visiblePersona) {
    if (normalizedMode && !["on", "enable", "activer", "autoriser"].includes(normalizedMode)) {
      await safeReply(message, localized(
        language,
        `Seul le propriétaire du bot peut gérer l’accès aux serveurs avec \`${prefix}persona maxime off\`.`,
        `Only the bot owner can manage server access with \`${prefix}persona maxime off\`.`,
      ));
      return;
    }
    await persistPersonaSession(selectPersonaSession(message.author.id, guildId, visiblePersona.id));
    const needsMemoryConsent = !hasPersonaLearningConsent(visiblePersona, message.author.id)
      || (message.author.id !== visiblePersona.ownerId
        && !hasMaximeCreatorContributionConsent(visiblePersona, message.author.id));
    await safeReply(message, localized(
      language,
      `✅ Maxime est activé pour toi. Tu peux lui parler sans mémoire. ${needsMemoryConsent ? `Pour autoriser sa mémoire privée et, si tu l’acceptes, contribuer à la fiche privée du créateur, lance \`${prefix}persona learn Maxime\`; le bot t’enverra le détail en privé, puis confirme dans ce serveur.` : ""}`,
      `✅ Maxime is active for you. You can chat without memory. ${needsMemoryConsent ? `To allow private memory and, if you agree, contribute to the creator's private profile, run \`${prefix}persona learn Maxime\`; the bot will DM the details, then confirm in this server.` : ""}`,
    ));
    return;
  }

  await safeReply(message, localized(
    language,
    `Maxime n’est pas encore accessible ici. Son créateur doit d’abord le créer, puis lancer \`${prefix}persona maxime\` dans ce serveur.`,
    `Maxime is not available here yet. Its creator must create it first, then run \`${prefix}persona maxime\` in this server.`,
  ));
}
