import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  escapeMarkdown,
  PermissionFlagsBits,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type GuildMember,
  type Message,
  type PermissionsBitField,
} from "discord.js";
import type { Collection } from "mongodb";
import { logger } from "../lib/logger.js";
import { getEffectiveLanguage } from "./effective-language.js";
import { addBotSectionBrand, BOT_EMBED_COLORS, safeEmbedName } from "./bot-visual-style.js";
import {
  CasinoStorageUnavailableError,
  InsufficientCoinsError,
  casinoWallet,
} from "./casino-store.js";
import {
  settleCasinoShopPurchase,
} from "./casino-shop-logic.js";
import {
  guildsCol,
  isMongoConnected,
  type GuildDoc,
} from "../lib/db.js";

export const CASINO_NICKNAME_PRICE = 20_000;
export const CASINO_NICKNAME_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;
export const CASINO_NICKNAME_PENDING_TTL_MS = 5 * 60 * 1000;

export interface CasinoNicknamePendingPurchase {
  attemptId: string;
  userId: string;
  nickname: string;
  previousNickname: string | null;
  price: number;
  status: "processing" | "refund_pending";
  createdAt: Date;
}

type GuildStateCollection = Pick<Collection<GuildDoc>, "findOne" | "updateOne">;
type NicknamePurchaseState = "pending" | "refund_pending" | "owned" | "rejected";

export type CasinoNicknameReservationResult =
  | { status: "reserved" }
  | { status: "disabled" }
  | { status: "busy" }
  | { status: "cooldown"; retryAt: Date };

export function validateCasinoNickname(input: string):
  | { valid: true; nickname: string }
  | { valid: false; reason: "empty" | "too_long" | "mention" | "control" } {
  const nickname = input.trim();
  if (!nickname) return { valid: false, reason: "empty" };
  if (nickname.includes("@") || /<[@#]/.test(nickname)) return { valid: false, reason: "mention" };
  if (/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(nickname)) {
    return { valid: false, reason: "control" };
  }
  if (nickname.length > 32) return { valid: false, reason: "too_long" };
  return { valid: true, nickname };
}

export function nicknameCooldownEndsAt(
  lastChangedAt: Date | null | undefined,
  cooldownMs = CASINO_NICKNAME_COOLDOWN_MS,
): Date | null {
  return lastChangedAt ? new Date(lastChangedAt.getTime() + cooldownMs) : null;
}

export function botCanChangeOwnNickname(member: Pick<GuildMember, "permissions">): boolean {
  return member.permissions.has(PermissionFlagsBits.ChangeNickname);
}

export function canManageCasinoNicknameShop(
  permissions: Pick<PermissionsBitField, "has"> | null | undefined,
): boolean {
  return permissions?.has(PermissionFlagsBits.ManageGuild) ?? false;
}

export function createCasinoNicknameStateService(
  getCollection: () => GuildStateCollection | null,
  isReady: () => boolean,
  now: () => Date = () => new Date(),
) {
  function requireCollection(): GuildStateCollection {
    const collection = getCollection();
    if (!isReady() || !collection) throw new CasinoStorageUnavailableError();
    return collection;
  }

  return {
    async get(guildId: string): Promise<GuildDoc | null> {
      return requireCollection().findOne({ _id: guildId });
    },

    async setEnabled(guildId: string, enabled: boolean): Promise<void> {
      await requireCollection().updateOne(
        { _id: guildId },
        { $set: { casinoNicknameEnabled: enabled, updatedAt: now() } },
        { upsert: true },
      );
    },

    async reserve(
      guildId: string,
      pending: CasinoNicknamePendingPurchase,
    ): Promise<CasinoNicknameReservationResult> {
      const collection = requireCollection();
      const cutoff = new Date(pending.createdAt.getTime() - CASINO_NICKNAME_COOLDOWN_MS);
      const result = await collection.updateOne(
        {
          _id: guildId,
          casinoNicknameEnabled: true,
          casinoNicknamePending: { $exists: false },
          $or: [
            { casinoNicknameLastChangedAt: { $exists: false } },
            { casinoNicknameLastChangedAt: { $lte: cutoff } },
          ],
        } as never,
        { $set: { casinoNicknamePending: pending, updatedAt: pending.createdAt } } as never,
      );
      if (result.matchedCount > 0) return { status: "reserved" };

      const current = await collection.findOne({ _id: guildId });
      if (!current?.casinoNicknameEnabled) return { status: "disabled" };
      if (current.casinoNicknamePending) return { status: "busy" };
      const retryAt = nicknameCooldownEndsAt(current.casinoNicknameLastChangedAt);
      if (retryAt && retryAt > pending.createdAt) return { status: "cooldown", retryAt };
      return { status: "busy" };
    },

    async markRefundPending(guildId: string, attemptId: string): Promise<boolean> {
      const result = await requireCollection().updateOne(
        { _id: guildId, "casinoNicknamePending.attemptId": attemptId } as never,
        {
          $set: {
            "casinoNicknamePending.status": "refund_pending",
            updatedAt: now(),
          },
        } as never,
      );
      return result.matchedCount > 0;
    },

    async finish(guildId: string, attemptId: string): Promise<boolean> {
      const timestamp = now();
      const result = await requireCollection().updateOne(
        { _id: guildId, "casinoNicknamePending.attemptId": attemptId } as never,
        {
          $set: {
            casinoNicknameLastChangedAt: timestamp,
            casinoNicknameLastPurchaseId: attemptId,
            updatedAt: timestamp,
          },
          $unset: { casinoNicknamePending: "" },
        } as never,
      );
      if (result.matchedCount > 0) return true;
      const current = await requireCollection().findOne({ _id: guildId });
      return current?.casinoNicknameLastPurchaseId === attemptId;
    },

    async release(guildId: string, attemptId: string): Promise<boolean> {
      const timestamp = now();
      const result = await requireCollection().updateOne(
        { _id: guildId, "casinoNicknamePending.attemptId": attemptId } as never,
        {
          $unset: { casinoNicknamePending: "" },
          $set: { updatedAt: timestamp },
        } as never,
      );
      return result.matchedCount > 0;
    },

    async getPurchaseState(guildId: string, attemptId: string): Promise<NicknamePurchaseState | null> {
      const current = await requireCollection().findOne({ _id: guildId });
      if (current?.casinoNicknameLastPurchaseId === attemptId) return "owned";
      const pending = current?.casinoNicknamePending;
      if (pending?.attemptId !== attemptId) return "rejected";
      return pending.status === "refund_pending" ? "refund_pending" : "pending";
    },
  };
}

const nicknameState = createCasinoNicknameStateService(
  () => guildsCol,
  isMongoConnected,
);

const nicknamePurchaseLocks = new Map<string, Promise<void>>();

async function withNicknamePurchaseLock<T>(guildId: string, callback: () => Promise<T>): Promise<T> {
  const previous = nicknamePurchaseLocks.get(guildId);
  let release!: () => void;
  const current = new Promise<void>(resolve => { release = resolve; });
  nicknamePurchaseLocks.set(guildId, current);
  await previous;
  try {
    return await callback();
  } finally {
    release();
    if (nicknamePurchaseLocks.get(guildId) === current) nicknamePurchaseLocks.delete(guildId);
  }
}

function nicknameValidationMessage(reason: "empty" | "too_long" | "mention" | "control", french: boolean): string {
  switch (reason) {
    case "empty": return french ? "Le surnom ne peut pas être vide." : "The nickname cannot be empty.";
    case "too_long": return french ? "Le surnom ne peut pas dépasser 32 caractères." : "The nickname cannot be longer than 32 characters.";
    case "mention": return french ? "Les mentions et le caractère `@` ne sont pas autorisés dans un surnom." : "Mentions and the `@` character are not allowed in a nickname.";
    case "control": return french ? "Le surnom ne peut pas contenir de caractères de contrôle." : "Nicknames cannot contain control characters.";
  }
}

function formatCoins(amount: number, french = true): string {
  return `${amount.toLocaleString(french ? "fr-FR" : "en-US")} ${french ? "pièces" : "coins"}`;
}

function cooldownMessage(retryAt: Date, french = true): string {
  const timestamp = `<t:${Math.floor(retryAt.getTime() / 1000)}:R>`;
  return french
    ? `Un changement de surnom vient d’être acheté sur ce serveur. Tu pourras en proposer un autre ${timestamp}.`
    : `A nickname was recently purchased on this server. You can suggest another one ${timestamp}.`;
}

async function getBotMember(interaction: ChatInputCommandInteraction): Promise<GuildMember | null> {
  if (!interaction.guild) return null;
  try {
    return interaction.guild.members.me ?? await interaction.guild.members.fetchMe();
  } catch {
    return null;
  }
}

function nicknameOperationId(guildId: string, attemptId: string, kind: "debit" | "refund"): string {
  return `casino-nick:${kind}:${guildId}:${attemptId}`;
}

async function recoverPendingNicknamePurchase(
  guildId: string,
  botMember: GuildMember,
): Promise<"none" | "busy" | "refunded" | "completed" | "insufficient" | "refund_pending"> {
  const current = await nicknameState.get(guildId);
  const pending = current?.casinoNicknamePending;
  if (!pending) return "none";
  if (pending.status === "processing" && Date.now() - pending.createdAt.getTime() < CASINO_NICKNAME_PENDING_TTL_MS) {
    return "busy";
  }

  const settlement = await settleReservedNicknamePurchase(
    guildId,
    {
      attemptId: pending.attemptId,
      userId: pending.userId,
      nickname: pending.nickname,
      previousNickname: pending.previousNickname,
      price: pending.price,
      status: pending.status,
      createdAt: pending.createdAt,
    },
    botMember,
    pending.status === "refund_pending" ? "refund_pending" : "pending",
  );
  switch (settlement.status) {
    case "purchased": return "completed";
    case "insufficient": return "insufficient";
    case "role_failed_refunded": return "refunded";
    case "refund_pending": return "refund_pending";
  }
}

async function settleReservedNicknamePurchase(
  guildId: string,
  pending: CasinoNicknamePendingPurchase,
  botMember: GuildMember,
  startingState: "pending" | "refund_pending",
) {
  const debitId = nicknameOperationId(guildId, pending.attemptId, "debit");
  const refundId = nicknameOperationId(guildId, pending.attemptId, "refund");
  let discordFailure: unknown;
  const settlement = await settleCasinoShopPurchase({
    startingState,
    debit: () => casinoWallet.change(pending.userId, -pending.price, debitId),
    grantRole: async () => {
      if (botMember.nickname !== pending.nickname) {
        try {
          await botMember.setNickname(pending.nickname, "Purchased server nickname change");
        } catch (error) {
          const latestMember = await botMember.guild.members.fetchMe().catch(() => null);
          if (latestMember?.nickname === pending.nickname) return;
          discordFailure = error;
          throw error;
        }
      }
    },
    markInsufficient: () => nicknameState.release(guildId, pending.attemptId),
    markRefundPending: () => nicknameState.markRefundPending(guildId, pending.attemptId),
    refund: () => casinoWallet.change(pending.userId, pending.price, refundId),
    markRejected: () => nicknameState.release(guildId, pending.attemptId),
    markOwned: () => nicknameState.finish(guildId, pending.attemptId),
    getState: () => nicknameState.getPurchaseState(guildId, pending.attemptId),
  });
  if (discordFailure) {
    logger.warn({ err: discordFailure, guildId, userId: pending.userId }, "Discord refused the purchased bot nickname");
  }
  return settlement;
}

type NicknamePurchaseResult =
  | { status: "purchased" }
  | { status: "insufficient"; balance: number }
  | { status: "role_failed_refunded" }
  | { status: "refund_pending" }
  | { status: "disabled" }
  | { status: "busy" }
  | { status: "cooldown"; retryAt: Date }
  | { status: "already_current" };

async function purchaseNickname(
  interaction: ButtonInteraction,
  botMember: GuildMember,
  nickname: string,
): Promise<NicknamePurchaseResult> {
  const guildId = interaction.guildId;
  if (!guildId) throw new CasinoStorageUnavailableError();
  return withNicknamePurchaseLock(guildId, async () => {
    const current = await nicknameState.get(guildId);
    if (!current?.casinoNicknameEnabled) return { status: "disabled" };
    if (!botCanChangeOwnNickname(botMember)) throw new Error("Le bot n’a pas la permission Changer son surnom.");
    if (botMember.nickname === nickname) return { status: "already_current" };

    const pending: CasinoNicknamePendingPurchase = {
      attemptId: interaction.id,
      userId: interaction.user.id,
      nickname,
      previousNickname: botMember.nickname,
      price: CASINO_NICKNAME_PRICE,
      status: "processing",
      createdAt: new Date(),
    };
    const reservation = await nicknameState.reserve(guildId, pending);
    if (reservation.status !== "reserved") return reservation;

    const result = await settleReservedNicknamePurchase(guildId, pending, botMember, "pending");
    return result;
  });
}

function purchaseResultMessage(result: NicknamePurchaseResult, nickname: string, french: boolean): string {
  switch (result.status) {
    case "purchased":
      return french
        ? `✅ MaximeGPT porte maintenant le surnom **${escapeMarkdown(nickname)}** sur ce serveur. ${formatCoins(CASINO_NICKNAME_PRICE)} ont été débités. Prochain changement possible dans 7 jours.`
        : `✅ MaximeGPT is now **${escapeMarkdown(nickname)}** on this server. ${formatCoins(CASINO_NICKNAME_PRICE, false)} charged. Another change is available in 7 days.`;
    case "insufficient":
      return french
        ? `Solde insuffisant : il faut ${formatCoins(CASINO_NICKNAME_PRICE)}. Aucune pièce n’a été débitée.`
        : `Not enough coins: ${formatCoins(CASINO_NICKNAME_PRICE, false)} required. No coins were charged.`;
    case "role_failed_refunded":
      return french ? "Discord a refusé le changement de surnom. Tes pièces ont été rendues; le délai n’a pas commencé." : "Discord rejected the nickname change. Your coins were refunded; the cooldown did not start.";
    case "refund_pending":
      return french ? "Discord a refusé le changement. Le remboursement est en attente du retour du stockage; l’achat est bloqué pour éviter tout double débit." : "Discord rejected the change. The refund is waiting for storage recovery; another purchase is blocked to prevent a duplicate charge.";
    case "disabled":
      return french ? "La fonction de surnom a été désactivée par un admin avant la confirmation." : "An admin disabled nickname purchases before confirmation.";
    case "busy":
      return french ? "Un achat de surnom est déjà en cours sur ce serveur. Réessaie dans quelques instants." : "A nickname purchase is already in progress on this server. Try again shortly.";
    case "cooldown":
      return cooldownMessage(result.retryAt, french);
    case "already_current":
      return french ? "MaximeGPT porte déjà ce surnom ici. Aucune pièce n’a été débitée." : "MaximeGPT already has this nickname here. No coins were charged.";
  }
}

export function buildCasinoNicknamePreviewEmbed(input: {
  guildName: string;
  currentNickname: string;
  proposedNickname: string;
  french: boolean;
}): EmbedBuilder {
  const { guildName, currentNickname, proposedNickname, french } = input;
  const safeGuildName = escapeMarkdown(safeEmbedName(guildName, 90));
  const safeCurrentNickname = escapeMarkdown(safeEmbedName(currentNickname, 32));
  const safeProposedNickname = escapeMarkdown(safeEmbedName(proposedNickname, 32));
  const embed = addBotSectionBrand(new EmbedBuilder()
    .setColor(BOT_EMBED_COLORS.warning)
    .setTitle(french ? "🪙 Changement de surnom" : "🪙 Change nickname")
    .setDescription(
      french
        ? `**Serveur :** ${safeGuildName}\n` +
          `**Actuel :** ${safeCurrentNickname}\n` +
          `**Proposé :** ${safeProposedNickname}\n` +
          `**Prix :** ${formatCoins(CASINO_NICKNAME_PRICE)}\n` +
          "**Délai :** 7 jours après un changement réussi"
        : `**Server:** ${safeGuildName}\n` +
          `**Current:** ${safeCurrentNickname}\n` +
          `**Proposed:** ${safeProposedNickname}\n` +
          `**Price:** ${formatCoins(CASINO_NICKNAME_PRICE, false)}\n` +
          "**Cooldown:** 7 days after a successful change",
    )
    .setFooter({ text: french
      ? "Débit après confirmation · le nom global du compte ne change pas."
      : "Charged only after confirmation · the account's global name will not change." }),
  french ? "BOUTIQUE" : "SHOP", french);
  return embed;
}

function attachNicknameConfirmation(
  message: Message,
  requesterId: string,
  interaction: ChatInputCommandInteraction,
  botMember: GuildMember,
  nickname: string,
  french: boolean,
): void {
  const collector = message.createMessageComponentCollector({ time: 2 * 60_000 });
  collector.on("collect", async component => {
    if (component.user.id !== requesterId) {
      await component.reply({ content: french ? "Cette confirmation appartient à une autre personne." : "This confirmation belongs to someone else.", ephemeral: true });
      return;
    }
    if (!component.isButton()) return;
    if (component.customId === `casino-nickname:cancel:${interaction.id}`) {
      await component.update({ content: french ? "Achat annulé. Aucune pièce n’a été débitée." : "Purchase cancelled. No coins were charged.", embeds: [], components: [] });
      collector.stop();
      return;
    }
    if (component.customId !== `casino-nickname:confirm:${interaction.id}`) return;

    await component.deferUpdate();
    try {
      if (!botCanChangeOwnNickname(botMember)) {
        await component.editReply({ content: french ? "Le bot n’a pas la permission Changer son surnom. Aucune pièce n’a été débitée." : "The bot lacks the Change Nickname permission. No coins were charged.", embeds: [], components: [] });
        collector.stop();
        return;
      }
      const result = await purchaseNickname(component, botMember, nickname);
      await component.editReply({
        content: purchaseResultMessage(result, nickname, french),
        embeds: [],
        components: [],
        allowedMentions: { parse: [] },
      });
      collector.stop();
    } catch (error) {
      logger.error({ err: error, guildId: interaction.guildId, userId: requesterId }, "Nickname purchase failed");
      const content = error instanceof InsufficientCoinsError
        ? (french
          ? `Solde insuffisant : tu as ${formatCoins(error.balance)}. Aucune pièce n’a été débitée.`
          : `Not enough coins: your balance is ${formatCoins(error.balance, false)}. No coins were charged.`)
        : (french
          ? "Impossible de terminer cet achat maintenant. Si une tentative avait commencé, réessaie `/casino surnom acheter` pour vérifier son état ou récupérer un remboursement."
          : "Could not complete this purchase. If it started, run `/casino surnom acheter` again to check its status or recover a refund.");
      await component.editReply({ content, embeds: [], components: [], allowedMentions: { parse: [] } }).catch(() => null);
      collector.stop();
    }
  });
  collector.on("end", () => {
    void message.edit({ components: [] }).catch(() => null);
  });
}

async function configureNicknameShop(
  interaction: ChatInputCommandInteraction,
  enabled: boolean,
): Promise<void> {
  const french = getEffectiveLanguage(interaction.guildId, interaction.user.id) === "fr";
  if (!interaction.guildId || !interaction.guild) {
    await interaction.editReply(french ? "Cette configuration est disponible uniquement dans un serveur." : "This setting is only available in a server.");
    return;
  }
  if (!canManageCasinoNicknameShop(interaction.memberPermissions)) {
    await interaction.editReply(french ? "Cette action est réservée aux membres ayant la permission Gérer le serveur." : "This action requires the Manage Server permission.");
    return;
  }
  try {
    await nicknameState.setEnabled(interaction.guildId, enabled);
    await interaction.editReply(enabled
      ? (french
        ? `Le changement de surnom de MaximeGPT est activé ici. Prix : ${formatCoins(CASINO_NICKNAME_PRICE)}; délai : 7 jours après chaque achat réussi.`
        : `MaximeGPT nickname changes are enabled here. Price: ${formatCoins(CASINO_NICKNAME_PRICE, false)}; 7-day cooldown after each successful purchase.`)
      : (french
        ? "Le changement de surnom de MaximeGPT est désactivé ici. Les autres serveurs ne sont pas concernés."
        : "MaximeGPT nickname changes are disabled here. Other servers are unaffected."));
  } catch {
    await interaction.editReply(french ? "Impossible d’enregistrer ce réglage. Réessaie quand le stockage sera disponible." : "Could not save this setting. Try again when storage is available.");
  }
}

async function startNicknamePurchase(interaction: ChatInputCommandInteraction): Promise<void> {
  const french = getEffectiveLanguage(interaction.guildId, interaction.user.id) === "fr";
  if (!interaction.guildId || !interaction.guild) {
    await interaction.editReply(french
      ? "Le changement de surnom fonctionne uniquement dans un serveur."
      : "Nickname changes are only available in a server.");
    return;
  }
  const validated = validateCasinoNickname(interaction.options.getString("surnom", true));
  if (!validated.valid) {
    await interaction.editReply(nicknameValidationMessage(validated.reason, french));
    return;
  }
  const botMember = await getBotMember(interaction);
  if (!botMember) {
    await interaction.editReply(french ? "Impossible de trouver le membre MaximeGPT dans ce serveur." : "Could not find MaximeGPT in this server.");
    return;
  }
  if (!botCanChangeOwnNickname(botMember)) {
    await interaction.editReply(french
      ? "Le bot doit avoir la permission Discord **Changer son surnom**. Aucun achat n’a été lancé."
      : "The bot needs Discord's **Change Nickname** permission. No purchase was started.");
    return;
  }

  try {
    const recovery = await withNicknamePurchaseLock(interaction.guildId, () =>
      recoverPendingNicknamePurchase(interaction.guildId!, botMember));
    if (recovery !== "none") {
      const message = recovery === "busy"
        ? (french ? "Un achat de surnom est déjà en cours. Réessaie dans quelques instants." : "A nickname purchase is already in progress. Try again shortly.")
        : recovery === "refunded"
          ? (french ? "Une ancienne tentative n’avait pas pu changer le surnom. Son remboursement est maintenant confirmé; relance ta demande." : "A previous nickname change failed. Its refund is confirmed; submit your request again.")
          : recovery === "completed"
            ? (french ? "Une ancienne tentative a été terminée et le délai de 7 jours est appliqué. Vérifie le surnom actuel du bot." : "A previous purchase completed and the 7-day cooldown applies. Check the bot's current nickname.")
            : recovery === "insufficient"
              ? (french ? "Une ancienne tentative a été annulée sans débit, car le solde était insuffisant." : "A previous purchase was cancelled without a charge because the balance was too low.")
              : (french ? "Le remboursement d’une ancienne tentative reste en attente du stockage. Réessaie plus tard." : "A previous refund is still waiting for storage. Try again later.");
      await interaction.editReply(message);
      return;
    }
    const state = await nicknameState.get(interaction.guildId);
    if (!state?.casinoNicknameEnabled) {
      await interaction.editReply(french
        ? "Cette fonction est désactivée sur ce serveur. Un admin peut l’activer avec `/casino surnom activer`."
        : "This feature is disabled on this server. An admin can enable it with `/casino surnom activer`.");
      return;
    }
    if (botMember.nickname === validated.nickname) {
      await interaction.editReply(french
        ? "MaximeGPT porte déjà ce surnom sur ce serveur. Aucune pièce n’a été débitée."
        : "MaximeGPT already has this nickname on this server. No coins were charged.");
      return;
    }
    const retryAt = nicknameCooldownEndsAt(state.casinoNicknameLastChangedAt);
    if (retryAt && retryAt > new Date()) {
      await interaction.editReply(cooldownMessage(retryAt, french));
      return;
    }

    const confirmId = `casino-nickname:confirm:${interaction.id}`;
    const cancelId = `casino-nickname:cancel:${interaction.id}`;
    const embed = buildCasinoNicknamePreviewEmbed({
      guildName: interaction.guild.name,
      currentNickname: botMember.nickname ?? botMember.user.username,
      proposedNickname: validated.nickname,
      french,
    });
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(confirmId).setLabel(french
        ? `Confirmer · ${CASINO_NICKNAME_PRICE.toLocaleString("fr-FR")} pièces`
        : `Confirm · ${CASINO_NICKNAME_PRICE.toLocaleString("en-US")} coins`).setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(cancelId).setLabel(french ? "Annuler" : "Cancel").setStyle(ButtonStyle.Secondary),
    );
    const message = await interaction.editReply({
      embeds: [embed],
      components: [row],
      allowedMentions: { parse: [] },
    });
    attachNicknameConfirmation(message, interaction.user.id, interaction, botMember, validated.nickname, french);
  } catch (error) {
    logger.error({ err: error, guildId: interaction.guildId }, "Could not prepare nickname purchase");
    await interaction.editReply(error instanceof CasinoStorageUnavailableError
      ? (french ? "La banque de pièces ou les réglages du serveur sont indisponibles." : "The coin bank or server settings are unavailable.")
      : (french ? "Impossible de préparer cet achat maintenant. Réessaie plus tard." : "Could not prepare this purchase. Try again later."));
  }
}

export async function handleCasinoNicknameCommand(interaction: ChatInputCommandInteraction): Promise<void> {
  const action = interaction.options.getSubcommand();
  if (action === "activer") {
    await configureNicknameShop(interaction, true);
  } else if (action === "desactiver") {
    await configureNicknameShop(interaction, false);
  } else if (action === "acheter") {
    await startNicknamePurchase(interaction);
  } else {
    await interaction.editReply("Action de surnom inconnue.");
  }
}
