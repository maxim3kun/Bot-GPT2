import {
  type Message,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
} from "discord.js";
import { getSuggestPref, setSuggestPref } from "./suggest-prefs.js";
import { getEffectiveLanguage } from "./effective-language.js";
import { commandDescription, commandSuggestText } from "./command-suggest-i18n.js";
import type { CommandEntry } from "./command-suggest-catalog.js";
import { findClosestCommand } from "./command-suggest-matching.js";
import {
  banMap,
  escalateTroll,
  recordUnknown,
  type BanRecord,
  type BlockStatus,
} from "./command-suggest-blocks.js";
import { notifyAdminChannel } from "./command-suggest-admin.js";
import { showHelpFallback, showSuggestion } from "./command-suggest-ui.js";

// ── Full-block message (called from bot.ts for levels 3 & 4) ─────────────────
// During an active full lockout, silently delete the message — no reply.

export async function sendBlockedMessage(
  message: Message,
  _status: BlockStatus,
  _prefix: string,
): Promise<void> {
  await message.delete().catch(() => null);
}

// ── Main entry point ──────────────────────────────────────────────────────────

export async function handleUnknownCommand(
  message: Message,
  wrongCmd: string,
  prefix: string,
  onConfirm: (match: CommandEntry) => Promise<void>,
): Promise<void> {
  const userId = message.author.id;
  const language = getEffectiveLanguage(message.guildId, userId);
  const rec    = banMap.get(userId);
  const now    = Date.now();

  // ── Active level-1 or level-2 block: silently ignore junk commands ──────────
  // Real commands still work (handled before this point in bot.ts).
  // No response, no escalation during the active block window.
  if (rec && !rec.permanent && (rec.level === 1 || rec.level === 2) && rec.blockedUntil > now) {
    return;
  }

  // ── Level 0 (warned): any further bad command escalates ───────────────────
  if (rec && rec.level === 0) {
    const escalated = escalateTroll(userId);
    await handleEscalation(message, prefix, escalated, language);
    return;
  }

  // ── No record (or expired block): use rapid-fire gate ─────────────────────
  const pref  = getSuggestPref(userId);
  if (pref === false) return;

  const match = findClosestCommand(wrongCmd);

  if (recordUnknown(userId)) {
    const escalated = escalateTroll(userId);
    await handleEscalation(message, prefix, escalated, language);
    return;
  }

  // ── Normal suggestion flow ─────────────────────────────────────────────────
  if (pref === true) {
    if (!match) { await showHelpFallback(message, wrongCmd, prefix, onConfirm, language); return; }
    await showSuggestion(message, wrongCmd, prefix, match, onConfirm, language);
    return;
  }

  // Never asked — opt-in prompt
  const yesOptId = `sugoptin_yes_${message.id}`;
  const noOptId  = `sugoptin_no_${message.id}`;

  const optRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(yesOptId).setLabel(commandSuggestText(language, "yesHelp")).setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(noOptId).setLabel(commandSuggestText(language, "noThanks")).setStyle(ButtonStyle.Secondary),
  );

  const reply = await message.reply({
    content: `${commandSuggestText(language, "unknown", prefix, wrongCmd)}\n${commandSuggestText(language, "optInPrompt")}`,
    components: [optRow],
  });

  const optCollector = reply.createMessageComponentCollector({
    componentType: ComponentType.Button,
    filter: (i) => i.user.id === userId,
    time: 30_000,
    max: 1,
  });

  optCollector.on("collect", async (interaction) => {
    await interaction.deferUpdate();

    if (interaction.customId === yesOptId) {
      setSuggestPref(userId, true);

      if (!match) {
        await reply.edit({ content: commandSuggestText(language, "enabled", prefix), components: [] });
        return;
      }

      const correctedCmd = `${prefix}${match.cmd}`;
      const yesRunId = `sugrun_yes_${message.id}`;
      const noRunId  = `sugrun_no_${message.id}`;

      const runRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(yesRunId).setLabel(commandSuggestText(language, "yesRun", correctedCmd)).setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(noRunId).setLabel(commandSuggestText(language, "no")).setStyle(ButtonStyle.Secondary),
      );

      await reply.edit({
        content: commandSuggestText(language, "suggestion", prefix, wrongCmd, match.emoji, correctedCmd, commandDescription(language, match.cmd, match.desc)),
        components: [runRow],
      });

      const runCollector = reply.createMessageComponentCollector({
        componentType: ComponentType.Button,
        filter: (i) => i.user.id === userId,
        time: 30_000,
        max: 1,
      });

      runCollector.on("collect", async (i2) => {
        await i2.deferUpdate();
        if (i2.customId === yesRunId) {
          await reply.edit({ content: commandSuggestText(language, "running", correctedCmd), components: [] });
          try { await onConfirm(match); } catch {
            await reply.edit({ content: commandSuggestText(language, "runError", correctedCmd), components: [] }).catch(() => null);
          }
        } else {
          await reply.edit({ content: commandSuggestText(language, "thanks"), components: [] });
        }
      });

      runCollector.on("end", async (col) => {
        if (col.size === 0) await reply.edit({ components: [] }).catch(() => null);
      });

    } else {
      setSuggestPref(userId, false);
      await reply.edit({
        content: commandSuggestText(language, "optedOut", prefix),
        components: [],
      });
    }
  });

  optCollector.on("end", async (col) => {
    if (col.size === 0) await reply.edit({ components: [] }).catch(() => null);
  });
}

// ── Escalation message dispatcher ────────────────────────────────────────────

async function handleEscalation(message: Message, prefix: string, rec: BanRecord, language: ReturnType<typeof getEffectiveLanguage>): Promise<void> {
  const user = message.author.username;

  switch (rec.level) {
    case 0: {
      // First troll warning
      await message.reply(commandSuggestText(language, "troll0", prefix));
      break;
    }
    case 1: {
      // 3-min unknown-command block
      await message.reply(commandSuggestText(language, "restriction3m", prefix));
      break;
    }
    case 2: {
      // 12h unknown-command block
      await message.reply(commandSuggestText(language, "restriction12h", prefix));
      break;
    }
    case 3: {
      // 2h full block — delete message, notify admin channel (no @here, no button)
      await message.delete().catch(() => null);
      const notified3 = await notifyAdminChannel(
        message,
        commandSuggestText(language, "adminLockout2h", message.author.id, user, prefix, user),
      );
      if (!notified3 && message.channel && "send" in message.channel) {
        await (message.channel as { send: (c: string) => Promise<unknown> }).send(
          commandSuggestText(language, "lockout2h", message.author.id),
        ).catch(() => null);
      }
      break;
    }
    case 4: {
      // Permanent ban — delete message, notify admin channel (no @here, no button)
      await message.delete().catch(() => null);
      const notified4 = await notifyAdminChannel(
        message,
        commandSuggestText(language, "adminPermanentBan", message.author.id, user, prefix, user),
      );
      if (!notified4 && message.channel && "send" in message.channel) {
        await (message.channel as { send: (c: string) => Promise<unknown> }).send(
          commandSuggestText(language, "permanentBan", message.author.id),
        ).catch(() => null);
      }
      break;
    }
  }
}
