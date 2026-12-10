import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type ButtonInteraction, type Client, type TextChannel } from "discord.js";
import type OpenAI from "openai";
import { logger } from "../lib/logger.js";
import { incrementGroqCalls } from "../lib/bot-stats.js";
import { USER_LANG_NAMES } from "./user-lang-store.js";
import { getEffectiveLanguage } from "./effective-language.js";
import { questLanguage, type UserProfile } from "./quest-core.js";
import { getQuestStore, persistUser, persistUserNow } from "./quest-store.js";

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
  const profile = getQuestStore()[targetId];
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
    for (const profile of Object.values(getQuestStore())) {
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
              incrementGroqCalls();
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
