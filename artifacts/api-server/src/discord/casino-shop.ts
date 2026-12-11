import {
  EmbedBuilder,
  escapeMarkdown,
  PermissionFlagsBits,
  type ChatInputCommandInteraction,
  type GuildMember,
  type Role,
} from "discord.js";
import { addBotSectionBrand, BOT_EMBED_COLORS, safeEmbedName } from "./bot-visual-style.js";
import { getEffectiveLanguage } from "./effective-language.js";
import {
  CasinoStorageUnavailableError,
  casinoWallet,
} from "./casino-store.js";
import { settleCasinoShopPurchase } from "./casino-shop-logic.js";
import {
  MAX_CASINO_SHOP_PRICE,
  MAX_GAME_WAGER,
} from "./game-economy-logic.js";
import {
  casinoRolePurchasesCol,
  guildsCol,
  isMongoConnected,
  upsertGuildDoc,
  type CasinoRolePurchaseDoc,
  type GuildDoc,
} from "../lib/db.js";
import { logger } from "../lib/logger.js";

type ShopRole = NonNullable<GuildDoc["casinoShopRoles"]>[number];

const MAX_SHOP_ROLES = 20;

function shopIsFrench(interaction: ChatInputCommandInteraction): boolean {
  return getEffectiveLanguage(interaction.guildId, interaction.user.id) === "fr";
}

function shopNumber(value: number, french: boolean): string {
  return value.toLocaleString(french ? "fr-FR" : "en-US");
}

function requireMongo(): void {
  if (!isMongoConnected() || !casinoRolePurchasesCol) throw new CasinoStorageUnavailableError();
}

export async function getCasinoShopRoles(guildId: string): Promise<ShopRole[]> {
  if (!isMongoConnected() || !guildsCol) throw new CasinoStorageUnavailableError();
  try {
    const guild = await guildsCol.findOne({ _id: guildId });
    return guild?.casinoShopRoles ?? [];
  } catch (err) {
    logger.error({ err, guildId }, "casino role shop lookup failed");
    throw new CasinoStorageUnavailableError();
  }
}

export function validateCasinoShopRole(
  role: Pick<Role, "id" | "managed" | "permissions" | "position">,
  guildId: string,
  botHighestRolePosition: number,
  french = true,
): string | null {
  if (role.id === guildId) {
    return french ? "Le rôle @everyone ne peut pas être vendu." : "The @everyone role cannot be sold.";
  }
  if (role.managed) {
    return french
      ? "Ce rôle est géré par Discord ou une intégration et ne peut pas être vendu."
      : "This role is managed by Discord or an integration and cannot be sold.";
  }
  if (role.permissions.bitfield !== 0n) {
    return french
      ? "Seuls les rôles sans permission Discord peuvent être vendus."
      : "Only roles without Discord permissions can be sold.";
  }
  if (role.position >= botHighestRolePosition) {
    return french
      ? "Le rôle doit se trouver sous le rôle le plus élevé du bot."
      : "The role must sit below the bot's highest role.";
  }
  return null;
}

async function saveShopRoles(guildId: string, roles: ShopRole[]): Promise<void> {
  if (!await upsertGuildDoc(guildId, { casinoShopRoles: roles })) {
    throw new CasinoStorageUnavailableError();
  }
}

function purchaseKey(guildId: string, userId: string, roleId: string): string {
  return `${guildId}:${userId}:${roleId}`;
}

function isDuplicateKey(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error
    && (error as { code?: unknown }).code === 11000;
}

async function reservePurchase(
  guildId: string,
  userId: string,
  roleId: string,
  price: number,
  attemptId: string,
): Promise<{ status: "pending" | "refund_pending" | "owned"; purchase: CasinoRolePurchaseDoc }> {
  requireMongo();
  const id = purchaseKey(guildId, userId, roleId);

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const existing = await casinoRolePurchasesCol!.findOne({ _id: id });
    if (existing?.status === "owned" || existing?.status === "pending" || existing?.status === "refund_pending") {
      return { status: existing.status, purchase: existing };
    }
    if (existing?.status === "rejected") {
      const updated = await casinoRolePurchasesCol!.updateOne(
        { _id: id, status: "rejected" },
        { $set: { price, attemptId, status: "pending", updatedAt: new Date() } },
      );
      if (updated.matchedCount > 0) {
        const purchase = await casinoRolePurchasesCol!.findOne({ _id: id });
        if (purchase) return { status: "pending", purchase };
      }
      continue;
    }

    const purchase: CasinoRolePurchaseDoc = {
      _id: id,
      guildId,
      userId,
      roleId,
      price,
      attemptId,
      status: "pending",
      updatedAt: new Date(),
    };
    try {
      await casinoRolePurchasesCol!.insertOne(purchase);
      return { status: "pending", purchase };
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
    }
  }
  throw new CasinoStorageUnavailableError();
}

async function setPurchaseStatus(
  purchase: CasinoRolePurchaseDoc,
  status: CasinoRolePurchaseDoc["status"],
  expectedStatus: CasinoRolePurchaseDoc["status"] = "pending",
): Promise<boolean> {
  requireMongo();
  const result = await casinoRolePurchasesCol!.updateOne(
    { _id: purchase._id, status: expectedStatus, attemptId: purchase.attemptId },
    { $set: { status, updatedAt: new Date() } },
  );
  return result.matchedCount > 0;
}

export async function getCasinoRolePurchase(
  guildId: string,
  userId: string,
  roleId: string,
): Promise<CasinoRolePurchaseDoc | null> {
  requireMongo();
  return casinoRolePurchasesCol!.findOne({ _id: purchaseKey(guildId, userId, roleId) });
}

export type CasinoRoleBuyResult =
  | { status: "purchased"; price: number }
  | { status: "owned"; price: number }
  | { status: "already_has_role" }
  | { status: "insufficient"; balance: number }
  | { status: "role_failed_refunded" }
  | { status: "refund_pending" }
  | { status: "owned_restore_failed" };

async function buyCasinoShopRoleUnlocked(options: {
  guildId: string;
  userId: string;
  roleId: string;
  price: number;
  attemptId: string;
  member: GuildMember;
  role: Role;
}): Promise<CasinoRoleBuyResult> {
  const { guildId, userId, roleId, price, attemptId, member, role } = options;
  if (member.roles.cache.has(roleId)) {
    const existing = await getCasinoRolePurchase(guildId, userId, roleId);
    if (existing?.status !== "pending" && existing?.status !== "refund_pending") {
      return { status: "already_has_role" };
    }
  }

  const reservation = await reservePurchase(guildId, userId, roleId, price, attemptId);
  const purchase = reservation.purchase;
  if (reservation.status === "owned") {
    if (member.roles.cache.has(roleId)) return { status: "owned", price: purchase.price };
    try {
      await member.roles.add(role, "Restore previously purchased cosmetic role");
      return { status: "owned", price: purchase.price };
    } catch (err) {
      logger.warn({ err, guildId, userId, roleId }, "Could not restore purchased casino role");
      return { status: "owned_restore_failed" };
    }
  }

  const debitId = `casino-shop-debit:${purchase._id}:${purchase.attemptId}`;
  const refundId = `casino-shop-refund:${purchase._id}:${purchase.attemptId}`;
  let grantFailure: unknown;
  const settlement = await settleCasinoShopPurchase({
    startingState: reservation.status,
    debit: () => casinoWallet.change(userId, -purchase.price, debitId),
    grantRole: async () => {
      try {
        await member.roles.add(role, "Purchased with virtual game coins");
      } catch (error) {
        grantFailure = error;
        throw error;
      }
    },
    markInsufficient: () => setPurchaseStatus(purchase, "rejected"),
    markRefundPending: () => setPurchaseStatus(purchase, "refund_pending"),
    refund: () => casinoWallet.change(userId, purchase.price, refundId),
    markRejected: () => setPurchaseStatus(purchase, "rejected", "refund_pending"),
    markOwned: () => setPurchaseStatus(purchase, "owned"),
    getState: async () => (await getCasinoRolePurchase(guildId, userId, roleId))?.status ?? null,
  });
  if (grantFailure) {
    logger.warn({ err: grantFailure, guildId, userId, roleId }, "Casino shop role grant failed");
  }
  if (settlement.status === "refund_pending") {
    logger.error({ guildId, userId, roleId }, "Casino shop role refund is pending");
  }
  return settlement.status === "purchased"
    ? { status: "purchased", price: purchase.price }
    : settlement;
}

const purchaseLocks = new Map<string, Promise<void>>();

async function withPurchaseLock<T>(key: string, callback: () => Promise<T>): Promise<T> {
  const previous = purchaseLocks.get(key);
  let release!: () => void;
  const current = new Promise<void>(resolve => { release = resolve; });
  purchaseLocks.set(key, current);
  await previous;
  try {
    return await callback();
  } finally {
    release();
    if (purchaseLocks.get(key) === current) purchaseLocks.delete(key);
  }
}

export async function buyCasinoShopRole(options: Parameters<typeof buyCasinoShopRoleUnlocked>[0]): Promise<CasinoRoleBuyResult> {
  return withPurchaseLock(
    purchaseKey(options.guildId, options.userId, options.roleId),
    () => buyCasinoShopRoleUnlocked(options),
  );
}

async function getBotMember(
  interaction: ChatInputCommandInteraction,
  french: boolean,
): Promise<GuildMember> {
  if (!interaction.guild) throw new CasinoStorageUnavailableError();
  const botMember = interaction.guild.members.me ?? await interaction.guild.members.fetchMe();
  if (!botMember.permissions.has(PermissionFlagsBits.ManageRoles)) {
    throw new CasinoShopRoleError(french
      ? "Le bot doit avoir la permission Gérer les rôles pour utiliser la boutique."
      : "The bot needs the Manage Roles permission to run the shop.");
  }
  return botMember;
}

/**
 * A role problem whose French message is meant for the user (role gone,
 * not sellable…). Anything else thrown while resolving a role is a raw
 * Discord/API failure: log it and show a clear generic message instead
 * of leaking the English provider error into the reply.
 */
export class CasinoShopRoleError extends Error {}

export function casinoShopRoleErrorMessage(error: unknown, french = true): string {
  if (error instanceof CasinoShopRoleError) return error.message;
  return french
    ? "Impossible de vérifier ce rôle pour le moment. Réessaie dans quelques instants ; si ça persiste, préviens un administrateur."
    : "I couldn't verify this role right now. Try again in a moment; if it keeps happening, let an admin know.";
}

async function resolveSafeRole(
  interaction: ChatInputCommandInteraction,
  roleId: string,
  french: boolean,
): Promise<Role> {
  if (!interaction.guild) throw new CasinoStorageUnavailableError();
  const role = await interaction.guild.roles.fetch(roleId);
  if (!role) {
    throw new CasinoShopRoleError(french
      ? "Ce rôle n’existe plus sur le serveur."
      : "This role no longer exists on the server.");
  }
  const botMember = await getBotMember(interaction, french);
  const reason = validateCasinoShopRole(role, interaction.guild.id, botMember.roles.highest.position, french);
  if (reason) throw new CasinoShopRoleError(reason);
  return role;
}

async function configureShopRole(interaction: ChatInputCommandInteraction, remove: boolean): Promise<void> {
  if (!interaction.guild || !interaction.guildId) throw new CasinoStorageUnavailableError();
  const french = shopIsFrench(interaction);
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.editReply(french
      ? "Cette configuration est réservée aux membres ayant Gérer le serveur."
      : "This setting is reserved for members with Manage Server.");
    return;
  }

  if (remove) {
    const roleOption = interaction.options.getRole("role");
    const roleId = interaction.options.getString("role_id");
    if (Boolean(roleOption) === Boolean(roleId) || (roleId && !/^\d{17,20}$/.test(roleId))) {
      await interaction.editReply(french
        ? "Choisis un rôle existant ou fournis son ID, mais pas les deux."
        : "Pick an existing role or provide its ID, but not both.");
      return;
    }
    const targetRoleId = roleOption?.id ?? roleId!;
    const current = await getCasinoShopRoles(interaction.guildId);
    const next = current.filter(item => item.roleId !== targetRoleId);
    if (next.length === current.length) {
      await interaction.editReply(french
        ? "Ce rôle n’est pas dans la boutique."
        : "This role is not in the shop.");
      return;
    }
    await saveShopRoles(interaction.guildId, next);
    const roleName = roleOption?.name ?? `ID ${targetRoleId}`;
    await interaction.editReply(french
      ? `Le rôle **${roleName}** a été retiré de la boutique. Les membres qui l’ont déjà acheté le gardent.`
      : `The **${roleName}** role was removed from the shop. Members who already bought it keep it.`);
    return;
  }

  const roleOption = interaction.options.getRole("role", true);
  const current = await getCasinoShopRoles(interaction.guildId);
  let role: Role;
  try {
    role = await resolveSafeRole(interaction, roleOption.id, french);
  } catch (error) {
    if (!(error instanceof CasinoShopRoleError)) {
      logger.warn({ err: error, guildId: interaction.guildId }, "casino shop role resolution failed");
    }
    await interaction.editReply(casinoShopRoleErrorMessage(error, french));
    return;
  }
  const price = interaction.options.getInteger("prix", true);
  const priceError = validateShopPrice(price, french);
  if (priceError) {
    await interaction.editReply(priceError);
    return;
  }
  const existing = current.find(item => item.roleId === role.id);
  if (!existing && current.length >= MAX_SHOP_ROLES) {
    await interaction.editReply(french
      ? `La boutique peut contenir au maximum ${MAX_SHOP_ROLES} rôles.`
      : `The shop can hold at most ${MAX_SHOP_ROLES} roles.`);
    return;
  }
  const next: ShopRole[] = [
    ...current.filter(item => item.roleId !== role.id),
    { roleId: role.id, price, updatedBy: interaction.user.id, updatedAt: new Date() },
  ];
  await saveShopRoles(interaction.guildId, next);
  await interaction.editReply(french
    ? `Le rôle **${role.name}** est ${existing ? "mis à jour" : "ajouté"} à **${shopNumber(price, french)} pièces**.`
    : `The **${role.name}** role is ${existing ? "updated" : "added"} at **${shopNumber(price, french)} coins**.`);
}

async function showShop(interaction: ChatInputCommandInteraction): Promise<void> {
  if (!interaction.guildId || !interaction.guild) throw new CasinoStorageUnavailableError();
  const french = shopIsFrench(interaction);
  const roles = await getCasinoShopRoles(interaction.guildId);
  const entries = await Promise.all(roles.map(async item => {
    const role = await interaction.guild!.roles.fetch(item.roleId).catch(() => null);
    return { name: role?.name ?? null, price: item.price };
  }));
  await interaction.editReply({ embeds: [buildCasinoRoleShopEmbed(french, entries)] });
}

export function buildCasinoRoleShopEmbed(
  french: boolean,
  entries: readonly { name: string | null; price: number }[],
): EmbedBuilder {
  const description = entries.length
    ? entries.map(({ name, price }) => name
      ? `• **${escapeMarkdown(safeEmbedName(name, 90))}** · ${price.toLocaleString(french ? "fr-FR" : "en-US")} ${french ? "pièces" : "coins"}`
      : `• ${french ? "Rôle supprimé" : "Deleted role"} · ${price.toLocaleString(french ? "fr-FR" : "en-US")} ${french ? "pièces (à retirer par un admin)" : "coins (admin must remove it)"}`)
      .join("\n")
    : (french
      ? "La boutique est vide. Un admin peut ajouter des rôles cosmétiques."
      : "The shop is empty. An admin can add cosmetic roles.");
  const embed = addBotSectionBrand(new EmbedBuilder()
    .setColor(BOT_EMBED_COLORS.shop)
    .setTitle(french ? "🛍️ Boutique de rôles" : "🛍️ Role shop")
    .setDescription(description),
  french ? "BOUTIQUE" : "SHOP", french);
  if (entries.length) {
    embed.setFooter({ text: french
      ? "Achète avec /casino boutique acheter · les rôles n’accordent aucune permission."
      : "Buy with /casino boutique acheter · roles do not grant Discord permissions." });
  }
  return embed;
}

async function buyShopRole(interaction: ChatInputCommandInteraction): Promise<void> {
  if (!interaction.guildId || !interaction.guild) throw new CasinoStorageUnavailableError();
  const french = shopIsFrench(interaction);
  const roleOption = interaction.options.getRole("role", true);
  const configured = await getCasinoShopRoles(interaction.guildId);
  const item = configured.find(entry => entry.roleId === roleOption.id);
  const previousPurchase = await getCasinoRolePurchase(interaction.guildId, interaction.user.id, roleOption.id);
  if (!item && previousPurchase?.status !== "pending"
    && previousPurchase?.status !== "refund_pending"
    && previousPurchase?.status !== "owned") {
    await interaction.editReply(french
      ? "Ce rôle n’est pas disponible dans la boutique."
      : "This role is not available in the shop.");
    return;
  }
  let role: Role;
  try {
    role = await resolveSafeRole(interaction, roleOption.id, french);
  } catch (error) {
    if (!(error instanceof CasinoShopRoleError)) {
      logger.warn({ err: error, guildId: interaction.guildId }, "casino shop role resolution failed");
    }
    await interaction.editReply(casinoShopRoleErrorMessage(error, french));
    return;
  }
  const member = await interaction.guild.members.fetch(interaction.user.id);
  const price = previousPurchase?.status === "pending"
    ? previousPurchase.price
    : item?.price ?? previousPurchase?.price ?? 0;
  if (!price) {
    await interaction.editReply(french
      ? "Le prix de ce rôle n’est plus disponible. Contacte un administrateur."
      : "This role's price is no longer available. Please contact an admin.");
    return;
  }

  const result = await buyCasinoShopRole({
    guildId: interaction.guildId,
    userId: interaction.user.id,
    roleId: role.id,
    price,
    attemptId: interaction.id,
    member,
    role,
  });

  switch (result.status) {
    case "purchased":
      await interaction.editReply(french
        ? `✅ Le rôle **${role.name}** est à toi. ${shopNumber(result.price, french)} pièces ont été débitées.`
        : `✅ The **${role.name}** role is yours. ${shopNumber(result.price, french)} coins were debited.`);
      return;
    case "owned":
      await interaction.editReply(french
        ? `Tu avais déjà acheté **${role.name}**; le rôle t’a été attribué à nouveau sans nouveau débit.`
        : `You had already bought **${role.name}**; the role was granted again with no new debit.`);
      return;
    case "already_has_role":
      await interaction.editReply(french
        ? `Tu as déjà le rôle **${role.name}**; aucune pièce n’a été débitée.`
        : `You already have the **${role.name}** role; no coins were debited.`);
      return;
    case "insufficient":
      await interaction.editReply(french
        ? `Solde insuffisant : il te faut ${shopNumber(price, french)} pièces et tu en as ${shopNumber(result.balance, french)}.`
        : `Insufficient balance: you need ${shopNumber(price, french)} coins and you have ${shopNumber(result.balance, french)}.`);
      return;
    case "role_failed_refunded":
      await interaction.editReply(french
        ? "Discord a refusé l’attribution du rôle; tes pièces ont été rendues."
        : "Discord refused to grant the role; your coins were refunded.");
      return;
    case "refund_pending":
      await interaction.editReply(french
        ? "L’achat reste en vérification. Les pièces ne seront pas débitées deux fois; vérifie les permissions du rôle puis relance une fois."
        : "The purchase is still being verified. Coins won't be debited twice; check the role permissions, then try once more.");
      return;
    case "owned_restore_failed":
      await interaction.editReply(french
        ? "Tu as déjà acheté ce rôle, mais Discord a refusé de le réattribuer. Aucune nouvelle pièce n’a été débitée; vérifie les permissions du bot."
        : "You already bought this role, but Discord refused to grant it again. No new coins were debited; check the bot's permissions.");
      return;
  }
}

export async function handleCasinoShopCommand(interaction: ChatInputCommandInteraction): Promise<void> {
  if (!interaction.guildId) {
    await interaction.editReply(shopIsFrench(interaction)
      ? "La boutique de rôles fonctionne uniquement dans un serveur."
      : "The role shop only works inside a server.");
    return;
  }
  const action = interaction.options.getSubcommand();
  if (action === "liste") {
    await showShop(interaction);
  } else if (action === "ajouter") {
    await configureShopRole(interaction, false);
  } else if (action === "retirer") {
    await configureShopRole(interaction, true);
  } else if (action === "acheter") {
    await buyShopRole(interaction);
  } else {
    await interaction.editReply(shopIsFrench(interaction)
      ? "Action de boutique inconnue."
      : "Unknown shop action.");
  }
}

export function validateShopPrice(price: number, french = true): string | null {
  if (!Number.isSafeInteger(price) || price < 1 || price > MAX_CASINO_SHOP_PRICE) {
    return french
      ? `Le prix doit être compris entre 1 et ${shopNumber(MAX_CASINO_SHOP_PRICE, french)} pièces.`
      : `The price must be between 1 and ${shopNumber(MAX_CASINO_SHOP_PRICE, french)} coins.`;
  }
  return null;
}

export function validateCasinoTipAmount(amount: number, french = true): string | null {
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > MAX_GAME_WAGER) {
    return french
      ? `Le tip doit être compris entre 1 et ${shopNumber(MAX_GAME_WAGER, french)} pièces.`
      : `The tip must be between 1 and ${shopNumber(MAX_GAME_WAGER, french)} coins.`;
  }
  return null;
}
