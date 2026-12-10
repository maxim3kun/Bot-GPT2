import { searchAndQueue } from "./radio";
import { processEchoMessage } from "./echo.js";
import { hasDjPendingAdd, consumeDjPendingAdd } from "./dj.js";
import { handleBlindtestMessage } from "./blindtest.js";
import { type MessageHandlerContext } from "./message-handler-context.js";

// Ambient listeners that run before the prefix check: echo processing,
// blindtest hard-mode answer capture and the DJ pending "Add Track" listener.
// Extracted from the messageCreate pipeline without behaviour changes.

export async function handleAmbientMessageListeners(ctx: MessageHandlerContext): Promise<boolean> {
  const { client, message, content, guildPrefix } = ctx;
  // --- Echo processing (runs before prefix check) ---
  await processEchoMessage(message, client.user?.id ?? "").catch(() => null);

  // --- Blindtest hard-mode answer capture ---
  if (message.guildId && !content.startsWith(guildPrefix)) {
    const handled = await handleBlindtestMessage(message).catch(() => false);
    if (handled) return true;
  }

  // --- DJ pending "Add Track" listener ---
  if (message.guildId && hasDjPendingAdd(message.guildId, message.author.id)) {
    consumeDjPendingAdd(message.guildId, message.author.id);
    const query = content.trim();
    if (query) {
      await searchAndQueue(message, query);
      // Refresh the DJ console embed if we can find a recent one
    }
    return true;
  }
  return false;
}
