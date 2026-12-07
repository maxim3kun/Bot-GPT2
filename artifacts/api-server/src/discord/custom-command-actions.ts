import { randomUUID } from "node:crypto";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  PermissionFlagsBits,
  type GuildMember,
  type Message,
  type PermissionResolvable,
} from "discord.js";
import type OpenAI from "openai";
import type { CustomCommandAction } from "./custom-command-policy.js";
import type { Language } from "./responses.js";

type ConfirmationResult = { ok: true; message: string } | { ok: false; message: string };
type PermissionResult =
  | { ok: true; send: (content: string) => Promise<unknown> }
  | { ok: false; message: string };

interface SendableTextChannel {
  id: string;
  isThread(): boolean;
  permissionsFor(member: GuildMember): { has: (permissions: PermissionResolvable) => boolean } | null;
  send(payload: { content: string; allowedMentions: { parse: [] } }): Promise<unknown>;
}

function asSendableTextChannel(value: unknown): SendableTextChannel | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  return typeof candidate["send"] === "function" &&
    typeof candidate["permissionsFor"] === "function" &&
    typeof candidate["isThread"] === "function"
    ? value as SendableTextChannel
    : null;
}

async function authorizeAnnouncement(message: Message): Promise<PermissionResult> {
  const guild = message.guild;
  if (!guild || !message.guildId) {
    return { ok: false, message: "🔒 Cette action est disponible uniquement dans un serveur." };
  }
  try {
    const [member, botMember, fetchedChannel] = await Promise.all([
      guild.members.fetch({ user: message.author.id, force: true }),
      guild.members.fetchMe({ force: true }),
      guild.channels.fetch(message.channelId, { force: true }),
    ]);
    const channel = asSendableTextChannel(fetchedChannel);
    if (!member || !botMember || !channel || channel.id !== message.channelId) {
      return { ok: false, message: "⚠️ Je n’ai pas pu vérifier le salon et ses permissions. Aucun message n’a été envoyé." };
    }
    if (!member.permissions.has(PermissionFlagsBits.ManageGuild)) {
      return { ok: false, message: "🔒 Seuls les administrateurs du serveur peuvent utiliser cette annonce." };
    }
    const sendPermission = channel.isThread()
      ? PermissionFlagsBits.SendMessagesInThreads
      : PermissionFlagsBits.SendMessages;
    const requiredPermissions = [PermissionFlagsBits.ViewChannel, sendPermission];
    if (!channel.permissionsFor(member)?.has(requiredPermissions)) {
      return { ok: false, message: "🔒 Tu n’as pas accès à ce salon pour publier cette annonce." };
    }
    if (!channel.permissionsFor(botMember)?.has(requiredPermissions)) {
      return { ok: false, message: "⚠️ Je n’ai pas la permission d’écrire dans ce salon." };
    }
    return {
      ok: true,
      send: (content) => channel.send({ content, allowedMentions: { parse: [] } }),
    };
  } catch {
    return { ok: false, message: "⚠️ Je n’ai pas pu vérifier les permissions. Aucun message n’a été envoyé." };
  }
}

export async function requestCustomCommandConfirmation(
  message: Message,
  prompt: string,
  onConfirm: () => Promise<ConfirmationResult>,
): Promise<void> {
  const nonce = randomUUID();
  const confirmId = `custom-command:${nonce}:confirm`;
  const cancelId = `custom-command:${nonce}:cancel`;
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(confirmId).setLabel("Confirmer").setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(cancelId).setLabel("Annuler").setStyle(ButtonStyle.Secondary),
  );
  const preview = await message.reply({
    content: prompt,
    components: [row],
    allowedMentions: { parse: [] },
  });
  const collector = preview.createMessageComponentCollector({ time: 120_000 });
  let consumed = false;

  collector.on("collect", async (interaction) => {
    if (interaction.user.id !== message.author.id ||
      interaction.guildId !== message.guildId ||
      interaction.channelId !== message.channelId) {
      await interaction.reply({
        content: "🔒 Cette confirmation appartient à la personne qui a demandé l’action.",
        ephemeral: true,
      }).catch(() => undefined);
      return;
    }
    if (consumed) {
      await interaction.reply({ content: "Cette confirmation a déjà été traitée.", ephemeral: true }).catch(() => undefined);
      return;
    }
    if (interaction.customId !== confirmId && interaction.customId !== cancelId) return;
    consumed = true;
    collector.stop("handled");

    if (interaction.customId === cancelId) {
      await interaction.update({ content: "Action annulée. Aucun changement n’a été effectué.", components: [] });
      return;
    }

    await interaction.deferUpdate();
    try {
      const result = await onConfirm();
      await preview.edit({ content: result.message, components: [] });
    } catch {
      await preview.edit({
        content: "⚠️ Je n’ai pas pu confirmer l’action. Aucun succès n’est annoncé.",
        components: [],
      }).catch(() => undefined);
    }
  });
  collector.once("end", (_collected, reason) => {
    if (reason === "time" && !consumed) {
      void preview.edit({ content: "⌛ La confirmation a expiré. Aucun changement n’a été effectué.", components: [] })
        .catch(() => undefined);
    }
  });
}

function toAiAction(action: Extract<CustomCommandAction, { kind: "game" }>) {
  if (action.game === "minesweeper") return { name: "start_minesweeper" as const, difficulty: action.difficulty };
  if (action.game === "connect4") return { name: "start_connect4" as const };
  return { name: "start_guess_number" as const };
}

export async function runCustomCommandAction(
  message: Message,
  action: CustomCommandAction,
  openai: OpenAI | null,
  language: Language,
  isStillEnabled: () => Promise<boolean>,
): Promise<void> {
  if (action.kind === "game") {
    const { dispatchAiCommand } = await import("./ai-command-dispatch.js");
    await dispatchAiCommand(message, toAiAction(action), language, openai);
    return;
  }

  const initial = await authorizeAnnouncement(message);
  if (!initial.ok) {
    await message.reply(initial.message);
    return;
  }
  await requestCustomCommandConfirmation(
    message,
    `⚠️ **Aperçu de l’annonce**\n\n${action.content}\n\nElle sera publiée uniquement dans ce salon. Seul·e un membre ayant « Gérer le serveur » peut confirmer.`,
    async () => {
      if (!await isStillEnabled()) {
        return { ok: false, message: "La commande a été modifiée ou désactivée. Aucune annonce n’a été envoyée." };
      }
      const access = await authorizeAnnouncement(message);
      if (!access.ok) return access;
      await access.send(action.content);
      return { ok: true, message: "✅ L’annonce a été publiée dans ce salon." };
    },
  );
}
