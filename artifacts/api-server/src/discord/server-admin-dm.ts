import {
  ChannelType,
  PermissionFlagsBits,
  TextChannel,
  type Client,
  type Guild,
  type GuildMember,
  type Message,
} from "discord.js";
import { DISCORD_OWNER_ID, isBotOwner } from "./owner.js";
import { handleScheduleCommand } from "./schedule.js";
import { handleWelcomeCommand } from "./welcome.js";

const DISCORD_ID = /^\d{17,20}$/u;

type ParsedNaturalAdminRequest = {
  guildName: string;
  args: string[];
};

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

function isGuildAdmin(member: GuildMember): boolean {
  return member.permissions.has(PermissionFlagsBits.Administrator)
    || member.permissions.has(PermissionFlagsBits.ManageGuild);
}

function toGuildMessage(message: Message, guild: Guild, member: GuildMember): Message {
  return {
    guildId: guild.id,
    guild,
    member,
    author: message.author,
    channel: message.channel,
    channelId: message.channelId,
    client: message.client,
    reply: message.reply.bind(message),
  } as unknown as Message;
}

async function findGuild(client: Client, reference: string): Promise<Guild | null> {
  if (DISCORD_ID.test(reference)) {
    return client.guilds.cache.get(reference)
      ?? await client.guilds.fetch(reference).catch(() => null);
  }
  const matches = client.guilds.cache.filter((guild) =>
    guild.name.localeCompare(reference, undefined, { sensitivity: "accent" }) === 0,
  );
  return matches.size === 1 ? matches.first()! : null;
}

async function authorizedGuild(
  client: Client,
  reference: string,
): Promise<{ guild: Guild; member: GuildMember } | { error: string }> {
  const guild = await findGuild(client, reference);
  if (!guild) {
    return { error: "Je ne trouve pas ce serveur parmi ceux auxquels ce bot a accès. Utilise `!server list` pour voir les serveurs disponibles." };
  }

  const member = await guild.members.fetch(DISCORD_OWNER_ID).catch(() => null);
  if (!member) return { error: "Ton compte n’est pas membre de ce serveur." };
  if (!isGuildAdmin(member)) {
    return { error: "🔒 Il faut être administrateur ou avoir **Gérer le serveur** dans ce serveur pour modifier ses réglages." };
  }
  return { guild, member };
}

export async function getManageableGuilds(client: Client): Promise<Guild[]> {
  const result: Guild[] = [];
  for (const guild of client.guilds.cache.values()) {
    const member = await guild.members.fetch(DISCORD_OWNER_ID).catch(() => null);
    if (member && isGuildAdmin(member)) result.push(guild);
  }
  return result;
}

async function listAdminGuilds(message: Message, client: Client): Promise<void> {
  const entries = (await getManageableGuilds(client))
    .map((guild) => `• **${guild.name}** — ID \`${guild.id}\``);
  await message.reply(entries.length
    ? `🏠 **Serveurs où tu peux gérer les réglages**\n${entries.join("\n")}\n\nUtilise l’ID du serveur avec \`!server <ID> ...\`.`
    : "Je n’ai trouvé aucun serveur où tu es administrateur et où ce bot est présent.");
}

async function listSendableChannels(guild: Guild, message: Message): Promise<void> {
  const botMember = await guild.members.fetchMe().catch(() => null);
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
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (!(channel instanceof TextChannel) || channel.guildId !== guild.id) {
    await message.reply("❌ Ce salon textuel n’appartient pas à ce serveur ou n’est pas accessible.");
    return false;
  }
  const botMember = await guild.members.fetchMe().catch(() => null);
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
  const authorization = await authorizedGuild(client, reference);
  if ("error" in authorization) {
    await message.reply(authorization.error);
    return;
  }

  const [group, ...rest] = args;
  if (group === "channels" || group === "salons") {
    await listSendableChannels(authorization.guild, message);
    return;
  }
  if (group === "welcome" || group === "bienvenue") {
    const action = rest[0]?.toLowerCase();
    if (action === "set" && !await validateTargetChannel(authorization.guild, rest, "welcome", message)) return;
    const routed = toGuildMessage(message, authorization.guild, authorization.member);
    await handleWelcomeCommand(routed, rest);
    return;
  }
  if (group === "schedule" || group === "sched" || group === "planning") {
    const action = rest[0]?.toLowerCase();
    if ((action === "set" || action === "daily") &&
      !await validateTargetChannel(authorization.guild, rest, "schedule", message)) return;
    const routed = toGuildMessage(message, authorization.guild, authorization.member);
    await handleScheduleCommand(routed, rest);
    return;
  }
  await message.reply(
    "❓ **Réglages serveur en DM**\n" +
    "`!server list` — voir les serveurs où tu es admin\n" +
    "`!server <ID> channels` — voir les salons accessibles\n" +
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
      "`!server list` — voir les serveurs où tu es admin\n" +
      "`!server <ID> channels` — voir les salons accessibles\n" +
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
