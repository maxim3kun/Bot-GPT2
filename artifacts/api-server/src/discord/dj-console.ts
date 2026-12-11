import type { Message } from "discord.js";
import { ensureVoiceConnection } from "./radio.js";
import { buildDjEmbed, getDjImageFile, getDjImageFilename } from "./dj-embed.js";
import { buildDjButtonRows } from "./dj-buttons.js";

// ── Full DJ console payload (embed + attachment + buttons) ─────────────────────

export function buildDjConsolePayload(guildId: string, highlightMsg?: string) {
  const file     = getDjImageFile(guildId);
  const filename = getDjImageFilename(guildId);
  return {
    embeds:     [buildDjEmbed(guildId, highlightMsg, filename)],
    files:      [file],
    components: buildDjButtonRows(guildId),
  };
}

// ── Open DJ console ───────────────────────────────────────────────────────────

export async function openDjConsole(message: Message): Promise<void> {
  const guildId = message.guildId;
  if (!guildId) {
    await message.reply("❌ This command can only be used in a server.");
    return;
  }

  const voiceChannel = (message.member as { voice?: { channel?: unknown } } | null)?.voice?.channel;
  if (!voiceChannel) {
    await ensureVoiceConnection(message);
    return;
  }

  await message.reply(buildDjConsolePayload(guildId, "🎛️ Welcome to the DJ Console! Control music, volume, and more."));
}
