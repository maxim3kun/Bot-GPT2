import type { Message } from "discord.js";
import { claimOneTimeDiscordAction } from "../lib/db.js";
import { DISCORD_OWNER_ID } from "./owner.js";
import { getPrefix } from "./prefix-store.js";

const ACTION_ID = "las-nochas-welcome-apology-v1";
const TARGET_GUILD_NAME = "las nochas";
const TARGET_CHANNEL_NAME = "welcome";
const TARGET_MESSAGE_TEXT = "mais casse toi";

export const ONE_TIME_APOLOGY_TEXT =
  "Je suis désolé d’avoir insisté avec ces messages de consentement alors que tu ne souhaitais pas parler avec la persona. C’était inapproprié. Je ne te relancerai pas.";

function normalize(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("fr");
}

function channelName(channel: Message["channel"]): string | null {
  if ("name" in channel && typeof channel.name === "string") return channel.name;
  if ("parent" in channel && channel.parent && "name" in channel.parent && typeof channel.parent.name === "string") {
    return channel.parent.name;
  }
  return null;
}

export async function handleOneTimeApologyCommand(
  message: Message,
  claimAction: typeof claimOneTimeDiscordAction = claimOneTimeDiscordAction,
): Promise<void> {
  const fail = (text: string) => message.reply({ content: text, allowedMentions: { parse: [] } });

  if (message.author.id !== DISCORD_OWNER_ID) {
    await fail("❌ Cette commande est réservée au propriétaire du bot.");
    return;
  }
  if (!message.guild || normalize(message.guild.name) !== TARGET_GUILD_NAME) {
    await fail("❌ Cette commande ne fonctionne que dans le serveur Las Nochas.");
    return;
  }
  if (normalize(channelName(message.channel) ?? "") !== TARGET_CHANNEL_NAME) {
    await fail("❌ Réponds à la commande dans le salon #welcome.");
    return;
  }
  if (!message.reference?.messageId || message.reference.channelId !== message.channelId
    || message.reference.guildId !== message.guildId) {
    await fail(`❌ Réponds directement au message « mais casse toi » avec la commande \`${getPrefix(message.guildId)}ai apologize\`.`);
    return;
  }

  let target: Message;
  try {
    target = await message.fetchReference();
  } catch {
    await fail("⚠️ Je n’ai pas pu retrouver le message visé. Aucun message n’a été envoyé.");
    return;
  }

  if (target.author.bot || target.guildId !== message.guildId || target.channelId !== message.channelId
    || normalize(target.content) !== TARGET_MESSAGE_TEXT) {
    await fail("❌ Le message visé ne correspond pas au message attendu. Aucun message n’a été envoyé.");
    return;
  }

  const claim = await claimAction(ACTION_ID);
  if (claim === "already_claimed") {
    await fail("ℹ️ L’excuse a déjà été envoyée une fois. Je ne la republierai pas.");
    return;
  }
  if (claim !== "claimed") {
    await fail("⚠️ Je ne peux pas garantir une seule publication sans le stockage Railway disponible. Aucun message n’a été envoyé.");
    return;
  }

  try {
    await target.reply({
      content: ONE_TIME_APOLOGY_TEXT,
      allowedMentions: { parse: [] },
    });
  } catch {
    await fail("⚠️ L’envoi n’a pas pu être confirmé. Pour éviter un doublon, la commande ne peut pas être relancée.");
  }
}
