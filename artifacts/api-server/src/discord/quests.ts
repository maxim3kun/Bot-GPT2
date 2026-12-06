import { type Client, type Message, type MessageReaction, type User, type ButtonInteraction, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, escapeMarkdown, type TextChannel } from "discord.js";
import OpenAI from "openai";
import { randomUUID } from "node:crypto";
import { logger } from "../lib/logger.js";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { isDbReady, patchUserData, getAllUserDocs } from "../lib/db.js";
import { USER_LANG_NAMES, type UserLang } from "./user-lang-store.js";
import { getEffectiveLanguage } from "./effective-language.js";
import { addBotSectionBrand, BOT_EMBED_COLORS, safeEmbedName } from "./bot-visual-style.js";
import { detectUserLanguage } from "./ai-language-guard.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(__dirname, "../../data");
const DATA_FILE = join(DATA_DIR, "quests.json");

// ── Types ─────────────────────────────────────────────────────────────────────

export interface Quest {
  id: number;
  title: string;
  description: string;
  difficulty: "easy" | "medium" | "hard";
  points: number;
  completed: boolean;
  completedAt?: string;
}

export interface UserProfile {
  userId: string;
  username: string;
  quests: Quest[];
  totalPoints: number;
  completedCount: number;
  createdAt: string;
  notifyChannelId?: string;
  notifyGuildId?: string;
  bullying?: boolean;
  lastRemindedDate?: string;
  lastRemindedHour?: number;
  reminderHours?: number[];
  remindersDisabled?: boolean;
  reminderScheduleWeek?: string;
  reminderSchedule?: string[];
  reminderAttemptedSlots?: string[];
}

type QuestStore = Record<string, UserProfile>;
type QuestLanguageContext = Message | UserProfile;
function questLanguage(context: QuestLanguageContext) {
  return "author" in context
    ? getEffectiveLanguage(context.guildId, context.author.id)
    : getEffectiveLanguage(context.notifyGuildId ?? null, context.userId);
}
function qt(context: QuestLanguageContext, english: string, french: string): string {
  return questLanguage(context) === "fr" ? french : english;
}
function questContentLanguage(message: Message, text: string): UserLang {
  const detected = detectUserLanguage(text);
  if (detected) return detected;
  const normalized = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (/\b(?:ameliore|ameliorer|mes quetes|les quetes|une quete|objectifs?|je veux|j'aimerais)\b/.test(normalized)) {
    return "fr";
  }
  return questLanguage(message);
}
function questText(language: string, english: string, french: string): string {
  return language === "fr" ? french : english;
}
const FRENCH_LEVELS = ["🌱 Novice", "⚡ Apprenti", "🔥 Aventurier", "⚔️ Guerrier", "🏆 Champion", "💎 Maître", "🌟 Expert", "👑 Légende", "🌌 Transcendant"];
const QUEST_POINTS: Record<Quest["difficulty"], number> = { easy: 10, medium: 25, hard: 50 };

export type NaturalQuestRequest =
  | { action: "add"; text: string }
  | { action: "edit"; text: string }
  | { action: "improve"; text: string };

/** Recognize only direct requests to manage the speaker's own personal quests. */
export function parseNaturalQuestRequest(input: string): NaturalQuestRequest | null {
  const text = input.trim().replace(/^<@!?\d+>\s*/, "").replace(/[?!.\s]+$/, "").trim();
  const polite = String.raw`(?:(?:s['’]il te plaît|stp|please)\s+)?`;
  const requestLead = String.raw`(?:(?:peux[- ]tu|pourrais[- ]tu|can you|could you)\s+|(?:j'aimerais que tu|je voudrais que tu|je veux que tu)\s+)?(?:me\s+)?`;
  const improve = new RegExp(
    `^${polite}${requestLead}(?:améliore|ameliore|améliorer|improve)\\s+(?:(?:mes|ma|mon|les|toutes?|tous|my|the|all|active|actives|current)\\s+){0,3}(?:quêtes?|objectifs?|quests?|goals?)\\b(?:\\s+(?:actives?|en cours|active|current))?$`,
    "iu",
  ).exec(text);
  if (improve) return { action: "improve", text };
  const add = new RegExp(
    `^${polite}${requestLead}(?:crée|cree|créer|ajoute|ajouter|make|create|add)(?:-moi|\\s+(?:moi|me))?\\s+(?:(?:une?|des?|plusieurs?|several|multiple|two|three|four|five|six|seven|eight|nine)\\s+)?(?:nouvelle?s?\\s+)?(?:quêtes?|objectifs?|quests?|goals?)\\b\\s*(?:(?:pour|sur|de|:|about|for)\\s*)?(.*)$`,
    "iu",
  ).exec(text);
  if (add) return { action: "add", text: add[1]!.trim() };

  const edit = new RegExp(
    `^${polite}${requestLead}(?:modifie|modifier|change|changer|ajuste|ajuster|réécris|reecris|edit|modify|change|adjust)(?:-moi|\\s+(?:moi|me))?\\s+(?:(?:ma|mes|la|les|une?|my|the)\\s+)?(?:quêtes?|objectifs?|quests?|goals?)\\b\\s*(?:(?:pour|afin de|sur|que|:|to|so)\\s*)?(.*)$`,
    "iu",
  ).exec(text);
  if (edit) return { action: "edit", text: edit[1]!.trim() || text };
  return null;
}

interface QuestEditDraft {
  id: number;
  before: Pick<Quest, "title" | "description" | "difficulty" | "points">;
  after: Pick<Quest, "title" | "description" | "difficulty" | "points">;
}

interface PendingQuestProposal {
  userId: string;
  expiresAt: number;
  kind: "add" | "edit" | "setup";
  language?: UserLang;
  quest?: Omit<Quest, "id">;
  quests?: Omit<Quest, "id">[];
  edits?: QuestEditDraft[];
}

const QUEST_PROPOSAL_TTL_MS = 5 * 60_000;
const pendingQuestProposals = new Map<string, PendingQuestProposal>();

/** Normalize newly generated quests without touching stored quests or earned XP. */
export function normalizeGeneratedQuest(value: unknown, id: number, fallbackGoal: string, language: string): Quest {
  const generated = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const clean = (item: unknown, limit: number) =>
    typeof item === "string" ? item.replace(/\s+/g, " ").trim().slice(0, limit) : "";
  const difficulty = (["easy", "medium", "hard"].includes(String(generated["difficulty"]))
    ? generated["difficulty"] : "medium") as Quest["difficulty"];
  const goal = clean(fallbackGoal, 240);
  const title = clean(generated["title"], 40) || goal.slice(0, 40)
    || (language === "fr" ? "Nouvelle quête" : "New quest");
  const description = clean(generated["description"], 240) || goal || title;
  return {
    id,
    title,
    description,
    difficulty,
    points: QUEST_POINTS[difficulty],
    completed: false,
  };
}

function hasUsableQuestDraft(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const draft = value as Record<string, unknown>;
  return typeof draft["title"] === "string" && draft["title"].trim().length >= 2
    && typeof draft["description"] === "string" && draft["description"].trim().length >= 12
    && ["easy", "medium", "hard"].includes(String(draft["difficulty"]));
}

function extractQuestDrafts(value: unknown): Record<string, unknown>[] | null {
  if (Array.isArray(value)) {
    return value.length > 0 && value.every(hasUsableQuestDraft) ? value : null;
  }
  if (!value || typeof value !== "object") return null;
  const response = value as Record<string, unknown>;
  if (Array.isArray(response["quests"])) {
    return response["quests"].length > 0 && response["quests"].every(hasUsableQuestDraft)
      ? response["quests"]
      : null;
  }
  if (hasUsableQuestDraft(response["quest"])) return [response["quest"]];
  return hasUsableQuestDraft(value) ? [response] : null;
}

export function countCompletedQuests(quests: readonly Pick<Quest, "completed">[]): number {
  return quests.filter(quest => quest.completed).length;
}

// ── Level system ──────────────────────────────────────────────────────────────

const LEVELS = [
  { level: 1, threshold: 0,     title: "🌱 Novice" },
  { level: 2, threshold: 100,   title: "⚡ Apprentice" },
  { level: 3, threshold: 250,   title: "🔥 Adventurer" },
  { level: 4, threshold: 500,   title: "⚔️ Warrior" },
  { level: 5, threshold: 1000,  title: "🏆 Champion" },
  { level: 6, threshold: 2000,  title: "💎 Master" },
  { level: 7, threshold: 3500,  title: "🌟 Expert" },
  { level: 8, threshold: 6000,  title: "👑 Legend" },
  { level: 9, threshold: 10000, title: "🌌 Transcendent" },
];

function getLevelInfo(points: number, language = "en") {
  let current = LEVELS[0]!;
  for (const lvl of LEVELS) {
    if (points >= lvl.threshold) current = lvl;
  }
  const nextIdx = LEVELS.findIndex(l => l.level === current.level) + 1;
  const next = LEVELS[nextIdx] ?? null;
  return {
    ...current, title: language === "fr" ? FRENCH_LEVELS[current.level - 1]! : current.title,
    next: next ? { ...next, title: language === "fr" ? FRENCH_LEVELS[next.level - 1]! : next.title } : null,
  };
}

// ── In-memory store ───────────────────────────────────────────────────────────

let store: QuestStore = {};

/** Load from local JSON file (fallback when MongoDB is unavailable). */
function loadFromJson(): void {
  try {
    if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
    if (existsSync(DATA_FILE)) {
      store = JSON.parse(readFileSync(DATA_FILE, "utf-8")) as QuestStore;
    }
  } catch (err) {
    logger.error({ err }, "Failed to load quest store from JSON");
  }
}

/** Persist a single user profile. Uses MongoDB when available, JSON file as fallback. */
function persistUser(userId: string): void {
  const profile = store[userId];
  if (!profile) return;
  if (isDbReady()) {
    patchUserData(userId, { questProfile: profile as unknown as Record<string, unknown> })
      .catch(err => logger.error({ err, userId }, "Failed to persist quest profile to MongoDB"));
  } else {
    try {
      if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
      writeFileSync(DATA_FILE, JSON.stringify(store, null, 2), "utf-8");
    } catch (err) {
      logger.error({ err }, "Failed to save quest store to JSON");
    }
  }
}

/** Initialise the quest store. Call this at startup before handling any commands. */
export async function initQuestStore(): Promise<void> {
  if (!isDbReady()) {
    loadFromJson();
    logger.info({ count: Object.keys(store).length }, "Quest store loaded from JSON (no MongoDB)");
    return;
  }
  const users = await getAllUserDocs();
  for (const { data } of users) {
    if (data.questProfile && data.discordId) {
      const profile = data.questProfile as unknown as UserProfile;
      store[data.discordId] = { ...profile, userId: data.discordId };
    }
  }
  logger.info({ count: Object.keys(store).length }, "Quest store loaded from MongoDB");
}

function getProfile(userId: string, username: string): UserProfile {
  if (!store[userId]) {
    store[userId] = {
      userId,
      username,
      quests: [],
      totalPoints: 0,
      completedCount: 0,
      createdAt: new Date().toISOString(),
    };
  }
  store[userId]!.username = username;
  return store[userId]!;
}

function recordChannel(profile: UserProfile, message: Message) {
  if (message.guildId && message.channelId) {
    profile.notifyChannelId = message.channelId;
    profile.notifyGuildId = message.guildId;
  }
}

// ── Reminder messages ─────────────────────────────────────────────────────────

const NORMAL_REMINDERS = [
  (name: string, n: number) => `Hey ${name}! 👋 You still have **${n} quest${n > 1 ? "s" : ""}** pending. You got this! 💪`,
  (name: string, n: number) => `📋 Reminder for ${name}: **${n} quest${n > 1 ? "s" : ""}** are waiting for you. Small steps, big results! 🚀`,
  (name: string, n: number) => `⏰ ${name}, just a friendly nudge — **${n} quest${n > 1 ? "s" : ""}** left to complete today. Keep going! 🌟`,
  (name: string, n: number) => `✨ ${name}, your goals don't complete themselves! **${n} quest${n > 1 ? "s" : ""}** still pending — let's get to it! 🎯`,
];

const BULLY_REMINDERS = [
  (name: string, n: number) => `${name}. **${n} quest${n > 1 ? "s" : ""}** still untouched. Nobody's going to do them for you. Get off your ass.`,
  (name: string, n: number) => `Still **${n} quest${n > 1 ? "s" : ""}** pending, ${name}? Every hour you wait is an hour you'll never get back. Tick tock.`,
  (name: string, n: number) => `${name}, your future self is watching you right now. They're not impressed. **${n} quest${n > 1 ? "s" : ""}** still undone.`,
  (name: string, n: number) => `Reminder for ${name}: **${n} quest${n > 1 ? "s" : ""}** left. Excuses are free. Results cost effort. Which one are you choosing?`,
  (name: string, n: number) => `${name}. **${n} quest${n > 1 ? "s" : ""}**. Still waiting. The version of you that actually does things is embarrassed right now.`,
  (name: string, n: number) => `Hey ${name} — **${n} thing${n > 1 ? "s" : ""}** you said mattered to you. Still not done. Funny how that works.`,
  (name: string, n: number) => `${name}, you set these goals yourself. Nobody forced you. **${n} quest${n > 1 ? "s" : ""}** pending. Don't betray your own ambitions.`,
];

function pickRandom<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)]!;
}
function reminderFallback(profile: UserProfile, count: number): string {
  if (questLanguage(profile) === "fr") return profile.bullying
    ? `Il reste **${count} quête(s)** à terminer. Tu as choisi ces objectifs : passe à l’action, un pas à la fois !`
    : `Petit rappel : **${count} quête(s)** t’attendent. Chaque petit progrès compte ! 🌟`;
  return pickRandom(profile.bullying ? BULLY_REMINDERS : NORMAL_REMINDERS)(profile.username, count);
}

// ── Embed builder ─────────────────────────────────────────────────────────────

const DIFF_EMOJI: Record<string, string> = { easy: "🟢", medium: "🟡", hard: "🔴" };
const QUEST_NUMS = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣", "8️⃣", "9️⃣"];

export function buildQuestEmbed(profile: UserProfile, language = questLanguage(profile)): EmbedBuilder {
  const fr = language === "fr";
  const lvl = getLevelInfo(profile.totalPoints, language);
  const done = profile.quests.filter(q => q.completed).length;

  const embed = addBotSectionBrand(
    new EmbedBuilder()
      .setTitle(fr ? `🗺️ Quêtes de ${safeEmbedName(profile.username, 70)}` : `🗺️ ${safeEmbedName(profile.username, 70)}'s Quests`)
      .setColor(BOT_EMBED_COLORS.quests),
    fr ? "Quêtes" : "Quests",
    fr,
  );

  if (profile.quests.length === 0) {
    embed.setDescription(fr ? "Aucune quête pour le moment ! Utilise `!quest start` pour définir tes objectifs. 🚀" : "No quests yet! Use `!quest start` to set your goals. 🚀");
  } else {
    const lines = profile.quests.map((q, i) => {
      const num = q.completed ? "✅" : (QUEST_NUMS[i] ?? `${i + 1}.`);
      const safeTitle = escapeMarkdown(safeEmbedName(q.title, 60));
      const title = q.completed ? `~~${safeTitle}~~` : `**${safeTitle}**`;
      const description = typeof q.description === "string" ? q.description.trim().replace(/\s+/g, " ") : "";
      const detail = description
        ? `\n> ${escapeMarkdown(safeEmbedName(description, 110))}${description.length > 110 ? "…" : ""}`
        : "";
      return `${num} ${DIFF_EMOJI[q.difficulty] ?? "⬜"} ${title} · *${q.points} XP*${detail}`;
    });
    embed.setDescription(lines.join("\n"));
    if (profile.quests.some(q => !q.completed)) {
      embed.addFields({ name: "\u200b", value: fr ? "💡 Réagis avec le numéro pour terminer une quête !" : "💡 React with the number to mark a quest as done!", inline: false });
    }
  }

  embed.addFields(
    { name: fr ? "Niveau" : "Level", value: `${lvl.title} (${fr ? "Niv." : "Lv."} ${lvl.level})`, inline: true },
    { name: "Total XP", value: `${profile.totalPoints} pts`, inline: true },
    { name: fr ? "Terminées" : "Done", value: `${done}/${profile.quests.length}`, inline: true },
  );

  const bullyStatus = profile.bullying ? (fr ? "🔥 Mode exigeant activé" : "🔥 Bully mode ON") : (fr ? "💬 Rappels bienveillants" : "💬 Normal reminders");
  if (lvl.next) {
    const range = lvl.next.threshold - lvl.threshold;
    const progress = Math.min(10, Math.round(((profile.totalPoints - lvl.threshold) / range) * 10));
    const bar = "█".repeat(progress) + "░".repeat(10 - progress);
    embed.setFooter({ text: `[${bar}] ${lvl.next.threshold - profile.totalPoints} XP → ${lvl.next.title} · ${bullyStatus}` });
  } else {
    embed.setFooter({ text: `${fr ? "🌌 Niveau maximum atteint !" : "🌌 Max level reached!"} · ${bullyStatus}` });
  }

  return embed;
}

function proposalButtons(token: string, language: string) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`quest_proposal:confirm:${token}`)
      .setLabel(language === "fr" ? "Confirmer" : "Confirm")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`quest_proposal:cancel:${token}`)
      .setLabel(language === "fr" ? "Annuler" : "Cancel")
      .setStyle(ButtonStyle.Secondary),
  );
}

async function presentQuestProposal(
  message: Message,
  proposal: Omit<PendingQuestProposal, "userId" | "expiresAt">,
): Promise<void> {
  const language = proposal.language ?? questLanguage(message);
  const token = randomUUID().replaceAll("-", "").slice(0, 20);
  for (const [key, value] of pendingQuestProposals) {
    if (value.expiresAt <= Date.now()) pendingQuestProposals.delete(key);
  }
  pendingQuestProposals.set(token, {
    ...proposal,
    userId: message.author.id,
    expiresAt: Date.now() + QUEST_PROPOSAL_TTL_MS,
  });

  const embed = addBotSectionBrand(new EmbedBuilder()
    .setColor(proposal.kind === "edit" ? BOT_EMBED_COLORS.warning : BOT_EMBED_COLORS.quests)
    .setTitle(proposal.kind === "edit"
      ? questText(language, "✏️ Proposed changes", "✏️ Modifications proposées")
      : proposal.kind === "setup"
        ? questText(language, "🎯 Quest plan", "🎯 Plan de quêtes")
        : questText(language, "🎯 New quest proposal", "🎯 Nouvelle quête proposée"))
    .setDescription(questText(
      language,
      "Check the success condition and XP. Nothing changes until you confirm.",
      "Vérifie le résultat attendu et les XP. Rien ne change avant ta confirmation.",
    )),
    language === "fr" ? "QUÊTES" : "QUESTS",
    language === "fr");

  if (proposal.kind === "add" && (proposal.quest || proposal.quests?.length)) {
    const quests = proposal.quests ?? (proposal.quest ? [proposal.quest] : []);
    for (const [index, quest] of quests.entries()) {
      embed.addFields({
        name: `${quests.length > 1 ? `${index + 1}. ` : ""}${quest.title}`,
        value: `${quest.description.slice(0, 760) || "—"}\n\n${DIFF_EMOJI[quest.difficulty]} ${questText(language, quest.difficulty, ({ easy: "facile", medium: "moyenne", hard: "difficile" })[quest.difficulty])} · **${quest.points} XP**`,
        inline: false,
      });
    }
  } else if (proposal.kind === "setup") {
    for (const [index, quest] of (proposal.quests ?? []).entries()) {
      embed.addFields({
        name: `${index + 1}. ${quest.title}`,
        value: `${quest.description.slice(0, 760) || "—"}\n\n${DIFF_EMOJI[quest.difficulty]} ${questText(language, quest.difficulty, ({ easy: "facile", medium: "moyenne", hard: "difficile" })[quest.difficulty])} · **${quest.points} XP**`,
        inline: false,
      });
    }
  } else {
    for (const edit of (proposal.edits ?? []).slice(0, 9)) {
      const changes = [
        edit.before.title !== edit.after.title ? `**${edit.before.title}** → **${edit.after.title}**` : `**${edit.after.title}**`,
        edit.before.description !== edit.after.description
          ? `${questText(language, "Before", "Avant")} : ${edit.before.description}\n${questText(language, "After", "Après")} : ${edit.after.description}`
          : edit.after.description,
        edit.before.difficulty !== edit.after.difficulty || edit.before.points !== edit.after.points
          ? `${DIFF_EMOJI[edit.before.difficulty]} ${edit.before.points} XP → ${DIFF_EMOJI[edit.after.difficulty]} ${edit.after.points} XP`
          : `${DIFF_EMOJI[edit.after.difficulty]} ${edit.after.points} XP`,
      ].filter(Boolean).join("\n");
      embed.addFields({ name: `#${edit.id}`, value: changes.slice(0, 1024), inline: false });
    }
  }

  await message.reply({
    embeds: [embed],
    components: [proposalButtons(token, language)],
    allowedMentions: { parse: [] },
  });
}

async function chooseQuestReminderStyle(
  channel: TextChannel,
  profile: UserProfile,
  userId: string,
  language: string,
): Promise<void> {
  const prompt = language === "fr"
    ? `⚡ Choisis le ton de tes rappels. Jusqu’à ${MAX_WEEKLY_QUEST_REMINDERS} rappels par semaine, à des horaires variables.\n🔥 **Exigeant** · direct et sans détour\n💬 **Bienveillant** · positif et encourageant`
    : `⚡ Choose your reminder tone. Up to ${MAX_WEEKLY_QUEST_REMINDERS} reminders per week at varied times.\n🔥 **Firm** · direct and no-nonsense\n💬 **Supportive** · positive and encouraging`;
  const modeMessage = await channel.send({ content: prompt, allowedMentions: { parse: [] } });
  await modeMessage.react("🔥").catch(() => null);
  await modeMessage.react("💬").catch(() => null);
  const collected = await modeMessage.awaitReactions({
    filter: (reaction: MessageReaction, user: User) =>
      ["🔥", "💬"].includes(reaction.emoji.name ?? "") && user.id === userId,
    max: 1,
    time: 30_000,
  }).catch(() => null);
  profile.bullying = collected?.first()?.emoji?.name === "🔥";
  persistUser(profile.userId);
  await modeMessage.edit(language === "fr"
    ? profile.bullying ? "🔥 **Mode exigeant activé.**" : "💬 **Mode bienveillant activé.**"
    : profile.bullying ? "🔥 **Firm reminders enabled.**" : "💬 **Supportive reminders enabled.**",
  ).catch(() => null);
}

export async function handleQuestProposalButton(interaction: ButtonInteraction): Promise<void> {
  const match = /^quest_proposal:(confirm|cancel):([a-f0-9]{20})$/i.exec(interaction.customId);
  if (!match) return;
  const [, action, token] = match;
  const proposal = pendingQuestProposals.get(token!);
  if (!proposal || proposal.expiresAt <= Date.now()) {
    pendingQuestProposals.delete(token!);
    await interaction.reply({
      content: getEffectiveLanguage(interaction.guildId, interaction.user.id) === "fr"
        ? "Cette proposition a expiré. Relance ta demande."
        : "This proposal expired. Send your request again.",
      ephemeral: true,
    });
    return;
  }
  if (proposal.userId !== interaction.user.id) {
    await interaction.reply({
      content: getEffectiveLanguage(interaction.guildId, interaction.user.id) === "fr"
        ? "🔒 Seule la personne qui a demandé cette quête peut répondre."
        : "🔒 Only the person who requested this quest can respond.",
      ephemeral: true,
    });
    return;
  }

  pendingQuestProposals.delete(token!);
  if (action === "cancel") {
    await interaction.update({
      content: getEffectiveLanguage(interaction.guildId, interaction.user.id) === "fr"
        ? "❌ Proposition annulée. Aucune quête n’a été modifiée."
        : "❌ Proposal cancelled. No quests were changed.",
      embeds: [],
      components: [],
      allowedMentions: { parse: [] },
    });
    return;
  }

  const profile = store[proposal.userId];
  if (!profile) {
    await interaction.update({
      content: "❌ Ce profil de quêtes n’est plus disponible.",
      embeds: [],
      components: [],
      allowedMentions: { parse: [] },
    });
    return;
  }

  if (proposal.kind === "add" && (proposal.quest || proposal.quests?.length)) {
    const quests = proposal.quests ?? (proposal.quest ? [proposal.quest] : []);
    if (profile.quests.length + quests.length > 9) {
      await interaction.update({
        content: getEffectiveLanguage(interaction.guildId, interaction.user.id) === "fr"
          ? "Tu n’as plus assez de places pour toutes ces quêtes. Aucune n’a été ajoutée."
          : "There isn't enough room for all these quests. None were added.",
        embeds: [],
        components: [],
        allowedMentions: { parse: [] },
      });
      return;
    }
    let id = Math.max(0, ...profile.quests.map(quest => quest.id));
    profile.quests.push(...quests.map(quest => ({ ...quest, id: ++id, completed: false })));
    persistUser(profile.userId);
  } else if (proposal.kind === "setup") {
    const quests = (proposal.quests ?? []).slice(0, Math.max(0, 9 - profile.quests.length));
    if (profile.quests.length > 0 || quests.length === 0) {
      await interaction.update({
        content: (proposal.language ?? getEffectiveLanguage(interaction.guildId, interaction.user.id)) === "fr"
          ? "Tes quêtes ont changé depuis cette proposition. Rien n’a été ajouté. Relance `!quest start` pour les revoir."
          : "Your quests changed after this proposal. Nothing was added. Run `!quest start` to review them again.",
        embeds: [],
        components: [],
        allowedMentions: { parse: [] },
      });
      return;
    }
    profile.quests = quests.map((quest, index) => ({ ...quest, id: index + 1, completed: false }));
    persistUser(profile.userId);
  } else {
    let changed = 0;
    for (const edit of proposal.edits ?? []) {
      const current = profile.quests.find(quest => quest.id === edit.id);
      if (!current || current.completed ||
        current.title !== edit.before.title ||
        current.description !== edit.before.description ||
        current.difficulty !== edit.before.difficulty ||
        current.points !== edit.before.points) continue;
      current.title = edit.after.title;
      current.description = edit.after.description;
      current.difficulty = edit.after.difficulty;
      current.points = edit.after.points;
      changed += 1;
    }
    if (changed === 0) {
      await interaction.update({
        content: getEffectiveLanguage(interaction.guildId, interaction.user.id) === "fr"
          ? "Aucune modification appliquée : les quêtes visées ont changé ou sont déjà terminées. Relance ta demande."
          : "No changes were applied: the selected quests changed or are already completed. Send your request again.",
        embeds: [],
        components: [],
        allowedMentions: { parse: [] },
      });
      return;
    }
    persistUser(profile.userId);
  }

  const language = proposal.language ?? getEffectiveLanguage(interaction.guildId, interaction.user.id);
  const french = language === "fr";
  await interaction.update({
    content: proposal.kind === "setup"
      ? (french ? "✅ Tes quêtes sont enregistrées." : "✅ Your quests are saved.")
      : proposal.kind === "add" && (proposal.quests?.length ?? 0) > 1
        ? (french ? "✅ Tes quêtes sont enregistrées." : "✅ Your quests are saved.")
      : (french ? "✅ C’est enregistré. Ton XP déjà acquis reste inchangé." : "✅ Saved. Your XP already earned is unchanged."),
    embeds: [buildQuestEmbed(profile, french ? "fr" : "en")],
    components: [],
    allowedMentions: { parse: [] },
  });
  if (proposal.kind === "setup") {
    const channel = interaction.channel;
    if (channel?.isTextBased() && "isSendable" in channel && channel.isSendable()) {
      const textChannel = channel as TextChannel;
      for (let index = 0; index < profile.quests.length; index += 1) {
        await interaction.message.react(QUEST_NUMS[index]!).catch(() => null);
      }
      attachReactionCollector(interaction.message, profile, textChannel);
      await chooseQuestReminderStyle(textChannel, profile, interaction.user.id, language);
    }
  }
}

// ── Internal helpers ──────────────────────────────────────────────────────────

function awardQuest(profile: UserProfile, idx: number, language = questLanguage(profile)): { leveledUp: boolean; newLevel: ReturnType<typeof getLevelInfo> } {
  const quest = profile.quests[idx]!;
  const prevLevel = getLevelInfo(profile.totalPoints, language).level;
  quest.completed = true;
  quest.completedAt = new Date().toISOString();
  profile.totalPoints += quest.points;
  profile.completedCount += 1;
  const newLevel = getLevelInfo(profile.totalPoints, language);
  return { leveledUp: newLevel.level > prevLevel, newLevel };
}

function attachReactionCollector(questMsg: Message, profile: UserProfile, channel: TextChannel) {
  const collector = questMsg.createReactionCollector({
    filter: (r, u) => !u.bot && u.id === profile.userId && QUEST_NUMS.includes(r.emoji.name ?? ""),
    idle: 30 * 60 * 1000,
  });

  collector.on("collect", async (reaction, user) => {
    const idx = QUEST_NUMS.indexOf(reaction.emoji.name ?? "");
    if (idx < 0 || idx >= profile.quests.length) return;
    if (profile.quests[idx]!.completed) {
      await reaction.users.remove(user.id).catch(() => null);
      return;
    }

    const { leveledUp, newLevel } = awardQuest(profile, idx, getEffectiveLanguage(channel.guildId, profile.userId));
    persistUser(profile.userId);

    const quest = profile.quests[idx]!;
    await reaction.users.remove(user.id).catch(() => null);
    await questMsg.edit({ embeds: [buildQuestEmbed(profile, getEffectiveLanguage(channel.guildId, profile.userId))] }).catch(() => null);

    const notify = new EmbedBuilder()
      .setDescription(qt(profile, `✅ <@${user.id}> completed **${quest.title}** — +${quest.points} XP!`, `✅ <@${user.id}> a terminé **${quest.title}** — +${quest.points} XP !`))
      .setColor(0x2ecc71);

    if (leveledUp) {
      notify.setTitle(qt(profile, `🎊 Level Up! → ${newLevel.title} (Lv. ${newLevel.level})`, `🎊 Nouveau niveau ! → ${newLevel.title} (Niv. ${newLevel.level})`));
    }

    await channel.send({ embeds: [notify] }).catch(() => null);
  });
}

// ── Weekly reminder scheduler ─────────────────────────────────────────────────

export const MAX_WEEKLY_QUEST_REMINDERS = 3;
const REMINDER_HOURS = Array.from({ length: 14 }, (_, i) => i + 8); // 08:00–21:59 UTC
const REMINDER_DELIVERY_GRACE_MS = 15 * 60 * 1000;

export function getQuestReminderWeekKey(date: Date): string {
  const monday = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const daysSinceMonday = (monday.getUTCDay() + 6) % 7;
  monday.setUTCDate(monday.getUTCDate() - daysSinceMonday);
  return monday.toISOString().slice(0, 10);
}

/** Select up to three distinct future days and random daytime slots for this UTC week. */
export function createQuestReminderSchedule(now: Date, random: () => number = Math.random): string[] {
  const weekStart = new Date(`${getQuestReminderWeekKey(now)}T00:00:00.000Z`);
  const eligibleDays: Array<{ date: Date; hours: number[] }> = [];
  for (let offset = 0; offset < 7; offset++) {
    const date = new Date(weekStart);
    date.setUTCDate(date.getUTCDate() + offset);
    const dateStr = date.toISOString().slice(0, 10);
    const todayStr = now.toISOString().slice(0, 10);
    if (dateStr < todayStr) continue;
    const hours = REMINDER_HOURS.filter(hour =>
      dateStr !== todayStr || hour > now.getUTCHours(),
    );
    if (hours.length > 0) eligibleDays.push({ date, hours });
  }
  if (eligibleDays.length === 0) return [];

  for (let i = eligibleDays.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [eligibleDays[i], eligibleDays[j]] = [eligibleDays[j]!, eligibleDays[i]!];
  }
  const count = 1 + Math.floor(random() * Math.min(MAX_WEEKLY_QUEST_REMINDERS, eligibleDays.length));
  return eligibleDays.slice(0, count).map(({ date, hours }) => {
    const hour = hours[Math.floor(random() * hours.length)]!;
    const minute = Math.floor(random() * 60);
    date.setUTCHours(hour, minute, 0, 0);
    return date.toISOString();
  }).sort();
}

async function persistUserNow(userId: string): Promise<void> {
  const profile = store[userId];
  if (!profile) return;
  if (isDbReady()) {
    await patchUserData(userId, { questProfile: profile as unknown as Record<string, unknown> });
    return;
  }
  try {
    if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(DATA_FILE, JSON.stringify(store, null, 2), "utf-8");
  } catch (err) {
    logger.error({ err }, "Failed to save quest store to JSON");
    throw err;
  }
}

export async function handleQuestReminderButton(interaction: ButtonInteraction): Promise<void> {
  const targetId = interaction.customId.slice("quest_reminder_disable:".length);
  if (!targetId || targetId !== interaction.user.id) {
    const french = getEffectiveLanguage(interaction.guildId, interaction.user.id) === "fr";
    await interaction.reply({
      content: french
        ? "🔒 Seule la personne concernée peut désactiver ses rappels."
        : "🔒 Only the recipient can disable these reminders.",
      ephemeral: true,
    });
    return;
  }
  const profile = store[targetId];
  if (!profile) {
    await interaction.reply({ content: "❌ Ce profil de quêtes n’est plus disponible.", ephemeral: true });
    return;
  }
  profile.remindersDisabled = true;
  await persistUserNow(targetId);
  const disabled = questLanguage(profile) === "fr"
    ? "🔕 Tes rappels de quêtes sont désactivés."
    : "🔕 Your quest reminders are disabled.";
  await interaction.reply({ content: disabled, ephemeral: true });
  await interaction.message.edit({ components: [] }).catch(() => null);
}

let reminderCycleRunning = false;

export async function runQuestReminderCycle(client: Client, openai: OpenAI | null, now = new Date()): Promise<void> {
  if (reminderCycleRunning) return;
  reminderCycleRunning = true;
  try {
    const weekKey = getQuestReminderWeekKey(now);
    for (const profile of Object.values(store)) {
      if (!profile.notifyChannelId || profile.remindersDisabled) continue;
      const pending = profile.quests.filter(q => !q.completed);
      if (pending.length === 0) continue;

      if (profile.reminderScheduleWeek !== weekKey || !Array.isArray(profile.reminderSchedule)) {
        profile.reminderScheduleWeek = weekKey;
        profile.reminderSchedule = createQuestReminderSchedule(now);
        profile.reminderAttemptedSlots = [];
        await persistUserNow(profile.userId);
      }

      const attempted = new Set(profile.reminderAttemptedSlots ?? []);
      const dueSlots = profile.reminderSchedule
        .filter(slot => !attempted.has(slot) && Date.parse(slot) <= now.getTime())
        .sort();
      for (const slot of dueSlots) {
        // Mark a slot before delivery. A crash after Discord accepted the message
        // cannot cause the same reminder to be sent again after restart.
        attempted.add(slot);
        profile.reminderAttemptedSlots = [...attempted];
        await persistUserNow(profile.userId);

        if (now.getTime() - Date.parse(slot) > REMINDER_DELIVERY_GRACE_MS) continue;
        try {
          const channel = await client.channels.fetch(profile.notifyChannelId).catch(() => null);
          if (!channel?.isTextBased()) continue;

          let text: string;
          if (profile.bullying && openai) {
            const questTitles = pending.map(q => q.title).join(", ");
            const reminderLang = USER_LANG_NAMES[questLanguage(profile)] ?? "English";
            try {
              const res = await openai.chat.completions.create({
                model: "openai/gpt-oss-120b",
                messages: [
                  {
                    role: "system",
                    content:
                      "You are a brutally honest, tough-love accountability coach. " +
                      "Write ONE short punchy reminder (max 2 sentences, no hashtags) to push someone to complete their tasks. " +
                      "Be direct, harsh but not cruel — like a drill sergeant who actually cares. No emojis except at the end. " +
                      `Respond in ${reminderLang}.`,
                  },
                  { role: "user", content: `Name: ${profile.username}. Pending tasks: ${questTitles}` },
                ],
                temperature: 0.9,
                max_tokens: 120,
              });
              text = `<@${profile.userId}> ${res.choices[0]?.message?.content?.trim() || reminderFallback(profile, pending.length)}`;
            } catch {
              text = `<@${profile.userId}> ${reminderFallback(profile, pending.length)}`;
            }
          } else {
            text = `<@${profile.userId}> ${reminderFallback(profile, pending.length)}`;
          }

          const button = new ButtonBuilder()
            .setCustomId(`quest_reminder_disable:${profile.userId}`)
            .setEmoji("❌")
            .setStyle(ButtonStyle.Secondary);
          await (channel as TextChannel).send({
            content: text,
            components: [new ActionRowBuilder<ButtonBuilder>().addComponents(button)],
            allowedMentions: { users: [profile.userId] },
          });
          profile.lastRemindedDate = slot.slice(0, 10);
          profile.lastRemindedHour = new Date(slot).getUTCHours();
          persistUser(profile.userId);
          logger.info({ userId: profile.userId, slot, bullying: !!profile.bullying }, "Quest reminder sent");
        } catch (err) {
          logger.error({ err, userId: profile.userId }, "Failed to send quest reminder");
        }
        // At most one reminder per person per scheduler pass, even after downtime.
        break;
      }
    }
  } finally {
    reminderCycleRunning = false;
  }
}

export function startQuestReminders(client: Client, openai: OpenAI | null): void {
  setInterval(() => {
    void runQuestReminderCycle(client, openai).catch(err => logger.error({ err }, "Quest reminder cycle failed"));
  }, 30_000);
}

// ── Public commands ───────────────────────────────────────────────────────────

export async function startQuestSetup(message: Message, openai: OpenAI | null): Promise<void> {
  if (!message.channel.isTextBased() || !message.channel.isSendable()) return;
  if (!openai) {
    await message.reply(
      qt(message, "❌ The AI quest creator isn't available right now.\n" +
      "You can still add quests manually with `!quest add <goal>` ➕\n" +
      "Or view your existing quests with `!quest list` 📋", "❌ La création de quêtes par IA est indisponible.\nAjoute une quête avec `!quest add <objectif>` ou consulte `!quest list`."),
    );
    return;
  }

  const profile = getProfile(message.author.id, message.author.displayName ?? message.author.username);
  recordChannel(profile, message);
  persistUser(profile.userId);

  // If the user already has quests, show them instead of re-running setup
  if (profile.quests.length > 0) {
    const embed = buildQuestEmbed(profile, questLanguage(message));
    const questMsg = await message.reply({
      content: qt(message, "✅ You already have quests set up! Here's your current list:", "✅ Tu as déjà des quêtes ! Voici ta liste actuelle :"),
      embeds: [embed],
    });
    const activeIndices = profile.quests
      .map((q, i) => ({ q, i }))
      .filter(({ q }) => !q.completed)
      .map(({ i }) => i);
    for (const i of activeIndices) {
      await questMsg.react(QUEST_NUMS[i]!).catch(() => null);
    }
    if (activeIndices.length > 0) {
      attachReactionCollector(questMsg, profile, message.channel as TextChannel);
    }
    return;
  }

  const promptEmbed = new EmbedBuilder()
    .setTitle(qt(message, "🎯 Quest Setup", "🎯 Création des quêtes"))
    .setDescription(
      qt(message, "Tell me your goals and I'll turn them into epic quests!\n\n" +
      "What do you want to accomplish? *(work, fitness, projects, habits, learning...)*\n\n" +
      "You have **5 minutes** to reply. 📝", "Décris tes objectifs et je les transformerai en quêtes !\n\nQue veux-tu accomplir ? Travail, sport, projets, habitudes, apprentissage…\n\nTu as **5 minutes** pour répondre. 📝"),
    )
    .setColor(BOT_EMBED_COLORS.quests);

  await message.reply({ embeds: [promptEmbed] });

  let collected;
  try {
    collected = await message.channel.awaitMessages({
      filter: m => m.author.id === message.author.id,
      max: 1,
      time: 300_000,
    });
  } catch {
    await message.channel.send(qt(message, "⏰ No response received. Use `!quest start` when you're ready!", "⏰ Aucune réponse reçue. Relance `!quest start` quand tu veux !"));
    return;
  }

  if (collected.size === 0) {
    await message.channel.send(qt(message, "⏰ No response received. Use `!quest start` when you're ready!", "⏰ Aucune réponse reçue. Relance `!quest start` quand tu veux !"));
    return;
  }

  const userInput = collected.first()!.content;
  const generationLanguage = questContentLanguage(message, userInput);
  const userLang = USER_LANG_NAMES[generationLanguage] ?? "English";
  const waitMsg = await message.channel.send(qt(message, "⚙️ Creating your quests...", "⚙️ Création de tes quêtes…"));

  try {
    let goalWithClarification = userInput;
    let generatedQuests: unknown[] | null = null;
    for (let attempt = 0; attempt < 2 && !generatedQuests; attempt += 1) {
      const response = await openai.chat.completions.create({
        model: "openai/gpt-oss-120b",
        messages: [
          {
            role: "system",
            content:
              "You are a practical personal quest designer. Create quests only from the goals the user explicitly gave.\n" +
              "Return ONLY valid JSON with no markdown or surrounding text. Use either {\"action\":\"clarify\",\"question\":\"one short question\"} or {\"action\":\"ready\",\"quests\":[...]}.\n" +
              'Each quest: {"title":"max 40 chars","description":"one sentence, max 240 chars","difficulty":"easy|medium|hard","points":10|25|50}. Maximum 9 quests.\n' +
              "Every title and description must be entirely in the requested language. Keep the JSON keys and difficulty enum in English.\n" +
              "Each quest must describe one clear action and a checkable completion result, not vague advice. Make it realistic and small enough to complete. " +
              "Use only quantities, frequency, deadlines, tools, or places the user supplied. Do not invent goals, schedules, health assumptions, or personal facts. " +
              "If a goal is too vague to make a checkable task without guessing, ask one concise clarification instead of making up a target. " +
              "Do not split one goal into several quests unless the user explicitly named separate goals. " +
              "Difficulty must match the actual scope: easy=10 XP, medium=25 XP, hard=50 XP. Set points to that exact value.\n" +
              `Write all user-visible text in ${userLang}.`,
          },
          { role: "user", content: goalWithClarification },
        ],
        temperature: 0.35,
        max_tokens: 900,
      });
      const raw = response.choices[0]?.message?.content?.trim() ?? "";
      const arrayMatch = raw.match(/\[[\s\S]*\]/);
      const parsed: unknown = arrayMatch
        ? JSON.parse(arrayMatch[0])
        : parseQuestJson(raw);
      if (Array.isArray(parsed)) {
        generatedQuests = parsed;
        break;
      }
      const responseObject = parsed as Record<string, unknown> | null;
      if (responseObject?.["action"] === "clarify" && attempt === 0) {
        const question = typeof responseObject["question"] === "string" && responseObject["question"].trim()
          ? responseObject["question"].trim()
          : questText(generationLanguage, "What result would count as completing this goal?", "Quel résultat concret validerait cet objectif ?");
        const answer = await askQuestFollowup(message, question, true, "/quest start");
        if (!answer) return;
        goalWithClarification += `\nUser clarification: ${answer}`;
        continue;
      }
      if (responseObject?.["action"] === "ready" && Array.isArray(responseObject["quests"])) {
        generatedQuests = responseObject["quests"];
        break;
      }
      throw new Error("Quest generator did not return a valid draft");
    }
    if (!generatedQuests?.length) throw new Error("No quests in response");
    if (generatedQuests.slice(0, 9).some(quest => !hasUsableQuestDraft(quest))) {
      throw new Error("Quest generator returned an incomplete quest");
    }
    const quests = generatedQuests.slice(0, 9).map((quest, index) =>
      normalizeGeneratedQuest(quest, index + 1, goalWithClarification, generationLanguage),
    );

    await waitMsg.edit(questText(
      generationLanguage,
      "✅ I drafted a quest plan. Review the proposal below; nothing is saved until you confirm.",
      "✅ J’ai préparé un plan de quêtes. Vérifie la proposition ci-dessous; rien n’est enregistré avant ta confirmation.",
    ));
    await presentQuestProposal(message, { kind: "setup", quests, language: generationLanguage });

  } catch (err) {
    logger.error({ err }, "Quest setup error");
    await waitMsg.edit(questText(
      generationLanguage,
      "❌ I couldn't prepare a solid quest plan. Nothing was saved. Try `!quest start` again with clearer goals.",
      "❌ Je n’ai pas pu préparer un plan de quêtes fiable. Rien n’a été enregistré. Réessaie `!quest start` avec des objectifs plus précis.",
    ));
  }
}

export async function setReminderChannel(message: Message): Promise<void> {
  if (!message.guildId) {
    await message.reply(qt(message, "❌ This command must be used in a server channel, not in DMs.", "❌ Cette commande doit être utilisée dans un salon de serveur, pas en privé."));
    return;
  }

  const profile = getProfile(message.author.id, message.author.displayName ?? message.author.username);
  profile.notifyChannelId = message.channelId;
  profile.notifyGuildId = message.guildId;
  delete profile.remindersDisabled;
  persistUser(profile.userId);

  const pending = profile.quests.filter(q => !q.completed).length;
  const tip = profile.quests.length === 0
    ? qt(message, "\n💡 No quests yet — use `!quest start` to set your goals.", "\n💡 Aucune quête : utilise `!quest start` pour définir tes objectifs.")
    : "";

  await message.reply(
    qt(message, `✅ Reminders will be sent here → <#${message.channelId}>\n` +
    `⏰ **Schedule:** up to ${MAX_WEEKLY_QUEST_REMINDERS} reminders per week at varied days and times.\n` +
    `📋 **Pending:** ${pending} quest${pending !== 1 ? "s" : ""}${tip}`, `✅ Les rappels seront envoyés ici → <#${message.channelId}>\n⏰ **Fréquence :** jusqu’à ${MAX_WEEKLY_QUEST_REMINDERS} rappels par semaine à des jours et heures variables.\n📋 **À terminer :** ${pending} quête(s)${tip}`),
  );
}

export async function markAllQuestsDone(message: Message): Promise<void> {
  const profile = getProfile(message.author.id, message.author.displayName ?? message.author.username);
  const pending = profile.quests.filter(q => !q.completed);

  if (pending.length === 0) {
    await message.reply(qt(message, "✅ All quests are already completed!", "✅ Toutes les quêtes sont déjà terminées !"));
    return;
  }

  const confirmMsg = await message.reply(
    qt(message, `⚡ Mark all **${pending.length} remaining quest${pending.length > 1 ? "s" : ""}** as done? React ✅ to confirm (10s).`, `⚡ Terminer les **${pending.length} quête(s) restante(s)** ? Réagis ✅ pour confirmer (10 s).`),
  );
  await confirmMsg.react("✅").catch(() => null);

  const collected = await confirmMsg.awaitReactions({
    filter: (r, u) => r.emoji.name === "✅" && u.id === message.author.id,
    max: 1,
    time: 10_000,
  }).catch(() => null);

  if (!collected || collected.size === 0) {
    await confirmMsg.edit(qt(message, "❌ Cancelled.", "❌ Annulé."));
    return;
  }

  let totalGained = 0;
  let leveledUp = false;
  let finalLevel: ReturnType<typeof getLevelInfo> | null = null;

  for (let i = 0; i < profile.quests.length; i++) {
    if (!profile.quests[i]!.completed) {
      totalGained += profile.quests[i]!.points;
      const result = awardQuest(profile, i, questLanguage(message));
      if (result.leveledUp) { leveledUp = true; finalLevel = result.newLevel; }
    }
  }

  persistUser(profile.userId);

  const lvl = getLevelInfo(profile.totalPoints, questLanguage(message));
  const embed = addBotSectionBrand(new EmbedBuilder()
    .setColor(BOT_EMBED_COLORS.reward)
    .setTitle(leveledUp && finalLevel ? qt(message, `🎊 Level Up! → ${finalLevel.title} (Lv. ${finalLevel.level})`, `🎊 Nouveau niveau ! → ${finalLevel.title} (Niv. ${finalLevel.level})`) : qt(message, "✅ All Quests Completed!", "✅ Toutes les quêtes sont terminées !"))
    .setDescription(qt(message, `**${pending.length} quest${pending.length > 1 ? "s" : ""}** marked done — **+${totalGained} XP**`, `**${pending.length} quête(s)** terminée(s) — **+${totalGained} XP**`))
    .addFields(
      { name: "Total XP", value: `${profile.totalPoints} pts`, inline: true },
      { name: qt(message, "Level", "Niveau"), value: lvl.title, inline: true },
    ), questLanguage(message) === "fr" ? "RÉCOMPENSE" : "REWARD", questLanguage(message) === "fr");

  await confirmMsg.edit({ content: "", embeds: [embed] });
  await message.react("✅").catch(() => null);
}

export async function showQuestStats(message: Message): Promise<void> {
  const profile = getProfile(message.author.id, message.author.displayName ?? message.author.username);

  const today = new Date();
  const todayStr = today.toISOString().split("T")[0]!;

  const days: { label: string; dateStr: string }[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(today);
    d.setUTCDate(today.getUTCDate() - i);
    const dateStr = d.toISOString().split("T")[0]!;
    const label = d.toLocaleDateString(questLanguage(message), { weekday: "short", timeZone: "UTC" });
    days.push({ label, dateStr });
  }

  const byDay = new Map<string, { count: number; xp: number }>();
  for (const d of days) byDay.set(d.dateStr, { count: 0, xp: 0 });

  for (const quest of profile.quests) {
    if (!quest.completed || !quest.completedAt) continue;
    const dateStr = quest.completedAt.split("T")[0]!;
    const entry = byDay.get(dateStr);
    if (entry) { entry.count++; entry.xp += quest.points; }
  }

  const maxCount = Math.max(...[...byDay.values()].map(v => v.count), 1);
  const BAR_LEN = 8;

  let chart = "";
  let weekCount = 0;
  let weekXp = 0;

  for (const { label, dateStr } of days) {
    const { count, xp } = byDay.get(dateStr)!;
    const filled = count > 0 ? Math.max(1, Math.round((count / maxCount) * BAR_LEN)) : 0;
    const bar = "█".repeat(filled) + "░".repeat(BAR_LEN - filled);
    const isToday = dateStr === todayStr ? " ◀" : "";
    const detail = count > 0 ? `**${count}** ·${xp} XP` : "—";
    chart += `\`${label}\` \`${bar}\` ${detail}${isToday}\n`;
    weekCount += count; weekXp += xp;
  }

  let streak = 0;
  for (let i = days.length - 1; i >= 0; i--) {
    if (byDay.get(days[i]!.dateStr)!.count > 0) streak++;
    else break;
  }

  const lvl = getLevelInfo(profile.totalPoints, questLanguage(message));
  const nextXp = lvl.next ? `${lvl.next.threshold - profile.totalPoints} XP → ${lvl.next.title}` : qt(message, "Max level!", "Niveau maximum !");

  const embed = addBotSectionBrand(new EmbedBuilder()
    .setColor(BOT_EMBED_COLORS.quests)
    .setTitle(qt(message, `📊 Weekly Stats — ${safeEmbedName(profile.username, 70)}`, `📊 Statistiques de la semaine — ${safeEmbedName(profile.username, 70)}`))
    .setDescription(chart)
    .addFields(
      { name: qt(message, "This week", "Cette semaine"), value: qt(message, `${weekCount} quest${weekCount !== 1 ? "s" : ""} · ${weekXp} XP`, `${weekCount} quête(s) · ${weekXp} XP`), inline: true },
      { name: qt(message, "Streak", "Série"), value: streak > 0 ? qt(message, `🔥 ${streak} day${streak > 1 ? "s" : ""}`, `🔥 ${streak} jour(s)`) : "—", inline: true },
      { name: qt(message, "All time", "Au total"), value: qt(message, `${profile.completedCount} quests · ${profile.totalPoints} XP`, `${profile.completedCount} quêtes · ${profile.totalPoints} XP`), inline: true },
    )
    .setFooter({ text: `${qt(message, "Lv.", "Niv.")}${lvl.level} ${lvl.title} · ${nextXp}` }),
  questLanguage(message) === "fr" ? "STATISTIQUES" : "STATS", questLanguage(message) === "fr");

  await message.reply({ embeds: [embed] });
}

export async function setSchedule(message: Message, input: string): Promise<void> {
  const explanation = qt(
    message,
    `⏰ Quest reminders now run automatically on up to ${MAX_WEEKLY_QUEST_REMINDERS} varied days and times per week. Fixed hours are no longer used. Use ❌ on a reminder to stop them, or \`!quest remind\` in a server channel to enable them again.`,
    `⏰ Les rappels de quêtes sont désormais programmés automatiquement, jusqu’à ${MAX_WEEKLY_QUEST_REMINDERS} jours et heures variables par semaine. Les horaires fixes ne sont plus utilisés. Utilise ❌ sur un rappel pour les arrêter, ou \`!quest remind\` dans un salon serveur pour les réactiver.`,
  );
  await message.reply(explanation);
}

export function buildQuestCommandHelp(language: string, prefix = "!"): string {
  if (language === "fr") {
    return `📋 **Commandes de quêtes**\n\`${prefix}quest start\` · \`${prefix}quest add <objectif(s)>\` · \`${prefix}quest list\`\n\`${prefix}quest improve\` · \`${prefix}quest edit <demande>\` · \`${prefix}quest negotiate\`\n\`${prefix}quest done <N|all>\` · \`${prefix}quest profile\` · \`${prefix}quest stats\` · \`${prefix}quest remind\`\nTu peux demander plusieurs objectifs en une fois : l’IA les sépare et te montre toutes les quêtes avant de les enregistrer. Rien ne change avant ton clic sur **Confirmer**. Les quêtes terminées et l’XP acquis sont protégés. Les rappels sont irréguliers, jusqu’à trois par semaine.`;
  }
  return `📋 **Quest commands**\n\`${prefix}quest start\` · \`${prefix}quest add <goal(s)>\` · \`${prefix}quest list\`\n\`${prefix}quest improve\` · \`${prefix}quest edit <request>\` · \`${prefix}quest negotiate\`\n\`${prefix}quest done <N|all>\` · \`${prefix}quest profile\` · \`${prefix}quest stats\` · \`${prefix}quest remind\`\nYou can request several goals at once: AI separates them and previews every quest before saving. Nothing changes until you click **Confirm**. Completed quests and earned XP stay protected. Reminders are irregular, up to three per week.`;
}

interface QuestFlowOptions {
  details?: string;
  allowFollowup?: boolean;
}

function parseQuestJson(raw: string): Record<string, unknown> | null {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const parsed: unknown = JSON.parse(match[0]);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

async function askQuestFollowup(
  message: Message,
  question: string,
  allowFollowup: boolean,
  slashRetry: string,
): Promise<string | null> {
  if (!allowFollowup) {
    await message.reply(qt(
      message,
      `💬 ${question}\n\nAdd your detail with \`${slashRetry}\`. No quest was created or modified.`,
      `💬 ${question}\n\nAjoute ta précision avec \`${slashRetry}\`. Aucune quête n’a été créée ni modifiée.`,
    ));
    return null;
  }

  const channel = message.channel;
  if (!channel.isTextBased() || !channel.isSendable()) return null;
  const sendableChannel = channel as TextChannel;
  const prompt = await sendableChannel.send({
    content: `${question}\n\n${qt(message, "Reply directly to this message within 5 minutes. Nothing will be saved without your answer.", "Réponds directement à ce message dans les 5 minutes. Rien ne sera enregistré sans ta réponse.")}`,
    allowedMentions: { parse: [] },
  });
  const collected = await sendableChannel.awaitMessages({
    filter: (reply: Message) => reply.author.id === message.author.id && reply.reference?.messageId === prompt.id,
    max: 1,
    time: 300_000,
  }).catch(() => null);
  const answer = collected?.first()?.content?.trim();
  if (answer) return answer;
  await sendableChannel.send(qt(
    message,
    "⏰ Request expired. No quests were created or modified.",
    "⏰ Demande expirée. Aucune quête n’a été créée ni modifiée.",
  ));
  return null;
}

export async function addQuestWithCoach(
  message: Message,
  objective: string,
  openai: OpenAI | null,
  options: QuestFlowOptions = {},
): Promise<void> {
  if (!objective.trim()) {
    await message.reply(qt(
      message,
      "❓ What goal should I turn into a quest? Describe the action and the result that would count as done. Example: `!quest add Read 10 pages each evening`.",
      "❓ Quel objectif veux-tu transformer en quête ? Décris l’action et le résultat qui te ferait dire que c’est terminé. Exemple : `!quest add Lire 10 pages chaque soir`.",
    ));
    return;
  }

  if (!message.channel.isTextBased() || !message.channel.isSendable()) return;
  const profile = getProfile(message.author.id, message.author.displayName ?? message.author.username);
  recordChannel(profile, message);

  if (profile.quests.length >= 9) {
    await message.reply(qt(message, "❌ You already have 9 quests (max). Complete or reset some before adding more.", "❌ Tu as déjà 9 quêtes (maximum). Termine ou réinitialise des quêtes avant d’en ajouter."));
    return;
  }

  const allowFollowup = options.allowFollowup !== false;
  const availableSlots = 9 - profile.quests.length;
  const generationLanguage = questContentLanguage(message, [objective, options.details ?? ""].join("\n"));
  const userLangAdd = USER_LANG_NAMES[generationLanguage] ?? "English";
  const initialGoal = [objective.trim(), options.details?.trim()].filter(Boolean).join(
    generationLanguage === "fr" ? "\nPrécisions supplémentaires : " : "\nAdditional details: ",
  );

  try {
    let generationInput = initialGoal;
    let generated: unknown = null;
    if (openai) {
      const decision = await openai.chat.completions.create({
        model: "openai/gpt-oss-120b",
        messages: [
          {
            role: "system",
            content:
              "You are a practical personal quest coach. Identify each distinct quest the user requests; keep separate goals separate. Assess whether every goal has a clear, observable completion condition. " +
              "If any goal is ambiguous, return ONLY JSON: {\"action\":\"clarify\",\"question\":\"one short question\"}. " +
              "If clear enough, return ONLY JSON: {\"action\":\"ready\",\"quests\":[{\"title\":\"max 40 chars\",\"description\":\"max 240 chars\",\"difficulty\":\"easy|medium|hard\"}]}. For one quest, return a one-item array. " +
              `Return no more than ${availableSlots} quests. ` +
              `Write the title, description, and clarification entirely in ${userLangAdd}; keep JSON keys and difficulty values in English. ` +
              "Each quest must state one doable action and a checkable completion result, not generic advice. " +
              "Use only the user's stated goals. Do not invent deadlines, schedules, health facts, personal facts, or extra goals. " +
              "Each description must state an observable success condition. Difficulty is easy for 10 XP, medium for 25 XP, hard for 50 XP; the application assigns XP.",
          },
          { role: "user", content: initialGoal },
        ],
        temperature: 0.4,
        max_tokens: 220,
      });
      const decisionJson = parseQuestJson(decision.choices[0]?.message?.content?.trim() ?? "");
      if (!decisionJson) throw new Error("Invalid quest clarification response");
      if (decisionJson["action"] === "clarify") {
        const question = typeof decisionJson["question"] === "string" && decisionJson["question"].trim()
          ? decisionJson["question"].trim()
          : qt(message, "What concrete result would count as completing this goal?", "Quel résultat concret te ferait considérer cet objectif comme terminé ?");
        const answer = await askQuestFollowup(
          message,
          question,
          allowFollowup,
          `/quest action:add goal:${objective.slice(0, 80)} details:<ta précision>`,
        );
        if (!answer) return;
        generationInput = `${initialGoal}\n${generationLanguage === "fr" ? "Précision de l’utilisateur" : "User clarification"}: ${answer}`;
      } else if (decisionJson["action"] === "ready") {
        generated = decisionJson["quest"];
      } else {
        throw new Error("Unknown quest clarification action");
      }
    }

    if (!generated && openai) {
      const questRes = await openai.chat.completions.create({
        model: "openai/gpt-oss-120b",
        messages: [
          {
            role: "system",
            content:
              "Create one concrete, measurable, achievable personal quest for each distinct goal the user requested. Return ONLY valid JSON as {\"quests\":[{\"title\":\"<max 40 chars>\",\"description\":\"<observable completion condition, max 240 chars>\",\"difficulty\":\"easy|medium|hard\"}]}. " +
              `Return no more than ${availableSlots} quests. ` +
              `Write every user-visible word in ${userLangAdd}; keep JSON keys and difficulty values in English. ` +
              "Each quest must use one specific action and an observable completion criterion. Do not give vague advice. " +
              "Do not invent deadlines, schedules, health facts, personal facts, or extra goals. The application calculates XP: easy=10, medium=25, hard=50.\n",
          },
          { role: "user", content: generationInput },
        ],
        temperature: 0.4,
        max_tokens: 220,
      });
      generated = parseQuestJson(questRes.choices[0]?.message?.content?.trim() ?? "");
    }

    const drafts = extractQuestDrafts(generated);
    if (!drafts?.length || drafts.length > availableSlots) {
      throw new Error("Quest generator returned an invalid number of quest drafts");
    }
    const firstId = Math.max(0, ...profile.quests.map(item => item.id)) + 1;
    const quests = drafts.map((draft, index) =>
      normalizeGeneratedQuest(draft, firstId + index, objective, generationLanguage));
    await presentQuestProposal(message, {
      kind: "add",
      ...(quests.length === 1 ? { quest: quests[0] } : { quests }),
      language: generationLanguage,
    });
  } catch (err) {
    logger.error({ err }, "Quest add error");
    await message.reply(qt(message, "❌ Impossible de préparer cette quête. Tes quêtes n’ont pas changé. Réessaie avec un objectif plus précis.", "❌ Impossible de préparer cette quête. Tes quêtes n’ont pas changé. Réessaie avec un objectif plus précis.")).catch(() => null);
  }
}

export async function handleNaturalQuestRequest(
  message: Message,
  text: string,
  openai: OpenAI | null,
): Promise<boolean> {
  const request = parseNaturalQuestRequest(text);
  if (!request) return false;

  const botId = message.client.user?.id;
  const otherMentionedMember = [...message.mentions.users.keys()]
    .some(userId => userId !== message.author.id && userId !== botId);
  if (otherMentionedMember) {
    await message.reply(qt(
      message,
      "Je peux créer ou ajuster uniquement tes quêtes personnelles, pas celles d’un autre membre.",
      "I can only create or edit your own personal quests, not another member’s.",
    ));
    return true;
  }

  if (request.action === "add") {
    if (!request.text) {
      await message.reply(qt(
        message,
        "Quel objectif veux-tu transformer en quête ? Décris l’action et le résultat qui te ferait dire que c’est terminé.",
        "What goal should I turn into a quest? Describe the action and what result would count as done.",
      ));
      return true;
    }
    await addQuestWithCoach(message, request.text, openai, { allowFollowup: true });
    return true;
  }

  if (request.action === "improve") {
    await improveActiveQuests(message, openai);
    return true;
  }

  await negotiateQuests(message, openai, request.text, "", true);
  return true;
}

export async function showQuestList(message: Message): Promise<void> {
  const profile = getProfile(message.author.id, message.author.displayName ?? message.author.username);
  recordChannel(profile, message);
  persistUser(profile.userId);

  const embed = buildQuestEmbed(profile, questLanguage(message));
  const questMsg = await message.reply({ embeds: [embed] });

  const activeIndices = profile.quests
    .map((q, i) => ({ q, i }))
    .filter(({ q }) => !q.completed)
    .map(({ i }) => i);

  for (const i of activeIndices) {
    await questMsg.react(QUEST_NUMS[i]!).catch(() => null);
  }

  if (activeIndices.length > 0) {
    attachReactionCollector(questMsg, profile, message.channel as TextChannel);
  }
}

export async function markQuestDone(message: Message, indexStr: string): Promise<void> {
  const profile = getProfile(message.author.id, message.author.displayName ?? message.author.username);
  recordChannel(profile, message);
  const idx = parseInt(indexStr, 10) - 1;

  if (isNaN(idx) || idx < 0 || idx >= profile.quests.length) {
    await message.reply(qt(message, `❌ Invalid number. Use \`!quest done <1-${profile.quests.length}>\`.`, `❌ Numéro invalide. Utilise \`!quest done <1-${profile.quests.length}>\`.`));
    return;
  }

  const quest = profile.quests[idx]!;
  if (quest.completed) {
    await message.reply(qt(message, `✅ **${quest.title}** is already completed!`, `✅ **${quest.title}** est déjà terminée !`));
    return;
  }

  const { leveledUp, newLevel } = awardQuest(profile, idx, questLanguage(message));
  persistUser(profile.userId);

  const embed = addBotSectionBrand(new EmbedBuilder()
    .setColor(BOT_EMBED_COLORS.reward)
    .setDescription(qt(message, `✅ **${quest.title}** completed! +${quest.points} XP`, `✅ **${quest.title}** terminée ! +${quest.points} XP`))
    .addFields(
      { name: qt(message, "Level", "Niveau"), value: newLevel.title, inline: true },
      { name: "Total XP", value: `${profile.totalPoints} pts`, inline: true },
    ), questLanguage(message) === "fr" ? "RÉCOMPENSE" : "REWARD", questLanguage(message) === "fr");

  if (leveledUp) embed.setTitle(qt(message, `🎊 Level Up! → ${newLevel.title} (Lv. ${newLevel.level})`, `🎊 Nouveau niveau ! → ${newLevel.title} (Niv. ${newLevel.level})`));

  await message.reply({ embeds: [embed] });
}

export async function showQuestProfile(message: Message): Promise<void> {
  const profile = getProfile(message.author.id, message.author.displayName ?? message.author.username);
  recordChannel(profile, message);
  persistUser(profile.userId);

  const lvl = getLevelInfo(profile.totalPoints, questLanguage(message));
  const active = profile.quests.filter(q => !q.completed).length;

  const embed = addBotSectionBrand(new EmbedBuilder()
    .setTitle(qt(message, `👤 ${safeEmbedName(profile.username, 70)}'s Profile`, `👤 Profil de ${safeEmbedName(profile.username, 70)}`))
    .setColor(BOT_EMBED_COLORS.profile)
    .addFields(
      { name: qt(message, "🏅 Level", "🏅 Niveau"), value: `${lvl.title} (${qt(message, "Lv.", "Niv.")} ${lvl.level})`, inline: true },
      { name: "⚡ Total XP", value: `${profile.totalPoints} pts`, inline: true },
      { name: qt(message, "✅ Completed", "✅ Terminées"), value: qt(message, `${profile.completedCount} quests`, `${profile.completedCount} quêtes`), inline: true },
      { name: qt(message, "📋 Active", "📋 Actives"), value: qt(message, `${active} quests`, `${active} quêtes`), inline: true },
      { name: qt(message, "📅 Since", "📅 Depuis"), value: new Date(profile.createdAt).toLocaleDateString(questLanguage(message)), inline: true },
      { name: qt(message, "🔔 Reminders", "🔔 Rappels"), value: profile.remindersDisabled
        ? qt(message, "Disabled — use `!quest remind` to re-enable", "Désactivés — utilise `!quest remind` pour les réactiver")
        : profile.notifyChannelId
          ? qt(message, `Active (up to ${MAX_WEEKLY_QUEST_REMINDERS} per week, varied times)`, `Actifs (jusqu’à ${MAX_WEEKLY_QUEST_REMINDERS} par semaine, horaires variables)`)
          : qt(message, "Not set — use any `!quest` command in a server channel", "Non configurés — utilise une commande `!quest` dans un salon du serveur"), inline: false },
      { name: "Mode", value: profile.bullying ? qt(message, "🔥 Bully mode — ON", "🔥 Mode exigeant activé") : qt(message, "💬 Normal mode", "💬 Mode bienveillant"), inline: true },
    ), questLanguage(message) === "fr" ? "PROFIL" : "PROFILE", questLanguage(message) === "fr");

  if (lvl.next) {
    const range = lvl.next.threshold - lvl.threshold;
    const progress = Math.min(10, Math.round(((profile.totalPoints - lvl.threshold) / range) * 10));
    const bar = "█".repeat(progress) + "░".repeat(10 - progress);
    embed.setDescription(`\`[${bar}]\` ${profile.totalPoints} / ${lvl.next.threshold} XP → ${lvl.next.title}`);
  } else {
    embed.setDescription(qt(message, "🌌 **Max level reached! You are Transcendent!**", "🌌 **Niveau maximum atteint ! Tu es Transcendant !**"));
  }

  await message.reply({ embeds: [embed] });
}

/** Return a read-only snapshot of a user's quest profile (for external commands). */
export function getUserQuestData(userId: string): {
  totalPoints: number;
  completedCount: number;
  activeCount: number;
  levelTitle: string;
  levelNum: number;
  nextThreshold: number | null;
  progressBar: string;
  bullying: boolean;
  createdAt: string;
  reminderActive: boolean;
  remindersPerWeek: number;
} | null {
  const profile = store[userId];
  if (!profile) return null;
  const lvl = getLevelInfo(profile.totalPoints, questLanguage(profile));
  const active = profile.quests.filter(q => !q.completed).length;
  let bar = "";
  if (lvl.next) {
    const range = lvl.next.threshold - lvl.threshold;
    const progress = Math.min(10, Math.round(((profile.totalPoints - lvl.threshold) / range) * 10));
    bar = "█".repeat(progress) + "░".repeat(10 - progress);
  }
  return {
    totalPoints: profile.totalPoints,
    completedCount: countCompletedQuests(profile.quests),
    activeCount: active,
    levelTitle: lvl.title,
    levelNum: lvl.level,
    nextThreshold: lvl.next?.threshold ?? null,
    progressBar: bar,
    bullying: profile.bullying ?? false,
    createdAt: profile.createdAt,
    reminderActive: !!profile.notifyChannelId && !profile.remindersDisabled,
    remindersPerWeek: MAX_WEEKLY_QUEST_REMINDERS,
  };
}

export async function improveActiveQuests(
  message: Message,
  openai: OpenAI | null,
  allowFollowup = true,
): Promise<void> {
  const language = questContentLanguage(message, message.content);
  const request = language === "fr"
    ? "Améliore toutes mes quêtes actives. Garde leur objectif et leur difficulté, écris-les en français, et rends chaque action ainsi que son critère de réussite concrets et vérifiables. N’invente ni objectif, ni quantité, ni date, ni horaire. Montre les changements à confirmer."
    : "Improve all my active quests. Preserve each goal and difficulty, write them in English, and make every action and completion criterion concrete and checkable. Do not invent a goal, quantity, date, or schedule. Show me the changes for confirmation.";
  await negotiateQuests(message, openai, request, "", allowFollowup, false);
}

export async function negotiateQuests(
  message: Message,
  openai: OpenAI | null,
  request = "",
  details = "",
  allowFollowup = true,
  allowDifficultyChanges = true,
): Promise<void> {
  if (!message.channel.isTextBased() || !message.channel.isSendable()) return;
  if (!openai) {
    await message.reply(qt(message, "❌ AI quest editing is unavailable right now.", "❌ La modification par IA est indisponible pour le moment."));
    return;
  }

  const profile = getProfile(message.author.id, message.author.displayName ?? message.author.username);
  recordChannel(profile, message);
  if (profile.quests.length === 0) {
    await message.reply(qt(message, "❌ You don't have any quests yet. Use `!quest add <goal>` to create one.", "❌ Tu n’as pas encore de quêtes. Utilise `!quest add <objectif>` pour en créer une."));
    return;
  }
  const active = profile.quests.filter(quest => !quest.completed);
  if (active.length === 0) {
    await message.reply(qt(message, "✅ All your quests are completed. AI can't edit them, but you can create a new one.", "✅ Toutes tes quêtes sont terminées. L’IA ne peut pas les modifier; tu peux en créer une nouvelle."));
    return;
  }

  let userRequest = [request.trim(), details.trim()].filter(Boolean).join("\nAdditional details: ");
  if (!userRequest) {
    const activeList = active.map(quest => `• **${quest.title}** — ${quest.description}`).join("\n");
    const answer = await askQuestFollowup(
      message,
      `${qt(message, "Quêtes actives", "Quêtes actives")} :\n${activeList}\n\n${qt(message, "Quelle quête veux-tu modifier et quel résultat concret souhaites-tu ?", "Quelle quête veux-tu modifier et quel résultat concret souhaites-tu ?")}`,
      allowFollowup,
      "/quest action:edit request:<ta demande> details:<précision>",
    );
    if (!answer) return;
    userRequest = answer;
  }

  const activeSnapshot = active.map(quest => ({
    id: quest.id,
    title: quest.title,
    description: quest.description,
    difficulty: quest.difficulty,
    points: quest.points,
  }));
  const completedTitles = profile.quests.filter(quest => quest.completed).map(quest => quest.title);
  const generationLanguage = questContentLanguage(message, userRequest);
  const userLang = USER_LANG_NAMES[generationLanguage] ?? "English";
  const conversation: string[] = [userRequest];

  for (let round = 0; round < 5; round += 1) {
    let parsed: Record<string, unknown> | null = null;
    try {
      const result = await openai.chat.completions.create({
        model: "openai/gpt-oss-120b",
        messages: [
          {
            role: "system",
            content:
              "You are a practical personal quest editor. Edit only the user's active personal quests listed below, and only the ones the user clearly asked to change. " +
              "If you need the target quest or a measurable completion condition, return ONLY JSON {\"action\":\"clarify\",\"question\":\"one concise question\"}. " +
              "If the user asks to edit a completed quest, another member's quests, or something unrelated, return ONLY JSON {\"action\":\"cannot_change\",\"message\":\"brief explanation\"}. " +
              "When clear, return ONLY JSON {\"action\":\"proposal\",\"message\":\"short explanation\",\"updatedQuests\":[{\"id\":1,\"title\":\"max 40 chars\",\"description\":\"observable completion condition, max 240 chars\",\"difficulty\":\"easy|medium|hard\"}]}. " +
              "Never include completed quest IDs. Never invent goals, schedules, deadlines, or personal facts. The user controls whether to accept; do not say anything was saved. " +
              "The application calculates fixed XP (easy=10, medium=25, hard=50) and preserves XP already earned. Keep a quest's difficulty/reward unchanged unless the user specifically requests changing difficulty; never lower a reward. " +
              `Write all user-visible text in ${userLang}; keep JSON keys and difficulty enum values in English.`,
          },
          {
            role: "user",
            content: `Active quests:\n${JSON.stringify(activeSnapshot)}\nCompleted quests (never edit):\n${JSON.stringify(completedTitles)}\n\nRequest and clarification so far:\n${conversation.join("\n")}`,
          },
        ],
        temperature: 0.3,
        max_tokens: 500,
      });
      parsed = parseQuestJson(result.choices[0]?.message?.content?.trim() ?? "");
    } catch (err) {
      logger.error({ err }, "Quest negotiation AI error");
      await message.reply(qt(message, "❌ AI error. Your quests were not changed; try `!quest edit <request>` again.", "❌ Erreur de l’IA. Tes quêtes n’ont pas changé; réessaie avec `!quest edit <demande>`."));
      return;
    }

    if (!parsed) {
      await message.reply(qt(message, "❌ Invalid AI response. No quests were changed; try a more precise request.", "❌ Réponse IA invalide. Aucune quête n’a changé; réessaie avec une demande plus précise."));
      return;
    }
    if (parsed["action"] === "cannot_change") {
      const explanation = typeof parsed["message"] === "string" && parsed["message"].trim()
        ? parsed["message"].trim()
        : qt(message, "I can only edit your active quests.", "Je peux seulement modifier tes quêtes actives.");
      await message.reply(`${explanation}\n\n${qt(message, "No quests were changed.", "Aucune quête n’a changé.")}`);
      return;
    }
    if (parsed["action"] === "clarify") {
      const question = typeof parsed["question"] === "string" && parsed["question"].trim()
        ? parsed["question"].trim()
        : qt(message, "Which quest do you want to change, and what concrete result do you want?", "Quelle quête veux-tu modifier et quel résultat concret souhaites-tu ?");
      const answer = await askQuestFollowup(
        message,
        question,
        allowFollowup,
        `/quest action:edit request:${userRequest.slice(0, 80)} details:<ta précision>`,
      );
      if (!answer) return;
      conversation.push(`Clarification: ${answer}`);
      continue;
    }
    if (parsed["action"] !== "proposal" || !Array.isArray(parsed["updatedQuests"])) {
      await message.reply(qt(message, "❌ Invalid AI response. Your quests were not changed.", "❌ Réponse IA invalide. Tes quêtes n’ont pas changé."));
      return;
    }

    const edits: QuestEditDraft[] = [];
    const seenIds = new Set<number>();
    for (const value of parsed["updatedQuests"]) {
      if (!value || typeof value !== "object") continue;
      const updated = value as Record<string, unknown>;
      const id = updated["id"];
      if (typeof id !== "number" || !Number.isSafeInteger(id) || seenIds.has(id)) continue;
      seenIds.add(id);
      const original = active.find(quest => quest.id === id);
      if (!original) continue;
      const normalized = normalizeGeneratedQuest({
        title: typeof updated["title"] === "string" ? updated["title"] : original.title,
        description: typeof updated["description"] === "string" ? updated["description"] : original.description,
        difficulty: ["easy", "medium", "hard"].includes(String(updated["difficulty"]))
          ? updated["difficulty"]
          : original.difficulty,
      }, original.id, original.description, generationLanguage);
      let difficulty = allowDifficultyChanges ? normalized.difficulty : original.difficulty;
      let points = QUEST_POINTS[difficulty];
      if (points < original.points) {
        difficulty = original.difficulty;
        points = original.points;
      }
      const after = {
        title: normalized.title,
        description: normalized.description.slice(0, 240),
        difficulty,
        points,
      };
      if (after.title === original.title && after.description === original.description &&
        after.difficulty === original.difficulty && after.points === original.points) continue;
      edits.push({
        id: original.id,
        before: {
          title: original.title,
          description: original.description,
          difficulty: original.difficulty,
          points: original.points,
        },
        after,
      });
    }
    if (edits.length === 0) {
      await message.reply(qt(message, "No usable edit was proposed, so your quests stay unchanged. Include the quest number or title and the change you want.", "Aucune modification exploitable n’a été proposée. Tes quêtes restent inchangées. Précise le numéro ou le titre et le changement souhaité."));
      return;
    }
    await presentQuestProposal(message, { kind: "edit", edits, language: generationLanguage });
    return;
  }

  await message.reply(qt(message, "⏰ One detail is still missing. Your quests remain unchanged.", "⏰ Il manque encore une précision. Tes quêtes restent inchangées."));
}

export async function setBullyMode(message: Message, enable: boolean): Promise<void> {
  const profile = getProfile(message.author.id, message.author.displayName ?? message.author.username);
  recordChannel(profile, message);
  profile.bullying = enable;
  persistUser(profile.userId);

  if (enable) {
    await message.reply(
      qt(message, "🔥 **Bully mode activated.** No more gentle nudges — expect straight talk when you're slacking.\n" +
      "*You asked for this. Own it.*", "🔥 **Mode exigeant activé.** Les rappels seront directs.\n*Tu peux revenir au mode bienveillant quand tu veux.*"),
    );
  } else {
    await message.reply(qt(message, "💬 **Normal mode restored.** Reminders will be friendly from now on.", "💬 **Mode bienveillant rétabli.** Les rappels seront encourageants."));
  }
}

export async function resetQuests(message: Message): Promise<void> {
  const confirmMsg = await message.reply(qt(message, "⚠️ Reset ALL your quests and XP? React ✅ to confirm (10s).", "⚠️ Réinitialiser TOUTES tes quêtes et ton XP ? Réagis ✅ pour confirmer (10 s)."));
  await confirmMsg.react("✅").catch(() => null);

  let collected;
  try {
    collected = await confirmMsg.awaitReactions({
      filter: (r, u) => r.emoji.name === "✅" && u.id === message.author.id,
      max: 1,
      time: 10_000,
    });
  } catch {
    await confirmMsg.edit(qt(message, "❌ Reset cancelled.", "❌ Réinitialisation annulée.")).catch(() => null);
    return;
  }

  if (collected.size === 0) {
    await confirmMsg.edit(qt(message, "❌ Reset cancelled.", "❌ Réinitialisation annulée."));
    return;
  }

  const profile = getProfile(message.author.id, message.author.displayName ?? message.author.username);
  profile.quests = [];
  profile.totalPoints = 0;
  profile.completedCount = 0;
  persistUser(profile.userId);

  await confirmMsg.edit(qt(message, "✅ All quests and XP reset. Use `!quest start` to begin fresh!", "✅ Quêtes et XP réinitialisés. Utilise `!quest start` pour repartir de zéro !"));
}
