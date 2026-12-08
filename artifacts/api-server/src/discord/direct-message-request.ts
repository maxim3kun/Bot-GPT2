import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type Message,
} from "discord.js";
import { randomUUID } from "node:crypto";
import { logger } from "../lib/logger.js";
import type { UserLang } from "./user-lang-store.js";
import type { VoiceMessageIntent } from "./voice-action-intent.js";

const MAX_MESSAGE_LENGTH = 1_500;
const APPROVAL_TTL_MS = 2 * 60_000;
const REQUESTER_COOLDOWN_MS = 30_000;
const TARGET_COOLDOWN_MS = 10_000;
const MAX_PENDING_REQUESTS = 100;

export type DirectMessagePlan =
  | { kind: "send"; targetId: string; body: string }
  | { kind: "invalid"; reason: "one-target" | "empty" | "too-long" | "guild-only" | "bot-target" | "self-target" };

const pendingRequesters = new Set<string>();
const requesterCooldowns = new Map<string, number>();
const targetCooldowns = new Map<string, number>();

function localized(language: UserLang, french: string, english: string): string {
  return language === "fr" ? french : english;
}

function cleanMessageBody(value: string): string {
  return value
    .replace(/<@!?(\d+)>/g, "[mention]")
    .replace(/<@&\d+>/g, "[rôle]")
    .replace(/<#\d+>/g, "[salon]")
    .replace(/@everyone|@here/gi, "@[groupe]")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim();
}

function removeBotMention(content: string, botId: string): string {
  return content.replace(new RegExp(`<@!?${botId}>`, "g"), " ").trim();
}

function naturalRequestIntent(content: string, targetToken: string): boolean {
  const normalized = content
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase();
  const targetPosition = normalized.indexOf(targetToken);
  if (targetPosition < 0) return false;
  const beforeTarget = normalized.slice(0, targetPosition);
  return /\b(?:dis|envoie|ecris|contacte|message|demande)\b[\s\S]{0,100}$/.test(beforeTarget);
}

export function parseDirectMessagePlan(input: {
  content: string;
  mentionIds: string[];
  requesterId: string;
  botId: string;
  prefix: string;
  naturalRequestAllowed: boolean;
}): DirectMessagePlan | null {
  const commandPrefix = `${input.prefix}dm`;
  const isCommand = input.content === commandPrefix || input.content.startsWith(`${commandPrefix} `);
  const content = removeBotMention(input.content, input.botId);
  const mentionedIds = [...new Set(input.mentionIds.filter((id) => id !== input.requesterId && id !== input.botId))]
    .sort((left, right) => {
      const leftIndex = input.content.search(new RegExp(`<@!?${left}>`));
      const rightIndex = input.content.search(new RegExp(`<@!?${right}>`));
      return leftIndex - rightIndex;
    });
  const targetIds = isCommand ? mentionedIds.slice(0, 1) : mentionedIds;
  const targetToken = targetIds.length >= 1 ? `<@${targetIds[0]}>` : "";
  const isNaturalRequest = input.naturalRequestAllowed && targetToken
    ? naturalRequestIntent(content.replace(new RegExp(`<@!?${targetIds[0]}>`, "g"), targetToken), targetToken)
    : false;

  if (!isCommand && !isNaturalRequest) return null;
  if (!input.content.startsWith(`${input.prefix}dm`) && !isNaturalRequest) return null;
  if (targetIds.length !== 1 || (!isCommand && mentionedIds.length !== 1)) {
    return { kind: "invalid", reason: "one-target" };
  }

  const targetId = targetIds[0]!;
  if (targetId === input.requesterId) return { kind: "invalid", reason: "self-target" };

  let body: string;
  if (isCommand) {
    body = input.content.slice(commandPrefix.length).trim();
    body = body.replace(new RegExp(`<@!?${targetId}>`, "g"), "").trim();
  } else {
    const withoutBot = removeBotMention(input.content, input.botId);
    const targetMention = new RegExp(`<@!?${targetId}>`, "g");
    const mentionMatch = targetMention.exec(withoutBot);
    body = mentionMatch
      ? withoutBot.slice(mentionMatch.index + mentionMatch[0].length).trim()
      : "";
    body = body
      .replace(/^(?:[:,]\s*)/, "")
      .replace(/^que\s+/i, "")
      .replace(/^de\s+/i, "");
    if (/^(?:me|moi|te|toi|lui|leur|nous|vous)\b/i.test(body) || /^[a-zà-ÿ]+(?:er|ir|re)\b/i.test(body)) {
      body = `Tu peux ${body.replace(/[.!?]+$/g, "").trim()} ?`;
    }
  }

  body = cleanMessageBody(body);
  if (!body) return { kind: "invalid", reason: "empty" };
  if (body.length > MAX_MESSAGE_LENGTH) return { kind: "invalid", reason: "too-long" };
  return { kind: "send", targetId, body };
}

function pruneCooldowns(now = Date.now()): void {
  for (const [key, expiresAt] of requesterCooldowns) {
    if (expiresAt <= now) requesterCooldowns.delete(key);
  }
  for (const [key, expiresAt] of targetCooldowns) {
    if (expiresAt <= now) targetCooldowns.delete(key);
  }
}

export async function handleDirectMessageRequest(
  message: Message,
  prefix: string,
  botId: string,
  language: UserLang,
  authorizeSend?: () => Promise<boolean>,
): Promise<boolean> {
  const plan = parseDirectMessagePlan({
    content: message.content,
    mentionIds: [...message.mentions.users.keys()],
    requesterId: message.author.id,
    botId,
    prefix,
    naturalRequestAllowed: message.channel.isDMBased()
      || message.mentions.users.has(botId)
      || new RegExp(`<@!?${botId}>`).test(message.content),
  });
  if (!plan) return false;

  const answer = (content: string) => message.reply({ content, allowedMentions: { parse: [] } });
  if (plan.kind === "invalid") {
    const copy = {
      "one-target": localized(language, "Pour envoyer un MP, mentionne exactement une personne et écris le texte à transmettre.", "To send a DM, mention exactly one person and write the message to send."),
      empty: localized(language, "Ajoute le texte que tu veux lui faire parvenir.", "Add the text you want me to send."),
      "too-long": localized(language, `Le message doit faire ${MAX_MESSAGE_LENGTH} caractères maximum.`, `The message must be ${MAX_MESSAGE_LENGTH} characters or fewer.`),
      "guild-only": localized(language, "Cette fonction est disponible depuis un serveur, pour contacter un membre de ce serveur.", "This feature is available from a server and can contact a member of that server."),
      "bot-target": localized(language, "Je ne peux pas transmettre un MP à un bot.", "I can't forward a DM to a bot."),
      "self-target": localized(language, "Tu ne peux pas te demander un MP à toi-même.", "You can't request a DM to yourself."),
    }[plan.reason];
    await answer(copy);
    return true;
  }

  if (!message.guild || !message.member) {
    await answer(localized(language, "Cette fonction est disponible depuis un serveur, pour contacter un membre de ce serveur.", "This feature is available from a server and can contact a member of that server."));
    return true;
  }

  const target = await message.guild.members.fetch(plan.targetId).catch(() => null);
  if (!target) {
    await answer(localized(language, "La personne doit être membre du même serveur.", "The recipient must be a member of the same server."));
    return true;
  }
  if (target.user.bot) {
    await answer(localized(language, "Je ne peux pas transmettre un MP à un bot.", "I can't forward a DM to a bot."));
    return true;
  }

  pruneCooldowns();
  const requesterKey = `${message.guild.id}:${message.author.id}`;
  const targetKey = `${message.guild.id}:${plan.targetId}`;
  if (pendingRequesters.has(requesterKey)) {
    await answer(localized(language, "Tu as déjà un envoi en attente de confirmation. Termine-le avant d’en demander un autre.", "You already have a message waiting for confirmation. Finish it before requesting another."));
    return true;
  }
  if (requesterCooldowns.has(requesterKey)) {
    await answer(localized(language, "Attends quelques secondes avant de demander un autre envoi.", "Wait a few seconds before requesting another message."));
    return true;
  }
  if (targetCooldowns.has(targetKey)) {
    await answer(localized(language, "Un MP vient d’être envoyé à cette personne par le bot. Réessaie dans quelques secondes.", "The bot just sent this member a DM. Try again in a few seconds."));
    return true;
  }
  if (pendingRequesters.size >= MAX_PENDING_REQUESTS) {
    await answer(localized(language, "Trop de demandes sont en attente. Réessaie plus tard.", "Too many requests are waiting. Try again later."));
    return true;
  }

  const requesterKeyName = cleanMessageBody(message.member.displayName || message.author.username);
  const targetName = cleanMessageBody(target.displayName || target.user.username);
  const outgoing = localized(
    language,
    `Message transmis par MaximeGPT, à la demande de ${requesterKeyName} :\n\n${plan.body}`,
    `Message sent by MaximeGPT at ${requesterKeyName}'s request:\n\n${plan.body}`,
  );
  const requestId = randomUUID();
  const confirmId = `dmreq:send:${requestId}`;
  const cancelId = `dmreq:cancel:${requestId}`;
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(confirmId).setLabel(localized(language, "Envoyer le MP", "Send the DM")).setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(cancelId).setLabel(localized(language, "Annuler", "Cancel")).setStyle(ButtonStyle.Secondary),
  );

  pendingRequesters.add(requesterKey);
  let preview: Message;
  try {
    preview = await message.author.send({
      content: localized(
        language,
        `✉️ Aperçu du MP destiné à **${targetName}** :\n\n> ${plan.body.replace(/\n/g, "\n> ")}\n\nLe message sera envoyé par MaximeGPT avec ton nom, uniquement après ta confirmation. Ce bouton expire dans 2 minutes.`,
        `✉️ Preview of the DM to **${targetName}**:\n\n> ${plan.body.replace(/\n/g, "\n> ")}\n\nMaximeGPT will send it with your name only after you confirm. This button expires in 2 minutes.`,
      ),
      components: [row],
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    pendingRequesters.delete(requesterKey);
    logger.debug({ requesterId: message.author.id, error }, "Could not send direct-message preview to requester");
    await answer(localized(language, "Je n’ai pas pu t’envoyer l’aperçu en MP. Aucun message n’a été envoyé à l’autre personne.", "I couldn't send you the DM preview. Nothing was sent to the other person."));
    return true;
  }

  if (message.guild && message.channel.isTextBased() && message.channel.isSendable()) {
    await message.reply({
      content: localized(language, "Je t’ai envoyé l’aperçu en privé. Rien ne partira tant que tu n’auras pas cliqué sur **Envoyer le MP**.", "I sent you the preview privately. Nothing will be sent until you click **Send the DM**."),
      allowedMentions: { parse: [] },
    }).catch(() => null);
  }

  const collector = preview.createMessageComponentCollector({
    time: APPROVAL_TTL_MS,
    filter: (interaction) => interaction.user.id === message.author.id
      && (interaction.customId === confirmId || interaction.customId === cancelId),
    max: 1,
  });
  collector.on("collect", async (interaction) => {
    if (interaction.customId === cancelId) {
      await interaction.update({
        content: localized(language, "Envoi annulé. Aucun MP n’a été envoyé.", "Cancelled. No DM was sent."),
        components: [],
        allowedMentions: { parse: [] },
      }).catch(() => null);
      return;
    }

    const now = Date.now();
    pruneCooldowns(now);
    if (requesterCooldowns.has(requesterKey) || targetCooldowns.has(targetKey)) {
      await interaction.update({
        content: localized(language, "Un autre envoi vient d’être effectué. Celui-ci est annulé pour éviter les messages répétés.", "Another message was just sent. This one is cancelled to prevent repeated DMs."),
        components: [],
        allowedMentions: { parse: [] },
      }).catch(() => null);
      return;
    }
    if (authorizeSend && !await authorizeSend().catch(() => false)) {
      await interaction.update({
        content: localized(language, "Le consentement, les permissions ou le salon vocal ont changé. Aucun MP n’a été envoyé.", "Consent, permissions, or the voice channel changed. No DM was sent."),
        components: [],
        allowedMentions: { parse: [] },
      }).catch(() => null);
      return;
    }
    requesterCooldowns.set(requesterKey, now + REQUESTER_COOLDOWN_MS);
    targetCooldowns.set(targetKey, now + TARGET_COOLDOWN_MS);

    try {
      await target.user.send({ content: outgoing, allowedMentions: { parse: [] } });
      await interaction.update({
        content: localized(language, `✅ Le MP a été envoyé à **${targetName}**, avec ton nom.`, `✅ The DM was sent to **${targetName}**, with your name.`),
        components: [],
        allowedMentions: { parse: [] },
      }).catch(() => null);
    } catch (error) {
      targetCooldowns.delete(targetKey);
      logger.debug({ targetId: target.id, requesterId: message.author.id, error }, "Could not send requested direct message");
      await interaction.update({
        content: localized(language, "Discord a refusé le MP (la personne a peut-être fermé ses MP). Rien n’a été publié dans le serveur.", "Discord refused the DM (the member may have closed their DMs). Nothing was posted in the server."),
        components: [],
        allowedMentions: { parse: [] },
      }).catch(() => null);
    }
  });
  collector.on("end", async (collected) => {
    pendingRequesters.delete(requesterKey);
    if (collected.size === 0) {
      await preview.edit({
        content: localized(language, "La demande a expiré. Aucun message n’a été envoyé.", "The request expired. No message was sent."),
        components: [],
        allowedMentions: { parse: [] },
      }).catch(() => null);
    }
  });
  return true;
}

function normalizedMemberName(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase().trim();
}

/**
 * Spoken recipients must resolve to one exact visible member before reusing the
 * existing private preview and one-click send confirmation flow.
 */
export async function handleVoiceDirectMessageRequest(
  message: Message,
  intent: Extract<VoiceMessageIntent, { kind: "member-dm" }>,
  prefix: string,
  botId: string,
  language: UserLang,
  authorizeSend?: () => Promise<boolean>,
): Promise<boolean> {
  if (!message.guild || !message.member) {
    await message.reply({
      content: localized(language, "Un MP à un autre membre doit être demandé depuis son serveur.", "A DM to another member must be requested from their server."),
      allowedMentions: { parse: [] },
    });
    return true;
  }
  const name = normalizedMemberName(intent.targetName);
  if (!name || name.length > 80) {
    await message.reply({
      content: localized(language, "Précise un seul nom Discord.", "Specify one Discord name."),
      allowedMentions: { parse: [] },
    });
    return true;
  }

  let candidates = [...message.guild.members.cache.values()];
  if (!candidates.some(member => [member.displayName, member.user.username, member.user.globalName]
    .some(value => value && normalizedMemberName(value) === name))) {
    const searched = await message.guild.members.search({ query: intent.targetName.slice(0, 80), limit: 10 }).catch(() => null);
    if (searched) candidates = [...searched.values()];
  }
  const exact = candidates.filter(member => !member.user.bot
    && member.id !== message.author.id
    && [member.displayName, member.user.username, member.user.globalName]
      .some(value => value && normalizedMemberName(value) === name));
  if (exact.length !== 1) {
    await message.reply({
      content: exact.length > 1
        ? localized(language, "Plusieurs membres ont ce nom. Précise leur nom Discord exact pour éviter un mauvais envoi.", "Several members have that name. Give the exact Discord name to avoid sending it to the wrong person.")
        : localized(language, "Je ne trouve pas ce membre avec ce nom exact dans le serveur.", "I can't find a member with that exact name in this server."),
      allowedMentions: { parse: [] },
    });
    return true;
  }

  const recipient = exact[0]!;
  const commandMessage = new Proxy(message, {
    get(target, property, receiver) {
      if (property === "content") return `${prefix}dm <@${recipient.id}> ${intent.content}`;
      if (property === "mentions") {
        const mentions = Reflect.get(target, property, receiver) as unknown as Record<string, unknown>;
        return new Proxy(mentions, {
          get(mentionTarget, mentionProperty, mentionReceiver) {
            if (mentionProperty === "users") return new Map([[recipient.id, recipient.user]]);
            return Reflect.get(mentionTarget, mentionProperty, mentionReceiver);
          },
        });
      }
      return Reflect.get(target, property, receiver);
    },
  });
  return handleDirectMessageRequest(commandMessage, prefix, botId, language, authorizeSend);
}
