import { Client, GatewayIntentBits, Partials, ActivityType } from "discord.js";
import { logger } from "./lib/logger";
import { setActivityCallback, setChannelNameCallback } from "./discord/radio";
import { startBirthdayScheduler } from "./discord/birthdays";
import { startQuestReminders } from "./discord/quests";
import { registerSlashCommands } from "./discord/slash";
import { registerAdminUnlockInteractions } from "./discord/admin-unlock.js";
import { handleFoodVisionButton } from "./discord/food";
import { setBotStats } from "./lib/bot-stats";
import { startScheduler } from "./discord/schedule.js";
import { startPrivateAgendaReminderScheduler } from "./discord/private-agenda.js";
import { loadCustomSounds } from "./discord/soundboard.js";
import { setAiRequestTraceRecorder } from "./discord/ai-request-tracing.js";
import { recordAiRequestTraceEvent, recordGroqKeyRateLimit } from "./discord/ai-observability-store.js";
import { createGroqTextProviderPool } from "./discord/groq-text-provider-pool.js";
import { registerAiFeedback } from "./discord/ai-feedback.js";
import { startTechnicianDigest } from "./discord/technician-digest.js";
import { stripBotMention } from "./discord/ai-conversation-policy.js";
import { createResearchRetryPlanner } from "./discord/ai-research-retry.js";
import { prewarmIrishBusRouteIndex } from "./discord/transport-menu.js";
import { prewarmAssemblyVoteIndex } from "./discord/civic-data.js";
import { registerVoiceStateEvents } from "./discord/voice-events.js";
import { registerGuildEvents } from "./discord/guild-events.js";
import { startCryptoPaperAutopilotScheduler } from "./discord/crypto-paper-autopilot.js";
import { buildWebsiteMessage, WEBSITE_SECTIONS } from "./discord/website-message.js";
import { createAiQuestionAnswerer } from "./discord/ai-question-answerer.js";
import { registerVoiceChatTurnHandler } from "./discord/voice-chat-turn-handler.js";
import { registerInteractionHandlers } from "./discord/interaction-handlers.js";
import { registerMessageCreateHandler } from "./discord/message-create-handler.js";
import { guardButtonInteraction } from "./discord/interaction-error-reply.js";

// ── Conversation helpers kept with the bot entry point ─────────────────────

function stripMentions(content: string): string {
  return stripBotMention(content, _botClient?.user?.id);
}

let _botClient: Client | null = null;
export function getBotClient(): Client | null { return _botClient; }

export interface BotHandle { destroy(): Promise<void> }

export function startBot(): BotHandle | null {
  setAiRequestTraceRecorder(recordAiRequestTraceEvent);
  const token = process.env["DISCORD_TOKEN"];
  const token2 = process.env["DISCORD_TOKEN_2"];
  const groqPool = createGroqTextProviderPool(process.env, {
    onRateLimit: recordGroqKeyRateLimit,
  });

  if (!token) {
    logger.warn("DISCORD_TOKEN not set — bot will not start");
    return null;
  }

  const openai = groqPool?.client ?? null;
  const researchRetryPlanner = openai ? createResearchRetryPlanner(openai) : undefined;

  if (!groqPool) logger.warn("GROQ_API_KEY not set — AI features disabled");
  else logger.info({ configuredKeys: groqPool.configuredKeyCount }, "Groq text provider pool ready");

  const {
    runInFlightAiRequest,
    handleCustomResearchChart,
    handleOfficialResearchChart,
    answerAiQuestion,
  } = createAiQuestionAnswerer({
    openai,
    researchRetryPlanner,
    stripMentions,
    getBotUserId: () => _botClient?.user?.id,
  });

  registerVoiceChatTurnHandler({
    openai,
    answerAiQuestion,
    getBotUser: () => _botClient?.user,
  });

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.GuildMessageReactions,
      GatewayIntentBits.DirectMessages,
      GatewayIntentBits.DirectMessageReactions,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.GuildVoiceStates,
      GatewayIntentBits.GuildMembers,
    ],
    partials: [Partials.Channel, Partials.Message, Partials.Reaction],
    // Discord's default 15-second REST deadline was aborting persona requests
    // during brief API slowdowns. Allow one additional network window.
    rest: { timeout: 30_000 },
  });
  _botClient = client;
  registerAiFeedback(client);
  registerAdminUnlockInteractions(client);

  let client2: Client | null = null;
  if (token2) {
    client2 = new Client({
      intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages],
      rest: { timeout: 30_000 },
    });
    client2.once("clientReady", () => logger.info({ tag: client2!.user?.tag }, "Bot 2 connected"));
    client2.login(token2).catch((err) => logger.error({ err }, "Failed to connect bot 2"));
  } else {
    logger.warn("DISCORD_TOKEN_2 not set — !ai battle disabled");
  }

  client.once("clientReady", () => {
    logger.info({ tag: client.user?.tag, id: client.user?.id }, "Discord bot connected");
    prewarmIrishBusRouteIndex();
    void prewarmAssemblyVoteIndex().catch((err) => logger.debug({ err }, "Could not prewarm official Assembly vote data"));
    client.user?.setActivity("!help · !music · !join", { type: ActivityType.Listening });

    // Update bot presence when a song starts/stops in any guild
    setActivityCallback((title) => {
      if (title) {
        client.user?.setActivity(title, { type: ActivityType.Listening });
      } else {
        client.user?.setActivity("!help · !music · !join", { type: ActivityType.Listening });
      }
    });

    // Set voice channel status (the text shown under the channel name in the sidebar)
    setChannelNameCallback((guildId, title) => {
      try {
        const guild = client.guilds.cache.get(guildId);
        if (!guild) return;
        const channelId = guild.members.me?.voice.channelId;
        if (!channelId) return;
        const status = title ? `🎵 ${title}` : "";
        client.rest.put(`/channels/${channelId}/voice-status`, { body: { status } }).catch(() => null);
      } catch {
        // Missing permissions or rate limit — ignore silently
      }
    });

  });

  registerVoiceStateEvents(client);

  registerInteractionHandlers(client, { openai });

  registerMessageCreateHandler({
    client,
    client2,
    openai,
    researchRetryPlanner,
    answerAiQuestion,
    runInFlightAiRequest,
    handleCustomResearchChart,
    handleOfficialResearchChart,
    stripMentions,
    getBotUserId: () => _botClient?.user?.id,
  });

  registerGuildEvents(client);

  client.once("clientReady", () => {
    loadCustomSounds().catch(() => null);
    startBirthdayScheduler(client);
    startQuestReminders(client, openai);
    startScheduler(client);
    startPrivateAgendaReminderScheduler(client);
    startCryptoPaperAutopilotScheduler(client);
    startTechnicianDigest(client);
    if (client.user) {
      registerSlashCommands(client.user.id, token)
        .catch((err) => logger.error({ err }, "Slash command registration failed"));
      setBotStats({
        guildCount: client.guilds.cache.size,
        botTag: client.user.tag,
        botAvatarUrl: client.user.displayAvatarURL({ size: 256 }),
        botId: client.user.id,
      });
    }
  });

  // ── Food vision button (🤖 Try with AI) ─────────────────────────────────────
  client.on("interactionCreate", async (interaction) => {
    if (!interaction.isButton()) return;
    if (!interaction.customId.startsWith("food_vision_")) return;
    await guardButtonInteraction(interaction, () => handleFoodVisionButton(interaction, openai));
  });

  // ── Website scroll button interactions ──────────────────────────────────────
  client.on("interactionCreate", async (interaction) => {
    if (!interaction.isButton()) return;
    if (!interaction.customId.startsWith("website_goto_")) return;
    const newIndex = parseInt(interaction.customId.replace("website_goto_", ""), 10);
    if (isNaN(newIndex) || newIndex < 0 || newIndex >= WEBSITE_SECTIONS.length) return;
    await guardButtonInteraction(interaction, async () => {
      await interaction.update(buildWebsiteMessage(newIndex));
    });
  });

  client.login(token).catch((err) => {
    logger.error({ err }, "Failed to connect to Discord");
  });

  return {
    /** Destroy both gateway clients (graceful shutdown); idempotent-ish. */
    async destroy(): Promise<void> {
      if (_botClient === client) _botClient = null;
      await Promise.allSettled([client.destroy(), client2?.destroy()]);
    },
  };
}
