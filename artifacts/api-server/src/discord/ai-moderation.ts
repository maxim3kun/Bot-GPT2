import type OpenAI from "openai";
import {
  Message,
  PermissionFlagsBits,
  type GuildMember,
} from "discord.js";
import { logger } from "../lib/logger.js";
import { incrementGroqCalls } from "../lib/bot-stats.js";
import { USER_LANG_NAMES, type UserLang } from "./user-lang-store.js";
import { DISCORD_OWNER_ID } from "./owner.js";
import { clearPlayfulGrudgeForRepair, recordPlayfulGrudge } from "./ai-banter-memory.js";
import { AI_MODERATION_GUIDANCE, shouldNotifyCreatorOfBotBully, shouldRunAiModeration } from "./ai-moderation-policy.js";
import type { BanterRepair, BanterTarget } from "./ai-banter-memory-policy.js";

type ModerationSeverity = "none" | "rude" | "severe";

interface ModerationDecision {
  severity: ModerationSeverity;
  target: BanterTarget;
  repair: BanterRepair;
  reply: string;
  reactions: string[];
}

interface Escalation {
  count: number;
  lastAt: number;
}

const escalations = new Map<string, Escalation>();
const WINDOW_MS = 10 * 60 * 1000;
let lastCreatorBullyMentionAt = 0;
const ALLOWED_REACTIONS = new Set(["👍", "👎", "😐", "⚠️", "🤨", "❤️"]);
const playfullyProvokedMessages = new WeakSet<Message>();

export function wasPlayfullyProvoked(message: Message): boolean {
  return playfullyProvokedMessages.has(message);
}

function parseDecision(content: string): ModerationDecision {
  try {
    const jsonStart = content.indexOf("{");
    const jsonEnd = content.lastIndexOf("}");
    const parsed = JSON.parse(content.slice(jsonStart, jsonEnd + 1)) as Partial<ModerationDecision>;
    const severity = parsed.severity === "severe" || parsed.severity === "rude" ? parsed.severity : "none";
    const target: BanterTarget = parsed.target === "bot" || parsed.target === "other" || parsed.target === "unclear"
      ? parsed.target : "unclear";
    const repair: BanterRepair = parsed.repair === "apology" || parsed.repair === "stop" ? parsed.repair : "none";
    const reactions = Array.isArray(parsed.reactions)
      ? parsed.reactions.filter((value): value is string => typeof value === "string" && ALLOWED_REACTIONS.has(value)).slice(0, 2)
      : [];
    return {
      severity,
      target,
      repair,
      reply: typeof parsed.reply === "string" ? parsed.reply.trim().slice(0, 1500) : "",
      reactions,
    };
  } catch {
    return { severity: "none", target: "unclear", repair: "none", reply: "", reactions: [] };
  }
}

function botCanModerate(message: Message, permission: bigint): boolean {
  const me = message.guild?.members.me;
  return !!me?.permissions.has(permission);
}

function targetCanBeTimedOut(message: Message): message is Message & { member: GuildMember } {
  const member = message.member;
  const me = message.guild?.members.me;
  if (!member || !me) return false;
  if (member.id === message.guild?.ownerId) return false;
  return me.roles.highest.comparePositionTo(member.roles.highest) > 0;
}

async function notifyCreatorOfBotBully(message: Message, decision: ModerationDecision, language: UserLang): Promise<void> {
  const now = Date.now();
  if (!message.guild || message.author.id === DISCORD_OWNER_ID || !message.channel.isSendable() ||
    !shouldNotifyCreatorOfBotBully(decision.severity, decision.target, lastCreatorBullyMentionAt, now)) return;

  const previousMentionAt = lastCreatorBullyMentionAt;
  lastCreatorBullyMentionAt = now;
  const creator = await message.guild.members.fetch(DISCORD_OWNER_ID).catch(() => null);
  if (!creator) {
    if (lastCreatorBullyMentionAt === now) lastCreatorBullyMentionAt = previousMentionAt;
    return;
  }

  const nudge: Record<UserLang, string> = {
    fr: "on vient de me lancer une pique. J’allais répondre, mais je voulais mon public au premier rang. 👀",
    en: "someone just took a jab at me. I had a comeback ready, but every show needs an audience. 👀",
    es: "acaban de lanzarme una pulla. Ya tenía una respuesta, pero todo espectáculo necesita público. 👀",
    de: "gerade hat mich jemand angepöbelt. Eine Antwort hätte ich schon, aber jede Show braucht Publikum. 👀",
    pt: "acabaram de me provocar. Eu já tinha uma resposta, mas todo espetáculo precisa de plateia. 👀",
    it: "qualcuno mi ha appena lanciato una frecciata. La risposta ce l’ho, ma ogni spettacolo vuole un pubblico. 👀",
    ja: "今ちょっとからかわれた。返す言葉はあるけど、観客も必要だよね。👀",
    nl: "iemand maakte net een sneer naar me. Ik had al een antwoord klaar, maar bij elke show hoort publiek. 👀",
    ru: "мне тут только что бросили колкость. Ответ у меня готов, но шоу нужна публика. 👀",
    pl: "ktoś właśnie rzucił mi docinkę. Odpowiedź już mam, ale każde przedstawienie potrzebuje widowni. 👀",
    tr: "az önce bana laf attılar. Cevabım hazırdı ama her gösterinin seyirciye ihtiyacı var. 👀",
  };
  try {
    await message.channel.send({
      content: `<@${DISCORD_OWNER_ID}> ${nudge[language]}`,
      allowedMentions: { users: [DISCORD_OWNER_ID], parse: [] },
    });
  } catch {
    if (lastCreatorBullyMentionAt === now) lastCreatorBullyMentionAt = previousMentionAt;
  }
}

async function applySafetyActions(message: Message, decision: ModerationDecision, language: UserLang): Promise<void> {
  if (decision.reactions.length > 0) {
    for (const emoji of decision.reactions) {
      await message.react(emoji).catch(() => null);
    }
  }

  // Reactions are only a social cue. They must never prevent the normal AI
  // reply: otherwise a harmless "bonjour" can receive an emoji and then be
  // silently ignored. Only a severe decision is allowed to take over the
  // conversation.
  if (decision.severity === "rude" && decision.repair === "none") {
    await notifyCreatorOfBotBully(message, decision, language);
    return;
  }
  if (decision.severity !== "severe" || !message.guildId) {
    return;
  }

  const key = `${message.guildId}:${message.author.id}`;
  const now = Date.now();
  const previous = escalations.get(key);
  const escalation: Escalation = previous && now - previous.lastAt < WINDOW_MS
    ? { count: previous.count + 1, lastAt: now }
    : { count: 1, lastAt: now };
  escalations.set(key, escalation);

  if (botCanModerate(message, PermissionFlagsBits.ManageMessages)) {
    await message.delete().catch(() => null);
  }

  if (escalation.count >= 2 && botCanModerate(message, PermissionFlagsBits.ModerateMembers) && targetCanBeTimedOut(message)) {
    const duration = escalation.count >= 3 ? 30 * 60 * 1000 : 10 * 60 * 1000;
    await message.member.timeout(duration, "Repeated severe insult directed at the bot").catch((err) => {
      logger.warn({ err, userId: message.author.id }, "Could not timeout abusive user");
    });
    if (message.channel.isSendable()) {
      const warning = language === "fr"
          ? `⚠️ ${message.author}, le message a été retiré. Après plusieurs menaces ou abus graves, le timeout de ${duration / 60000} minutes est appliqué.`
          : `⚠️ ${message.author}, the message was removed. After repeated serious threats or abuse, a ${duration / 60000}-minute timeout was applied.`;
      await message.channel.send(warning).catch(() => null);
    }
    return;
  }

  if (message.channel.isSendable()) {
    const warning = language === "fr"
        ? `⚠️ ${message.author}, abus grave supprimé. Je ne joue pas au concours d’intimidation ; si ça recommence, un timeout suivra.`
        : `⚠️ ${message.author}, severe abuse removed. I won't play intimidation games; repeat it and a timeout follows.`;
    await message.channel.send(decision.reply || warning).catch(() => null);
  }
}

export async function moderateMentionedMessage(message: Message, openai: OpenAI, language: UserLang = "en"): Promise<boolean> {
  if (!message.guildId || !shouldRunAiModeration(message.content)) return false;

  try {
    const response = await openai.chat.completions.create({
      model: "openai/gpt-oss-20b",
      max_completion_tokens: 180,
      temperature: 0,
      messages: [
        {
          role: "system",
          content: `${AI_MODERATION_GUIDANCE} If severe, reply in ${USER_LANG_NAMES[language]} and say the bot will not engage with abuse.`,
        },
        { role: "user", content: message.content.slice(0, 4000) },
      ],
    });
    incrementGroqCalls();
    const decision = parseDecision(response.choices[0]?.message?.content ?? "");
    await clearPlayfulGrudgeForRepair(message.guildId, message.author.id, decision.repair);
    if (decision.severity === "none") {
      // Ignore any stray reply/reaction fields from the classifier. A
      // non-aggressive message must continue through the normal AI handler.
      return false;
    }
    if (decision.severity === "rude" && decision.target === "bot" && decision.repair === "none") {
      playfullyProvokedMessages.add(message);
      await recordPlayfulGrudge(message.guildId, message.author.id, decision.severity, decision.target);
    }
    await applySafetyActions(message, decision, language);
    // "rude" can receive a reaction, but still gets a normal AI response.
    // Only "severe" abuse is allowed to suppress that response.
    return decision.severity === "severe";
  } catch (err) {
    logger.warn({ err, guildId: message.guildId }, "AI moderation check failed");
    return false;
  }
}

