import {
  ChannelType,
  PermissionFlagsBits,
  TextChannel,
  type Client,
  type Guild,
  type Message,
} from "discord.js";
import { isBotOwner } from "./owner.js";
import { handleScheduleCommand } from "./schedule.js";
import { handleWelcomeCommand } from "./welcome.js";
import { getLang, setLang } from "./lang-store.js";
import { getPrefix, resetPrefix, setPrefix } from "./prefix-store.js";
import { getAdminChannelId, setAdminChannel } from "./command-suggest.js";
import { getVoicePickerChannels, setVoicePickerChannels } from "./voice-picker-channels.js";
import { getUserLang, isValidUserLang, USER_LANG_LABELS } from "./user-lang-store.js";
import { COLLECTIVE_MEMORY_USER_ID, conversationMemoryRepository, setConversationMemory } from "./ai-conversation-store.js";
import { requireConsent } from "./ai-consent.js";

const DISCORD_ID = /^\d{17,20}$/u;

type ParsedNaturalAdminRequest = {
  guildName: string;
  args: string[];
};

type BotGuildSummary = Pick<Guild, "id" | "name">;

export function parseNaturalServerAdminRequest(text: string): ParsedNaturalAdminRequest | null {
  const match = /^sur le serveur\s+(.+?),\s*(.+)$/iu.exec(text.trim());
  if (!match) return null;

  const guildName = match[1]!.trim().replace(/^["“]|["”]$/gu, "");
  const request = match[2]!.trim();
  if (!guildName || !request) return null;

  if (/^(?:affiche|montre|vérifie)\s+(?:la\s+)?(?:configuration|le statut|les réglages)\s+(?:de\s+)?bienvenue$/iu.test(request)) {
    return { guildName, args: ["welcome", "status"] };
  }
  if (/^(?:réinitialise|remets par défaut)\s+(?:le\s+)?message de bienvenue$/iu.test(request)) {
    return { guildName, args: ["welcome", "clear"] };
  }
  const welcomeChannel = /^(?:définis|règle)\s+(?:le\s+)?salon de bienvenue\s+(?:sur|à|:)\s*(?:<#|#)?(\d{17,20})>?$/iu.exec(request);
  if (welcomeChannel) return { guildName, args: ["welcome", "set", `<#${welcomeChannel[1]}>`] };

  const welcomeMessage = /^(?:définis|règle)\s+(?:le\s+)?message de bienvenue\s+(?:à|:)\s*([\s\S]+)$/iu.exec(request);
  if (welcomeMessage?.[1]?.trim()) return { guildName, args: ["welcome", "msg", welcomeMessage[1].trim()] };
  if (/^(?:liste|affiche|montre)\s+(?:les\s+)?messages planifiés$/iu.test(request)) {
    return { guildName, args: ["schedule", "list"] };
  }

  const schedule = /^planifie\s+un message(?:(\s+quotidien|\s+tous les jours))?\s+à\s+(\d{1,2}:\d{2})\s+dans\s+(?:le salon\s+)?(?:<#|#)?(\d{17,20})>?\s*:\s*([\s\S]+)$/iu.exec(request);
  if (schedule?.[2] && schedule[3] && schedule[4]?.trim()) {
    return {
      guildName,
      args: ["schedule", schedule[1] ? "daily" : "set", schedule[2], `<#${schedule[3]}>`, schedule[4].trim()],
    };
  }

  return null;
}

function toGuildMessage(message: Message, guild: Guild): Message {
  return {
    guildId: guild.id,
    guild,
    author: message.author,
    channel: message.channel,
    channelId: message.channelId,
    client: message.client,
    reply: message.reply.bind(message),
  } as unknown as Message;
}

export async function getBotGuilds(client: Client): Promise<BotGuildSummary[]> {
  return [...client.guilds.cache.values()].map(({ id, name }) => ({ id, name }));
}

async function findGuild(client: Client, reference: string): Promise<Guild | null> {
  if (DISCORD_ID.test(reference)) {
    return await client.guilds.fetch({ guild: reference, force: true }).catch(() => null);
  }
  const matches = client.guilds.cache.filter((guild) =>
    guild.name.localeCompare(reference, undefined, { sensitivity: "accent" }) === 0,
  );
  if (matches.size !== 1) return null;
  const refreshed = await client.guilds.fetch({ guild: matches.first()!.id, force: true }).catch(() => null);
  return refreshed?.name.localeCompare(reference, undefined, { sensitivity: "accent" }) === 0
    ? refreshed
    : null;
}

async function authorizedGuild(
  client: Client,
  reference: string,
  actorId: string,
): Promise<{ guild: Guild } | { error: string }> {
  if (!isBotOwner(actorId)) {
    return { error: "🔒 Cette commande privée est réservée au propriétaire du bot." };
  }

  let guild: Guild | null;
  try {
    guild = await findGuild(client, reference);
  } catch {
    return { error: "⚠️ Je n’arrive pas à actualiser l’accès aux serveurs du bot. Aucune action n’a été effectuée." };
  }
  if (!guild) {
    return { error: "Je ne trouve pas ce serveur parmi ceux auxquels ce bot a accès. Utilise `!server list` pour voir les serveurs disponibles." };
  }

  const botMember = await guild.members.fetchMe({ force: true }).catch(() => null);
  if (!botMember) {
    return { error: "🔒 Je ne suis plus membre de ce serveur ou je n’arrive pas à vérifier mes permissions." };
  }
  return { guild };
}

async function listAdminGuilds(message: Message, client: Client): Promise<void> {
  const guilds = await getBotGuilds(client);
  if (!guilds.length) {
    await message.reply("Aucun serveur accessible actuellement pour ce bot.");
    return;
  }

  const header = "🏠 **Serveurs où le bot est présent**";
  const chunks: string[] = [];
  let current = `${header}\n`;
  for (const guild of guilds) {
    const line = `• **${guild.name}** — ID \`${guild.id}\`\n`;
    if (current.length + line.length > 1800 && current !== `${header}\n`) {
      chunks.push(current.trimEnd());
      current = `${header} (suite)\n`;
    }
    current += line;
  }
  chunks.push(`${current.trimEnd()}\n\nUtilise l’ID avec \`!server <ID> ...\`.`);
  for (const chunk of chunks) {
    await message.reply({ content: chunk, allowedMentions: { parse: [] } });
  }
}

async function listSendableChannels(guild: Guild, message: Message): Promise<void> {
  const botMember = await guild.members.fetchMe({ force: true }).catch(() => null);
  if (!botMember) {
    await message.reply("⚠️ Je n’arrive pas à vérifier mes permissions dans ce serveur.");
    return;
  }
  const channels = await guild.channels.fetch().catch(() => null);
  if (!channels) {
    await message.reply("⚠️ Je n’arrive pas à charger les salons de ce serveur.");
    return;
  }
  const rows = channels
    .filter((channel): channel is TextChannel => channel instanceof TextChannel)
    .filter((channel) => channel.permissionsFor(botMember)?.has(PermissionFlagsBits.SendMessages))
    .map((channel) => `• #${channel.name} — ID \`${channel.id}\``)
    .slice(0, 35);
  await message.reply(rows.length
    ? `📋 **Salons textuels où je peux écrire sur ${guild.name}**\n${rows.join("\n")}`
    : "Je n’ai trouvé aucun salon textuel où je peux écrire.");
}

async function validateTargetChannel(
  guild: Guild,
  args: string[],
  kind: "welcome" | "schedule",
  message: Message,
): Promise<boolean> {
  const channelToken = kind === "welcome" ? args[1] : args[2];
  const channelId = channelToken?.replace(/[<#>]/gu, "");
  if (!channelId || !DISCORD_ID.test(channelId)) {
    await message.reply("❓ Utilise l’ID d’un salon indiqué par `!server <ID serveur> channels`.");
    return false;
  }
  const channel = await guild.channels.fetch(channelId, { force: true }).catch(() => null);
  if (!(channel instanceof TextChannel) || channel.guildId !== guild.id) {
    await message.reply("❌ Ce salon textuel n’appartient pas à ce serveur ou n’est pas accessible.");
    return false;
  }
  const botMember = await guild.members.fetchMe({ force: true }).catch(() => null);
  if (!botMember || !channel.permissionsFor(botMember)?.has(PermissionFlagsBits.SendMessages)) {
    await message.reply("🔒 Je n’ai pas la permission d’écrire dans ce salon.");
    return false;
  }
  if (kind === "welcome" && !channel.permissionsFor(botMember)?.has(PermissionFlagsBits.EmbedLinks)) {
    await message.reply("🔒 Pour le message de bienvenue par défaut, je dois aussi pouvoir intégrer des liens dans ce salon.");
    return false;
  }
  return true;
}

async function executeForGuild(message: Message, client: Client, reference: string, args: string[]): Promise<void> {
  const authorization = await authorizedGuild(client, reference, message.author.id);
  if ("error" in authorization) {
    await message.reply(authorization.error);
    return;
  }

  const [group, ...rest] = args;
  if (group === "channels" || group === "salons") {
    await listSendableChannels(authorization.guild, message);
    return;
  }
  if (group === "language" || group === "langue") {
    const choice = rest[0]?.toLowerCase();
    if (!choice || choice === "status" || choice === "statut") {
      const current = getLang(authorization.guild.id);
      await message.reply(`🌐 Langue du serveur : **${USER_LANG_LABELS[current]}**\nLes préférences personnelles des membres restent prioritaires.`);
      return;
    }
    if (!isValidUserLang(choice)) {
      await message.reply("❓ Choisis une langue prise en charge : `en`, `fr`, `es`, `de`, `pt`, `it`, `ja`, `nl`, `ru`, `pl` ou `tr`.");
      return;
    }
    const saved = await setLang(authorization.guild.id, choice);
    await message.reply(saved
      ? `✅ Langue du serveur réglée sur **${USER_LANG_LABELS[choice]}**. Les préférences personnelles restent prioritaires.`
      : "⚠️ La langue du serveur n’a pas pu être enregistrée. Aucun changement n’est confirmé.");
    return;
  }
  if (group === "prefix" || group === "préfixe") {
    const choice = rest[0];
    if (!choice || choice.toLowerCase() === "status" || choice.toLowerCase() === "statut") {
      await message.reply(`📌 Préfixe actuel : \`${getPrefix(authorization.guild.id)}\`.`);
      return;
    }
    if (choice.toLowerCase() === "reset" || choice.toLowerCase() === "réinitialiser") {
      const saved = await resetPrefix(authorization.guild.id);
      await message.reply(saved
        ? "✅ Préfixe réinitialisé sur `!`."
        : "⚠️ La réinitialisation du préfixe n’a pas pu être enregistrée.");
      return;
    }
    if (choice.length > 3 || /\s/u.test(choice)) {
      await message.reply("❌ Le préfixe doit contenir de 1 à 3 caractères, sans espace.");
      return;
    }
    const saved = await setPrefix(authorization.guild.id, choice);
    await message.reply(saved
      ? `✅ Préfixe du serveur réglé sur \`${choice}\`.`
      : "⚠️ Le préfixe n’a pas pu être enregistré. Aucun changement n’est confirmé.");
    return;
  }
  if (group === "voicechannels" || group === "salonsvocaux") {
    const action = rest[0]?.toLowerCase();
    if (action === "reset" || action === "réinitialiser") {
      const saved = await setVoicePickerChannels(authorization.guild.id, []);
      await message.reply(saved
        ? "✅ Sélecteur vocal réinitialisé : les deux premiers salons vocaux seront proposés."
        : "⚠️ Le sélecteur vocal n’a pas pu être réinitialisé.");
      return;
    }
    const channelIds = rest.slice(action === "set" || action === "définir" ? 1 : 0)
      .map((value) => value.replace(/[<#>]/gu, ""))
      .filter((value) => DISCORD_ID.test(value));
    if (!channelIds.length || channelIds.length > 2) {
      const current = await getVoicePickerChannels(authorization.guild.id);
      await message.reply(
        `${current.length ? `Salons configurés : ${current.map((id) => `<#${id}>`).join(", ")}` : "Configuration actuelle : les deux premiers salons vocaux du serveur."}\n` +
        "Choisis un ou deux salons vocaux dans le panneau propriétaire, ou utilise `!server <ID> voicechannels reset`.",
      );
      return;
    }
    const [channels, botMember] = await Promise.all([
      Promise.all(channelIds.map((id) => authorization.guild.channels.fetch(id, { force: true }).catch(() => null))),
      authorization.guild.members.fetchMe({ force: true }).catch(() => null),
    ]);
    if (!botMember || channels.some((channel) =>
      !channel ||
      channel.type !== ChannelType.GuildVoice ||
      channel.guildId !== authorization.guild.id ||
      !channel.permissionsFor(botMember)?.has(PermissionFlagsBits.ViewChannel),
    )) {
      await message.reply("❌ Chaque choix doit être un salon vocal accessible de ce serveur.");
      return;
    }
    const saved = await setVoicePickerChannels(authorization.guild.id, channelIds);
    await message.reply(saved
      ? `✅ Salons proposés dans le sélecteur vocal : ${channelIds.map((id) => `<#${id}>`).join(", ")}.`
      : "⚠️ Les salons du sélecteur vocal n’ont pas pu être enregistrés.");
    return;
  }
  if (group === "admin-channel" || group === "salon-admin") {
    const action = rest[0]?.toLowerCase();
    if (!action || action === "status" || action === "statut") {
      const current = getAdminChannelId(authorization.guild.id);
      await message.reply(current
        ? `📢 Salon d’alertes administratives : <#${current}>.`
        : "📢 Aucun salon d’alertes dédié; les alertes utilisent le comportement par défaut.");
      return;
    }
    if (action === "reset" || action === "réinitialiser") {
      const saved = await setAdminChannel(authorization.guild.id, null);
      await message.reply(saved
        ? "✅ Salon d’alertes dédié retiré."
        : "⚠️ Le retrait du salon d’alertes n’a pas pu être enregistré.");
      return;
    }
    const channelId = rest[1]?.replace(/[<#>]/gu, "") ?? "";
    const channel = DISCORD_ID.test(channelId)
      ? await authorization.guild.channels.fetch(channelId, { force: true }).catch(() => null)
      : null;
    const botMember = await authorization.guild.members.fetchMe({ force: true }).catch(() => null);
    if (!(channel instanceof TextChannel) || channel.guildId !== authorization.guild.id ||
      !botMember || !channel.permissionsFor(botMember)?.has(PermissionFlagsBits.SendMessages)) {
      await message.reply("🔒 Choisis un salon textuel de ce serveur où le bot peut envoyer des messages.");
      return;
    }
    const saved = await setAdminChannel(authorization.guild.id, channel.id);
    await message.reply(saved
      ? `✅ Salon d’alertes administratives réglé sur <#${channel.id}>.`
      : "⚠️ Le salon d’alertes n’a pas pu être enregistré.");
    return;
  }
  if (group === "memory" || group === "memoire" || group === "mémoire") {
    const action = rest[0]?.toLowerCase();
    const choice = action === "auto" ? rest[1]?.toLowerCase() : action;
    if (!choice || ["status", "statut", "show", "afficher"].includes(choice)) {
      try {
        const memory = await conversationMemoryRepository.read(
          authorization.guild.id,
          COLLECTIVE_MEMORY_USER_ID,
        );
        await message.reply(
          `🧠 Mémoire collective de **${authorization.guild.name}** : ${memory?.enabled ? "activée" : "désactivée"} pour tout le serveur.\n` +
          "Elle crée des résumés chiffrés à partir des messages publics qui mentionnent le bot; les messages exacts ne sont pas conservés et l’activation ne relit pas l’historique passé.",
        );
      } catch {
        await message.reply("⚠️ Je ne peux pas lire l’état de la mémoire collective. Aucun réglage n’a été modifié.");
      }
      return;
    }
    if (!["on", "off", "activer", "désactiver", "desactiver"].includes(choice)) {
      await message.reply("Utilise `!server <ID> memory status` ou `!server <ID> memory auto on|off`.");
      return;
    }
    const enabled = choice === "on" || choice === "activer";
    if (enabled && !await requireConsent(message, getUserLang(message.author.id))) return;
    try {
      await setConversationMemory(authorization.guild.id, COLLECTIVE_MEMORY_USER_ID, enabled);
      await message.reply(enabled
        ? `✅ Mémoire collective activée pour tout le serveur **${authorization.guild.name}**. Les résumés chiffrés ne sont produits qu’à partir des futurs messages publics qui mentionnent le bot; aucun historique passé ni message exact n’est conservé.`
        : `✅ Mémoire collective désactivée pour **${authorization.guild.name}**; les notes partagées et marqueurs associés ont été effacés.`);
    } catch {
      await message.reply("⚠️ Modification impossible : MongoDB et le chiffrement doivent être disponibles. Aucun changement n’est confirmé.");
    }
    return;
  }
  if (group === "welcome" || group === "bienvenue") {
    const action = rest[0]?.toLowerCase();
    if (action === "set" && !await validateTargetChannel(authorization.guild, rest, "welcome", message)) return;
    const routed = toGuildMessage(message, authorization.guild);
    await handleWelcomeCommand(routed, rest, {
      actorId: message.author.id,
      guildId: authorization.guild.id,
    });
    return;
  }
  if (group === "schedule" || group === "sched" || group === "planning") {
    const action = rest[0]?.toLowerCase();
    if ((action === "set" || action === "daily") &&
      !await validateTargetChannel(authorization.guild, rest, "schedule", message)) return;
    const routed = toGuildMessage(message, authorization.guild);
    await handleScheduleCommand(routed, rest, {
      actorId: message.author.id,
      guildId: authorization.guild.id,
    });
    return;
  }
  await message.reply(
    "❓ **Réglages serveur en DM**\n" +
    "`!server list` — voir les serveurs où le bot est présent\n" +
    "`!server <ID> channels` — voir les salons accessibles\n" +
    "`!server <ID> language <code>` — définir la langue par défaut\n" +
    "`!server <ID> prefix <préfixe|reset>` — changer le préfixe\n" +
    "`!server <ID> voicechannels <ID1> [ID2]|reset` — régler le sélecteur vocal\n" +
    "`!server <ID> admin-channel <ID|reset>` — régler le salon d’alertes admin\n" +
    "`!server <ID> memory status|auto on|off` — gérer les notes collectives du serveur\n" +
    "`!server <ID> welcome status|set #ID|msg texte|clear`\n" +
    "`!server <ID> schedule list|set HH:MM #ID texte|daily HH:MM #ID texte|cancel ID`\n" +
    "Ou en langage naturel : « Sur le serveur Las Nochas, affiche la configuration de bienvenue ».",
  );
}

export async function handleServerAdminDmCommand(message: Message, client: Client, args: string[]): Promise<boolean> {
  if (message.channel.type !== ChannelType.DM) {
    await message.reply("🔒 Cette commande de réglages serveur doit être utilisée en message privé.");
    return true;
  }
  if (!isBotOwner(message.author.id)) {
    await message.reply("🔒 Cette commande privée est réservée au propriétaire du bot.");
    return true;
  }

  const [first, ...rest] = args;
  if (!first || first === "help" || first === "aide") {
    await message.reply(
      "❓ **Réglages serveur en DM**\n" +
      "`!server list` — voir les serveurs où le bot est présent\n" +
      "`!server <ID> channels` — voir les salons accessibles\n" +
      "`!server <ID> language <code>` — définir la langue par défaut\n" +
      "`!server <ID> prefix <préfixe|reset>` — changer le préfixe\n" +
      "`!server <ID> voicechannels <ID1> [ID2]|reset` — régler le sélecteur vocal\n" +
      "`!server <ID> admin-channel <ID|reset>` — régler le salon d’alertes admin\n" +
      "`!server <ID> memory status|auto on|off` — gérer les notes collectives du serveur\n" +
      "`!server <ID> welcome status|set #ID|msg texte|clear`\n" +
      "`!server <ID> schedule list|set HH:MM #ID texte|daily HH:MM #ID texte|cancel ID`\n" +
      "Ou en langage naturel : « Sur le serveur Las Nochas, affiche la configuration de bienvenue ».",
    );
    return true;
  }
  if (first === "list" || first === "liste") {
    await listAdminGuilds(message, client);
    return true;
  }
  await executeForGuild(message, client, first, rest);
  return true;
}

export async function handleNaturalServerAdminRequest(message: Message, client: Client, text: string): Promise<boolean> {
  if (message.channel.type !== ChannelType.DM || !isBotOwner(message.author.id)) return false;
  const parsed = parseNaturalServerAdminRequest(text);
  if (!parsed) return false;
  await executeForGuild(message, client, parsed.guildName, parsed.args);
  return true;
}
