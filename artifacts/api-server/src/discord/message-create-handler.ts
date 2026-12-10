import { ChannelType, Message, GuildMember, PermissionFlagsBits } from "discord.js";
import { logger } from "../lib/logger";
import { getPrefix } from "./prefix-store";
import { getEffectiveLanguage } from "./effective-language.js";
import { handleAdminUnlockTrigger } from "./admin-unlock.js";
import { setFavoriteCommandRunner } from "./help-builders.js";
import { createSlashMessageAdapter } from "./slash-message-adapter.js";
import {
  handlePendingConversationAgendaClarification,
  handlePendingConversationReminderClarification, handlePendingConversationReminderManagement,
} from "./ai-conversation-reminders.js";
import { handleBotReplyDeletionRequest } from "./ai-bot-message-deletion.js";
import { getPersonaRequestScope } from "./ai-personas.js";
import { getChartContextFromReply } from "./ai-chart-context.js";
import { currentAiRequestTraceId, withAiRequestTrace } from "./ai-request-tracing.js";
import { handleMessageLookupConsentReply } from "./ai-message-retrieval.js";
import { handleDirectMessageRequest } from "./direct-message-request.js";
import { checkCommandBlock, sendBlockedMessage } from "./command-suggest";
import { moduleForMessageCommand, moduleDependencyForCommand, reportModuleFailure } from "./module-technician.js";
import { moduleFallbackMessage } from "./module-fallback.js";
import { MessageEventDeduper } from "./message-event-dedupe.js";
import { getAiResponseLanguage } from "./ai-conversation-history.js";
import { describeAiMessageRequest } from "./ai-message-request.js";
import {
  type MessageCreateHandlerDeps, type MessageHandlerContext, type PrefixCommandContext,
} from "./message-handler-context.js";
import { handleNaturalMessageRouting } from "./message-natural-routing.js";
import { handleDmAiChat } from "./message-dm-chat.js";
import { handleMentionAiChat } from "./message-mention-chat.js";
import { handleAmbientMessageListeners } from "./message-ambient-listeners.js";
import { handlePrefixCommandDispatch } from "./message-prefix-dispatch.js";
import { handleFunPrefixCommand } from "./message-prefix-fun.js";
import { handleMusicGenerationPrefixCommand } from "./message-prefix-music-generation.js";
import { handleOwnerSetupPrefixCommand } from "./message-prefix-owner-setup.js";
import { handleVoiceDjPrefixCommand } from "./message-prefix-voice-dj.js";
import { handleRadioYoutubePrefixCommand } from "./message-prefix-radio-youtube.js";
import { handleCommunityPrefixCommand } from "./message-prefix-community.js";
import { handleHelpPrefixCommand } from "./message-prefix-help.js";
import { handleUtilitiesPrefixCommand } from "./message-prefix-utilities.js";
import { handleUnknownPrefixCommand } from "./message-prefix-unknown.js";

export { type MessageCreateHandlerDeps } from "./message-handler-context.js";

// ── Message create handler ───────────────────────────────────────────────────
// The messageCreate pipeline, orchestrating the sub-handlers in their
// original evaluation order: consent and pending-clarification pre-checks,
// natural-language AI routing, DM chat, @mention chat, ambient listeners,
// then prefixed commands (pre-switch dispatch, domain handlers, and the
// unknown-command fallback last, as the former switch default clause ran).
// Each sub-handler returns true when it handled the message. The favourite-
// command runner and duplicate-event protection close the pipeline.

export function registerMessageCreateHandler(deps: MessageCreateHandlerDeps): void {
  const { client, runInFlightAiRequest } = deps;

  // ── Message handler ──────────────────────────────────────────────────────────

  const messageEventDeduper = new MessageEventDeduper();
  const handleMessageCreateInner = async (message: Message) => {
    if (message.author.bot) return;
    if (await handleMessageLookupConsentReply(message, getEffectiveLanguage(message.guildId, message.author.id))) return;
    if (await handleAdminUnlockTrigger(message, client)) return;

    const botId = client.user?.id ?? "";
    const content = message.content;
    const chartReplyContext = getChartContextFromReply(message.reference?.messageId, message.channelId);
    const guildPrefix = getPrefix(message.guildId);
    const responseLang = getEffectiveLanguage(message.guildId, message.author.id);

    if (await handlePendingConversationReminderClarification(message, responseLang)) return;
    if (await handlePendingConversationAgendaClarification(message, responseLang)) return;
    if (await handlePendingConversationReminderManagement(message, responseLang)) return;
    if (await handleBotReplyDeletionRequest(message, botId, guildPrefix, responseLang)) return;
    if (await handleDirectMessageRequest(message, guildPrefix, botId, responseLang)) return;

    const ctx: MessageHandlerContext = {
      ...deps,
      message,
      botId,
      content,
      guildPrefix,
      responseLang,
      chartReplyContext,
      isDm: message.channel.type === ChannelType.DM,
    };

    if (await handleNaturalMessageRouting(ctx)) return;
    if (await handleDmAiChat(ctx)) return;
    if (await handleMentionAiChat(ctx)) return;
    if (await handleAmbientMessageListeners(ctx)) return;

    // --- Prefix commands ---
    if (!content.startsWith(guildPrefix)) return;

    const args = content.slice(guildPrefix.length).trim().split(/\s+/);
    const command = args.shift()?.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

    // ── Full-block gate (levels 3 & 4) ────────────────────────────────────────
    // Admins can always use !unblock (including on themselves)
    {
      const isAdmin =
        message.member?.permissions.has(PermissionFlagsBits.Administrator) ||
        message.member?.permissions.has(PermissionFlagsBits.ManageGuild);

      const blockStatus = checkCommandBlock(message.author.id);

      if (blockStatus.blocked && !(isAdmin && command === "unblock")) {
        await sendBlockedMessage(message, blockStatus, guildPrefix);
        return;
      }
    }

    try {
      const prefixCtx: PrefixCommandContext = { ...ctx, command, args };
      if (await handlePrefixCommandDispatch(prefixCtx)) return;
      if (await handleFunPrefixCommand(prefixCtx)) return;
      if (await handleMusicGenerationPrefixCommand(prefixCtx)) return;
      if (await handleOwnerSetupPrefixCommand(prefixCtx)) return;
      if (await handleVoiceDjPrefixCommand(prefixCtx)) return;
      if (await handleRadioYoutubePrefixCommand(prefixCtx)) return;
      if (await handleCommunityPrefixCommand(prefixCtx)) return;
      if (await handleHelpPrefixCommand(prefixCtx)) return;
      if (await handleUtilitiesPrefixCommand(prefixCtx)) return;
      await handleUnknownPrefixCommand(prefixCtx);
    } catch (err) {
      logger.error({ err, command }, "Command error");
      await reportModuleFailure(
        message,
        moduleForMessageCommand(command),
        err,
        moduleDependencyForCommand(command, args),
      );
      await message.reply({
        content: moduleFallbackMessage(moduleForMessageCommand(command), responseLang, command),
        allowedMentions: { parse: [], repliedUser: false },
      }).catch(() => null);
    }
  };

  const handleMessageCreate = async (message: Message): Promise<void> => {
    if (currentAiRequestTraceId() || message.author.bot) {
      await handleMessageCreateInner(message);
      return;
    }
    const prefix = getPrefix(message.guildId);
    const request = describeAiMessageRequest(message, client.user?.id ?? "", prefix);
    if (!request) {
      await handleMessageCreateInner(message);
      return;
    }

    const personaId = request.personaAware
      ? await getPersonaRequestScope(message.author.id, message.guildId)
      : null;
    await runInFlightAiRequest(message, {
      guildId: message.guildId,
      channelId: message.channelId,
      userId: message.author.id,
      personaId,
      surface: request.surface,
      text: request.text,
      replyToMessageId: message.reference?.messageId ?? null,
      attachmentIds: [...message.attachments.keys()],
    }, () => withAiRequestTrace(request.traceMode, () => handleMessageCreateInner(message)),
    getAiResponseLanguage(message.author.id, request.text, getEffectiveLanguage(message.guildId, message.author.id)));
  };

  setFavoriteCommandRunner(async (source, command) => {
    const prefix = await getPrefix(source.guildId ?? "");
    let invocation: string;
    if (command.startsWith("!")) {
      invocation = `${prefix}${command.slice(1)}`;
    } else if (command === "/poll") {
      invocation = `${prefix}poll`;
    } else if (command === "/play") {
      invocation = `${prefix}y`;
    } else if (command.startsWith("@bot ")) {
      const botId = client.user?.id;
      if (!botId) throw new Error("The bot user is not available");
      invocation = `<@${botId}> ${command.slice("@bot ".length)}`;
    } else {
      throw new Error("This favorite cannot be run as a message command");
    }

    let executableMessage: Message;
    if ("author" in source) {
      executableMessage = new Proxy(source, {
        get(target, property) {
          if (property === "content") return invocation;
          const value = Reflect.get(target, property, target) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    } else {
      const member = source.member instanceof GuildMember
        ? source.member
        : source.guild
          ? await source.guild.members.fetch(source.user.id).catch(() => null)
          : null;
      executableMessage = {
        ...createSlashMessageAdapter(source, member),
        content: invocation,
      } as Message;
    }
    await handleMessageCreate(executableMessage);
  });
  client.on("messageCreate", message => {
    if (!messageEventDeduper.claim(message.id)) {
      logger.warn({ messageId: message.id, guildId: message.guildId }, "Duplicate Discord message event ignored");
      return;
    }
    void handleMessageCreate(message).catch(err => logger.error({ err, messageId: message.id }, "Message handler failed"));
  });
}
