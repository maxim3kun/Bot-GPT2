import { ChannelType, PermissionFlagsBits, type Message } from "discord.js";
import type OpenAI from "openai";
import { isFeatureEnabled } from "../bootstrap/feature-flags.js";
import { getGlobalFeatures, getGuildFeatures } from "../lib/features-store.js";
import { logger } from "../lib/logger.js";
import { extractNaturalHelpCommand } from "../lib/ai-functions.js";
import { getConsent, requireConsent } from "./ai-consent.js";
import {
  aiCommandDenial, isMusicAction, needsVoice,
  parseAiCommandTool, type AiCommandAction, type AiCommandDenial, type AiCommandExecutor,
} from "./ai-command-tools.js";
import { aiCommandRefusalMessage } from "./ai-command-refusals.js";
import { checkCommandBlock, sendBlockedMessage } from "./command-suggest.js";
import { getPrefix } from "./prefix-store.js";
import { sendHelpPaginator } from "./help-builders.js";
import { handleGameMessageCommand } from "./message-game-commands.js";
import { handleTechnicianCommand } from "./module-technician.js";
import { moduleFallbackMessage, runModuleWithFallback } from "./module-fallback.js";
import { RADIO_STATIONS, customStations, radioStates } from "./radio.js";
import { handleAiMusicCommand } from "./ai-music-commands.js";
import { handleTransportSearch } from "./transport-menu.js";
import { handleTransportDialogue } from "./transport-dialogue.js";
import { handleWeatherDialogue } from "./weather-dialogue.js";
import { commandSafety, completeAiCommand, selectAiCommand, type CommandParameter } from "./ai-command-intent.js";
import { handlePokemon } from "./pokemon.js";
import { handleCivicCommand } from "./civic-command.js";
import { handlePrivateAgendaCommand } from "./private-agenda.js";
import type { Language } from "./responses.js";

const activeRequests = new Set<string>();
const activeCommands = new Set<string>();
const seen = new Map<string, number>();
const attempted = new WeakMap<Message, Promise<boolean>>();
const parameters = new Map<string, { promptId: string; expires: number; parameter: CommandParameter }>();
export interface CommandOptions {
  personaId?: string;
  voiceInput?: boolean;
  voiceInterruption?: boolean;
  voiceReply?: (text: string) => Promise<void>;
}
const scopeKey = (m: Message, options: CommandOptions = {}) => JSON.stringify([m.guildId, m.channelId, m.author.id, options.personaId ?? "bot"]);
export function hasAiCommandParameterReply(message: Message, options: CommandOptions = {}) {
  const pending = parameters.get(scopeKey(message, options));
  return Boolean(pending && pending.expires > Date.now() &&
    (options.voiceInput ? pending.promptId === "voice" : message.reference?.messageId === pending.promptId));
}
export const knownRadioStations = () => ({ ...RADIO_STATIONS, ...Object.fromEntries(customStations) });
const GAME_FEATURES: Record<string, string> = {
  start_minesweeper: "minesweeper", start_connect4: "connect4", start_geoguessr: "geoguessr",
  start_trivia: "trivia", start_guess_logo: "guesslogo",
};

export function commandExecutor(message: Message, language: Language, openai: OpenAI | null, options: CommandOptions = {}): AiCommandExecutor {
  let authorizedVoice: string | null = null;
  const refuse = async (key: Parameters<typeof aiCommandRefusalMessage>[0]) => {
    await message.reply(aiCommandRefusalMessage(key, language)).catch(() => null);
  };
  const executor: AiCommandExecutor = {
    authorize: async (action) => {
      try {
        const block = checkCommandBlock(message.author.id);
        if (block.blocked) {
          await sendBlockedMessage(message, block, getPrefix(message.guildId));
          return false;
        }
        const globalFeatures = getGlobalFeatures();
        const features = message.guildId ? await getGuildFeatures(message.guildId, { failClosed: true }) : globalFeatures;
        const enabled = (name: string) => globalFeatures.find((feature) => feature.name === name)?.enabled === true
          && features.find((feature) => feature.name === name)?.enabled === true;
        const consentStatus = await getConsent(message.author.id);
        const consent = consentStatus === "accepted";
        const [member, bot, channel] = message.guild
          ? await Promise.all([
            message.guild.members.fetch({ user: message.author.id, force: true }),
            message.guild.members.fetchMe({ force: true }),
            message.guild.channels.fetch(message.channelId, { force: true }),
          ])
          : [null, null, message.channel] as const;
        if (message.guild && (!member || !bot || !channel)) {
          await refuse("authorization_unavailable");
          return false;
        }
        const userPermissions = member && channel && "permissionsFor" in channel ? channel.permissionsFor(member) : null;
        const botPermissions = bot && channel && "permissionsFor" in channel ? channel.permissionsFor(bot) : null;
        const send = channel?.isThread() ? PermissionFlagsBits.SendMessagesInThreads : PermissionFlagsBits.SendMessages;
        const voice = member?.voice.channel;
        const userVoice = voice && member ? voice.permissionsFor(member) : null;
        const botVoice = voice && bot ? voice.permissionsFor(bot) : null;
        const source = action.name === "play_radio" ? "radio" : action.name === "play_youtube" || action.name === "search_youtube" ? "youtube"
          : message.guildId && radioStates.get(message.guildId)?.stationKey ? "radio"
          : message.guildId && radioStates.get(message.guildId)?.youtubeTitle ? "youtube" : null;
        const featureEnabled = action.name.startsWith("start_") ? isFeatureEnabled("games") && (!GAME_FEATURES[action.name] || enabled(GAME_FEATURES[action.name]!))
          : isMusicAction(action) ? isFeatureEnabled("voice") && isFeatureEnabled("music") && enabled("music")
            && (!source || enabled(source) && (source !== "radio" || isFeatureEnabled("radio")))
          : action.name === "module_diagnostic" ? isFeatureEnabled("admin") : true;
        const denial = aiCommandDenial(action, {
          blocked: false,
          aiEnabled: isFeatureEnabled("ai") && enabled("ai_chat"),
          featureEnabled,
          consent,
          inGuild: Boolean(message.guild),
          administrator: Boolean(member?.permissions.has(PermissionFlagsBits.ManageGuild)),
          userCanUseChannel: !message.guild || Boolean(userPermissions?.has([
            PermissionFlagsBits.ViewChannel, send,
          ])),
          botCanReply: !message.guild || Boolean(botPermissions?.has([
            PermissionFlagsBits.ViewChannel, send,
            ...(["show_help", "show_private_agenda", "lookup_pokemon", "civic_lookup", "play_radio", "play_youtube", "search_youtube", "music_queue", "music_current"].includes(action.name)
              || action.name.startsWith("start_") && action.name !== "start_minesweeper" ? [PermissionFlagsBits.EmbedLinks] : []),
            ...(action.name === "start_connect4" ? [PermissionFlagsBits.AddReactions, PermissionFlagsBits.ReadMessageHistory] : []),
            ...(action.name === "start_guess_logo" ? [PermissionFlagsBits.AttachFiles] : []),
          ])),
          voiceAvailable: Boolean(voice && voice.type !== ChannelType.GuildStageVoice
            && (!bot?.voice.channelId || bot.voice.channelId === voice.id)),
          userCanUseVoice: Boolean(userVoice?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect])),
          botCanUseVoice: Boolean(botVoice?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak])),
        });
        if (!denial) { authorizedVoice = needsVoice(action) ? voice!.id : null; return true; }
        if (denial === "consent") {
          if (consentStatus === "declined") await refuse("consent_declined");
          else await requireConsent(message, language);
          return false;
        }
        if (denial === "blocked") {
          await sendBlockedMessage(message, block, getPrefix(message.guildId));
          return false;
        }
        await refuse(denial as Exclude<AiCommandDenial, "blocked" | "consent">);
        return false;
      } catch (error) {
        logger.warn({ error, action: action.name }, "AI command authorization check failed");
        await refuse("authorization_unavailable");
        return false;
      }
    },
    execute: async (action) => {
      if (needsVoice(action) && (!authorizedVoice || message.member?.voice.channelId !== authorizedVoice)) {
        await refuse("voice_context_changed");
        return;
      }
      const module = isMusicAction(action) ? "music"
        : action.name === "module_diagnostic" ? "admin"
        : ["show_help", "show_private_agenda", "lookup_pokemon", "civic_lookup", "search_transport", "plan_journey", "get_weather"].includes(action.name) ? "other" : "games";
      await runModuleWithFallback(message, module, async () => {
        if (isMusicAction(action)) {
          let expectedVoice = action.name === "search_youtube" ? null : authorizedVoice;
          await handleAiMusicCommand(message, action, language, async () => {
            if (expectedVoice && message.member?.voice.channelId !== expectedVoice) return false;
            const allowed = await executor.authorize(action.name === "search_youtube" ? { name: "play_youtube", query: action.query } : action);
            if (allowed && action.name === "search_youtube") expectedVoice ??= authorizedVoice;
            return allowed;
          });
          return;
        }
        switch (action.name) {
          case "get_weather": await handleWeatherDialogue(message,"météo",language,{request:action,personaId:options.personaId});break;
          case "plan_journey": await handleTransportDialogue(message, "itinéraire", language, { journey: action, personaId: options.personaId }); break;
          case "show_help": await sendHelpPaginator(message, language); break;
          case "show_private_agenda": await handlePrivateAgendaCommand(message, ["list"], getPrefix(message.guildId)); break;
          case "lookup_pokemon":
            await handlePokemon(action.query, language, opts => message.reply(opts as Parameters<Message["reply"]>[0])); break;
          case "civic_lookup": {
            const command = action.section === "votes" ? "votes" : action.section === "holidays" ? "holidays" : "law";
            await handleCivicCommand(message, command, action.query ? action.query.split(/\s+/) : [], language);
            break;
          }
          case "start_minesweeper":
            await handleGameMessageCommand(message, "minesweeper", [action.difficulty], openai, language); break;
          case "start_connect4":
            await handleGameMessageCommand(message, "connect4", ["solo", language], openai, language); break;
          case "start_geoguessr": await handleGameMessageCommand(message, "geo", [action.difficulty], openai, language); break;
          case "start_guess_logo": await handleGameMessageCommand(message, "guesslogo", [action.difficulty], openai, language); break;
          case "start_trivia": await handleGameMessageCommand(message, "trivia", [], openai, language); break;
          case "start_guess_number": await handleGameMessageCommand(message, "guessnumber", [], openai, language); break;
          case "search_transport": {
            let initial = true;
            await handleTransportSearch(message, action, language, getPrefix(message.guildId), undefined, undefined, async () => {
              if (initial) { initial = false; return true; }
              return executor.authorize(action);
            }, undefined, undefined,
            options.voiceInput && options.voiceReply ? { speak: options.voiceReply } : undefined);
            break;
          }
          case "module_diagnostic": await handleTechnicianCommand(message, ["status"]); break;
        }
      }, async () => { await message.reply(moduleFallbackMessage(module, language)); });
    },
  };
  return executor;
}

export async function dispatchAiCommand(message: Message, action: AiCommandAction, language: Language, openai: OpenAI | null, options: CommandOptions = {}): Promise<void> {
  const { name, ...args } = action;
  if (!parseAiCommandTool([{ type: "function", function: { name, arguments: JSON.stringify(args) } }], Object.keys(knownRadioStations()))) {
    await message.reply(aiCommandRefusalMessage("invalid_action", language)); return;
  }
  const now = Date.now(), identity = `${message.guildId}:${message.channelId}:${message.author.id}:${message.id}`;
  for (const [id, expires] of seen) if (expires <= now) seen.delete(id);
  if (seen.has(identity)) return;
  if (seen.size >= 2000) { await message.reply(language === "fr" ? "Trop de demandes. Réessaie plus tard." : "Too many requests. Try later."); return; }
  seen.set(identity, now + 300000);
  const key = JSON.stringify([scopeKey(message, options), needsVoice(action) ? "music" : action.name]);
  if (activeCommands.has(key)) {
    await message.reply(language === "fr"
      ? "Une action de ce type est déjà en cours."
      : "An action of this kind is already running.");
    return;
  }
  activeCommands.add(key);
  try {
    const executor = commandExecutor(message, language, openai, options);
    if (!await executor.authorize(action)) return;
    // These are ordinary allowlisted actions. Their explicit request and
    // existing AI consent suffice; the handler alone reports the real result.
    await executor.execute(action);
  } finally {
    activeCommands.delete(key);
  }
}

/** Called only for an addressed message, or from !ask/!ia, never for ambient chat. */
export function handleAiCommandRequest(
  message: Message, text: string, openai: OpenAI | null, language: Language, options: CommandOptions = {},
): Promise<boolean> {
  const previous = attempted.get(message); if (previous) return previous;
  const work = runCommandRequest(message, text, openai, language, options); attempted.set(message, work); return work;
}
async function runCommandRequest(message: Message, text: string, openai: OpenAI | null, language: Language, options: CommandOptions): Promise<boolean> {
  // Preserve the existing deterministic help route, without a provider call
  // or new consent prompt for a command that does not send data to an AI.
  if (!commandSafety(text) && extractNaturalHelpCommand(text) === "help") return false;
  const now = Date.now(), scope = scopeKey(message, options);
  for (const [key, pending] of parameters) if (pending.expires <= now) parameters.delete(key);
  let intent = selectAiCommand(text, knownRadioStations());
  if (intent.kind === "none" && hasAiCommandParameterReply(message, options))
    intent = completeAiCommand(parameters.get(scope)!.parameter, text, knownRadioStations());
  if (intent.kind === "none") return false;
  parameters.delete(scope);
  const binding = intent.kind === "clarify" && intent.parameter && parameters.size < 1000
    ? { parameter: intent.parameter, promptId: "", expires: now + 120000 } : undefined;
  if (binding) parameters.set(scope, binding);
  const key = scopeKey(message, options);
  if (activeRequests.has(key)) {
    if (binding && parameters.get(scope) === binding) parameters.delete(scope);
    await message.reply(language === "fr" ? "Une demande est déjà en cours ici. Réessaie dans un instant." : "A request is already running here. Try again shortly.");
    return true;
  }
  activeRequests.add(key);
  try {
    if (intent.kind === "action") {
      await dispatchAiCommand(message, intent.action, language, openai, options);
      return true;
    }
    const executor = commandExecutor(message, language, openai, options);
    // Clarifications use the same base access checks; they never execute part of a request.
    if (!await executor.authorize({ name: "show_help" })) return true;
    const guidance = intent.parameter ? binding
      ? language === "fr" ? " Réponds directement à ce message sous deux minutes, ou reformule la demande complète." : " Reply directly to this message within two minutes, or give the full request."
      : language === "fr" ? " Trop de questions sont ouvertes : reformule la demande complète." : "Too many questions are open: give the full request."
      : "";
    const prompt = await message.reply({ content: (language === "fr" ? `Aucune action exécutée. ${intent.fr}` : `No action executed. ${intent.en}`) + guidance, allowedMentions: { parse: [] } });
    if (binding && parameters.get(scope) === binding && (options.voiceInput || prompt.id))
      binding.promptId = options.voiceInput ? "voice" : prompt.id;
    return true;
  } catch (error) {
    logger.error({ error }, "AI command request failed");
    await message.reply(moduleFallbackMessage("ai", language)).catch(() => null);
    return true;
  } finally {
    if (binding && !binding.promptId && parameters.get(scope) === binding) parameters.delete(scope);
    activeRequests.delete(key);
  }
}
