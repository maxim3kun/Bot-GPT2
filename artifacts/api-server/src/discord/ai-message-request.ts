import { ChannelType, type Message } from "discord.js";
import { stripBotMention } from "./ai-conversation-policy.js";
import { hasAiCommandParameterReply } from "./ai-command-dispatch.js";
import { isMessageAiCommand } from "./message-ai-command-routing.js";
import type { AiRequestTraceMode } from "./ai-observability-policy.js";

// ── AI message request classification ────────────────────────────────────────
// Decides whether an incoming Discord message is an AI request (command, DM,
// mention or parameter reply) and describes its surface for tracing.

export function isBotMentioned(message: Message, botId: string): boolean {
  if (message.mentions.users.has(botId)) return true;
  return new RegExp(`<@!?${botId}>`).test(message.content);
}


export interface AiMessageRequestDescriptor {
  surface: string;
  text: string;
  traceMode: AiRequestTraceMode;
  personaAware: boolean;
}

export function describeAiMessageRequest(
  message: Message,
  botId: string,
  prefix: string,
): AiMessageRequestDescriptor | null {
  const content = message.content.trimStart();
  if (content.startsWith(prefix)) {
    const command = content.slice(prefix.length).trim().split(/\s+/, 1)[0]?.toLowerCase();
    if (!isMessageAiCommand(command)) return null;
    return {
      surface: `command:${command}`,
      text: content.slice(prefix.length).trim(),
      traceMode: message.channel.type === ChannelType.DM ? "dm" : "command",
      personaAware: false,
    };
  }
  if (message.channel.type === ChannelType.DM) {
    return { surface: "dm", text: content, traceMode: "dm", personaAware: true };
  }
  if (botId && isBotMentioned(message, botId)) {
    return {
      surface: "mention",
      text: stripBotMention(content, botId),
      traceMode: "mention",
      personaAware: true,
    };
  }
  if (hasAiCommandParameterReply(message)) {
    return { surface: "parameter-reply", text: content, traceMode: "command", personaAware: false };
  }
  return null;
}

