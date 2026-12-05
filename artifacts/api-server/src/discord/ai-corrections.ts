import { randomUUID } from "node:crypto";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  PermissionFlagsBits,
  type ButtonInteraction,
  type Message,
} from "discord.js";
import { getMemoryConsent } from "./ai-consent.js";
import {
  COLLECTIVE_MEMORY_USER_ID,
  conversationMemoryRepository,
} from "./ai-conversation-store.js";
import {
  activeCorrections,
  canAccessPersonalCorrectionScope,
  canManageSharedCorrections,
  deleteCorrectionByNumber,
  extractExplicitCorrection,
  formatPersonalCorrectionContext,
  formatSharedCorrectionContext,
  selectCorrectionByNumber,
} from "./ai-correction-memory-policy.js";
import {
  deleteAiCorrection,
  getAiCorrections,
  saveAiCorrection,
  type AiCorrectionEntry,
} from "./ai-correction-store.js";
import { safeSummaryInput } from "./ai-conversation-memory-policy.js";
import type { UserLang } from "./user-lang-store.js";
import { recordDiagnosticMetadata } from "./ai-observability-store.js";

const PENDING_TTL_MS = 2 * 60_000;
const MAX_PENDING_CHOICES = 200;

interface PendingCorrection {
  userId: string;
  scope: string;
  guildId: string | null;
  correction: string;
  sourceMessageUrl: string;
  authorName: string;
  personalMemoryEpoch?: string;
  collectiveMemoryEpoch?: string;
  canSavePersonally: boolean;
  canShareToServer: boolean;
  expiresAt: number;
}

const pendingCorrections = new Map<string, PendingCorrection>();

function prunePending(now = Date.now()): void {
  for (const [token, pending] of pendingCorrections) {
    if (pending.expiresAt <= now) pendingCorrections.delete(token);
  }
  while (pendingCorrections.size > MAX_PENDING_CHOICES) {
    const oldest = pendingCorrections.keys().next().value;
    if (!oldest) break;
    pendingCorrections.delete(oldest);
  }
}

function isCorrectionFromAuthor(message: Message): boolean {
  const botId = message.client.user?.id;
  const otherMemberMentioned = [...message.mentions.users.keys()].some((id) =>
    id !== message.author.id && id !== botId);
  return !otherMemberMentioned;
}

function choiceRow(token: string, personal: boolean, shared: boolean, fr: boolean): ActionRowBuilder<ButtonBuilder> {
  const buttons: ButtonBuilder[] = [];
  if (personal) {
    buttons.push(new ButtonBuilder()
      .setCustomId(`ai_correction:${token}:personal`)
      .setLabel(fr ? "Garder pour moi" : "Keep for me")
      .setStyle(ButtonStyle.Primary));
  }
  if (shared) {
    buttons.push(new ButtonBuilder()
      .setCustomId(`ai_correction:${token}:server`)
      .setLabel(fr ? "Partager au serveur" : "Share with server")
      .setStyle(ButtonStyle.Success));
  }
  buttons.push(new ButtonBuilder()
    .setCustomId(`ai_correction:${token}:discard`)
    .setLabel(fr ? "Ne pas garder" : "Don't keep")
    .setStyle(ButtonStyle.Secondary));
  return new ActionRowBuilder<ButtonBuilder>().addComponents(buttons);
}

export async function offerCorrectionChoice(
  message: Message,
  rawText: string,
  language: UserLang,
): Promise<void> {
  if (!isCorrectionFromAuthor(message)) return;
  const correction = extractExplicitCorrection(rawText);
  if (!correction) return;

  const scope = message.guildId ?? "direct-message";
  let personalMemory = null;
  try {
    personalMemory = await conversationMemoryRepository.read(scope, message.author.id);
  } catch {
    recordDiagnosticMetadata("memory", { name: "CorrectionMemoryStatusReadError" });
  }
  const canSavePersonally =
    await getMemoryConsent(message.author.id) === "accepted" &&
    personalMemory?.enabled === true;

  let collectiveMemory = null;
  if (message.guildId && message.member?.permissions.has(PermissionFlagsBits.ManageGuild)) {
    try {
      collectiveMemory = await conversationMemoryRepository.read(message.guildId, COLLECTIVE_MEMORY_USER_ID);
    } catch {
      recordDiagnosticMetadata("memory", { name: "CorrectionServerMemoryStatusReadError" });
    }
  }
  const canShareToServer = Boolean(
    message.guildId &&
    canManageSharedCorrections(true, Boolean(message.member?.permissions.has(PermissionFlagsBits.ManageGuild))) &&
    collectiveMemory?.enabled,
  );
  if (!canSavePersonally && !canShareToServer) return;

  prunePending();
  const token = randomUUID().replaceAll("-", "").slice(0, 20);
  const pending: PendingCorrection = {
    userId: message.author.id,
    scope,
    guildId: message.guildId,
    correction,
    sourceMessageUrl: message.url,
    authorName: message.author.globalName ?? message.author.username,
    personalMemoryEpoch: canSavePersonally ? personalMemory!.revision : undefined,
    collectiveMemoryEpoch: canShareToServer ? collectiveMemory!.revision : undefined,
    canSavePersonally,
    canShareToServer,
    expiresAt: Date.now() + PENDING_TTL_MS,
  };
  pendingCorrections.set(token, pending);

  const fr = language === "fr";
  const content = fr
    ? `Tu as corrigé une réponse : ${JSON.stringify(correction)}\n\nVeux-tu garder cette correction ? Elle restera marquée comme non vérifiée. Le choix privé n’utilise que la mémoire déjà activée ici.`
    : `You corrected an answer: ${JSON.stringify(correction)}\n\nWould you like to keep this correction? It will remain marked as unverified. Private saving uses only the memory already enabled here.`;
  try {
    await message.author.send({
      content,
      components: [choiceRow(token, canSavePersonally, canShareToServer, fr)],
      allowedMentions: { parse: [] },
    });
  } catch {
    pendingCorrections.delete(token);
    // Keep the correction private; never fall back to posting its contents in a server channel.
  }
}

async function currentMemberCanShare(interaction: ButtonInteraction, pending: PendingCorrection): Promise<boolean> {
  if (!pending.guildId || interaction.guildId || interaction.user.id !== pending.userId) return false;
  try {
    const guild = await interaction.client.guilds.fetch(pending.guildId);
    const member = await guild.members.fetch(interaction.user.id);
    if (!member.permissions.has(PermissionFlagsBits.ManageGuild)) return false;
    const memory = await conversationMemoryRepository.read(pending.guildId, COLLECTIVE_MEMORY_USER_ID);
    return memory?.enabled === true && memory.revision === pending.collectiveMemoryEpoch;
  } catch {
    return false;
  }
}

async function currentMemberMemoryEnabled(pending: PendingCorrection): Promise<boolean> {
  if (await getMemoryConsent(pending.userId) !== "accepted") return false;
  try {
    const memory = await conversationMemoryRepository.read(pending.scope, pending.userId);
    return memory?.enabled === true && memory.revision === pending.personalMemoryEpoch;
  } catch {
    return false;
  }
}

export async function handleCorrectionChoice(interaction: ButtonInteraction): Promise<boolean> {
  const match = /^ai_correction:([a-f0-9]{20}):(personal|server|discard)$/.exec(interaction.customId);
  if (!match) return false;
  const [, token, choice] = match;
  prunePending();
  const pending = pendingCorrections.get(token!);
  if (!pending || pending.userId !== interaction.user.id || interaction.guildId) {
    await interaction.reply({
      content: "Ce choix a expiré ou ne t’appartient pas. / This choice expired or belongs to someone else.",
      ephemeral: true,
      allowedMentions: { parse: [] },
    });
    return true;
  }
  pendingCorrections.delete(token!);

  const now = new Date();
  let success = false;
  let message = "";
  if (choice === "discard") {
    message = "D’accord, je ne garde pas cette correction. / Okay, I won't keep this correction.";
  } else if (choice === "personal" && pending.canSavePersonally && await currentMemberMemoryEnabled(pending)) {
    success = await saveAiCorrection(pending.scope, pending.userId, {
      id: randomUUID(),
      text: pending.correction,
      createdAt: now.toISOString(),
      memoryEpoch: pending.personalMemoryEpoch!,
    });
    message = success
      ? "✅ Correction gardée dans ta mémoire privée, comme affirmation non vérifiée. / Correction saved to your private memory as an unverified claim."
      : "⚠️ Je n’ai pas pu confirmer l’enregistrement. Rien n’est indiqué comme mémorisé. / I couldn't confirm the save, so I won't claim it was stored.";
  } else if (choice === "server" && pending.canShareToServer && await currentMemberCanShare(interaction, pending)) {
    success = await saveAiCorrection(pending.guildId!, COLLECTIVE_MEMORY_USER_ID, {
      id: randomUUID(),
      text: pending.correction,
      createdAt: now.toISOString(),
      memoryEpoch: pending.collectiveMemoryEpoch!,
      source: {
        authorId: pending.userId,
        authorName: pending.authorName,
        messageUrl: pending.sourceMessageUrl,
      },
    });
    message = success
      ? "✅ Correction partagée dans la mémoire de ce serveur, avec son auteur et sa source. Elle reste non vérifiée. / Correction shared in this server's memory with its author and source. It remains unverified."
      : "⚠️ Je n’ai pas pu confirmer l’enregistrement. Rien n’est indiqué comme mémorisé. / I couldn't confirm the save, so I won't claim it was stored.";
  } else {
    message = "⚠️ La mémoire ou les permissions ont changé. Aucune correction n’a été enregistrée. / Memory or permissions changed; no correction was saved.";
  }
  await interaction.update({ content: message, components: [], allowedMentions: { parse: [] } });
  return true;
}

function validEditedText(raw: string): string | null {
  const text = safeSummaryInput(raw.trim());
  if (!text || text.length > 500 || text.length < 4) return null;
  return text;
}

function correctionList(entries: AiCorrectionEntry[], shared: boolean): string {
  if (!entries.length) return shared
    ? "Aucune correction partagée active."
    : "Aucune correction personnelle active.";
  return entries.map((entry, index) => {
    if (!shared) return `${index + 1}. ${JSON.stringify(entry.text)} (non vérifiée)`;
    const source = entry.source
      ? `Auteur : ${entry.source.authorName} (<@${entry.source.authorId}>); source : ${entry.source.messageUrl ?? "indisponible"}`
      : "Auteur/source indisponibles";
    return `${index + 1}. ${JSON.stringify(entry.text)} (non vérifiée; ${source})`;
  }).join("\n");
}

async function sendPrivateResult(message: Message, content: string): Promise<void> {
  const chunks: string[] = [];
  for (let offset = 0; offset < content.length; offset += 1_800) chunks.push(content.slice(offset, offset + 1_800));
  try {
    if (message.channel.isDMBased()) {
      for (const chunk of chunks) await message.reply({ content: chunk, allowedMentions: { parse: [] } });
      return;
    }
    for (const chunk of chunks) await message.author.send({ content: chunk, allowedMentions: { parse: [] } });
    await message.reply("✅ Je t’ai envoyé la liste en message privé.");
  } catch {
    if (!message.channel.isDMBased()) {
      await message.reply("⚠️ Ouvre tes MP pour consulter les corrections sans les exposer dans le serveur.");
    }
  }
}

async function manageCorrections(
  message: Message,
  args: string[],
  scope: string,
  ownerId: string,
  memoryEpoch: string,
  shared: boolean,
): Promise<void> {
  if (!shared && !canAccessPersonalCorrectionScope(message.author.id, ownerId)) {
    await message.reply("❌ Tu peux consulter uniquement tes propres corrections.");
    return;
  }
  const loaded = await getAiCorrections(scope, ownerId);
  if (!loaded.ok) {
    await message.reply("⚠️ Le stockage chiffré des corrections est indisponible. Réessaie plus tard.");
    return;
  }
  const entries = activeCorrections(loaded.entries, memoryEpoch);
  const operation = args.shift()?.toLowerCase() ?? "list";
  if (["list", "liste", "show", "afficher"].includes(operation)) {
    await sendPrivateResult(message, correctionList(entries, shared));
    return;
  }
  if (operation === "edit" || operation === "modifier") {
    const selected = selectCorrectionByNumber(entries, args.shift());
    const text = validEditedText(args.join(" "));
    if (!selected || !text) {
      await message.reply(shared
        ? "Utilise `!ai server corrections edit <numéro> <nouvelle correction>`."
        : "Utilise `!ai corrections edit <numéro> <nouvelle correction>`.");
      return;
    }
    const entry = selected;
    const saved = await saveAiCorrection(scope, ownerId, {
      ...entry,
      text,
      updatedAt: new Date().toISOString(),
    });
    await message.reply(saved
      ? "✅ Correction modifiée. Elle reste marquée comme non vérifiée."
      : "⚠️ La modification n’a pas pu être confirmée.");
    return;
  }
  if (operation === "delete" || operation === "remove" || operation === "supprimer") {
    const result = await deleteCorrectionByNumber(entries, args.shift(), (id) => deleteAiCorrection(scope, ownerId, id));
    if (!result.found) {
      await message.reply(shared
        ? "Indique un numéro valide avec `!ai server corrections`."
        : "Indique un numéro valide avec `!ai corrections`.");
      return;
    }
    await message.reply(result.deleted
      ? "✅ Correction supprimée. Elle ne sera plus ajoutée au contexte ni aux futurs résumés."
      : "⚠️ La suppression n’a pas pu être confirmée.");
    return;
  }
  await message.reply(shared
    ? "Utilise `!ai server corrections [list|edit <numéro> <texte>|delete <numéro>]`."
    : "Utilise `!ai corrections [list|edit <numéro> <texte>|delete <numéro>]`.");
}

export async function handlePersonalCorrectionsCommand(
  message: Message,
  args: string[],
): Promise<void> {
  const scope = message.guildId ?? "direct-message";
  if (await getMemoryConsent(message.author.id) !== "accepted") {
    await message.reply("La mémoire personnelle n’est pas activée. Aucune correction ne sera affichée ou utilisée.");
    return;
  }
  try {
    const memory = await conversationMemoryRepository.read(scope, message.author.id);
    if (!memory?.enabled) {
      await message.reply("Active d’abord la mémoire dans ce contexte avec `!ai memory auto on`.");
      return;
    }
    await manageCorrections(message, args, scope, message.author.id, memory.revision, false);
  } catch {
    await message.reply("⚠️ L’état de la mémoire est indisponible. Réessaie plus tard.");
  }
}

export async function handleServerCorrectionsCommand(
  message: Message,
  args: string[],
  language: UserLang,
): Promise<void> {
  if (!message.guildId || !canManageSharedCorrections(
    Boolean(message.guildId),
    Boolean(message.member?.permissions.has(PermissionFlagsBits.ManageGuild)),
  )) {
    await message.reply(language === "fr"
      ? "❌ Seuls les administrateurs peuvent gérer les corrections partagées du serveur."
      : "❌ Only server administrators can manage shared corrections.");
    return;
  }
  try {
    const memory = await conversationMemoryRepository.read(message.guildId, COLLECTIVE_MEMORY_USER_ID);
    if (!memory?.enabled) {
      await message.reply("Active d’abord la mémoire collective avec `!ai server memory auto on`.");
      return;
    }
    await manageCorrections(message, args, message.guildId, COLLECTIVE_MEMORY_USER_ID, memory.revision, true);
  } catch {
    await message.reply("⚠️ L’état de la mémoire collective est indisponible. Réessaie plus tard.");
  }
}

export async function getActivePersonalCorrectionContext(
  scope: string,
  userId: string,
  memoryEpoch: string,
): Promise<string> {
  const result = await getAiCorrections(scope, userId);
  if (!result.ok) return "";
  const entries = activeCorrections(result.entries, memoryEpoch);
  return formatPersonalCorrectionContext(entries.map((entry) => entry.text));
}

export async function getActiveSharedCorrectionContext(
  guildId: string,
  memoryEpoch: string,
): Promise<string> {
  const result = await getAiCorrections(guildId, COLLECTIVE_MEMORY_USER_ID);
  if (!result.ok) return "";
  const entries = activeCorrections(result.entries, memoryEpoch);
  return formatSharedCorrectionContext(entries.flatMap((entry) => entry.source
    ? [{
        text: entry.text,
        authorId: entry.source.authorId,
        authorName: entry.source.authorName,
        sourceUrl: entry.source.messageUrl,
      }]
    : []));
}
