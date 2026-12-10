// Embeds et boutons « lecture en cours », réponse « pas en vocal ».
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, type Message, ChannelType } from "discord.js";
import { getVoicePickerChannels } from "./voice-picker-channels.js";
import { logger } from "../lib/logger";
import { RadioState } from "./radio-state.js";

// ── Now Playing button helpers ────────────────────────────────────────────────

export function buildNpButtonRows(paused: boolean): ActionRowBuilder<ButtonBuilder>[] {
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId("np:like")
        .setLabel("❤️")
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId("np:dislike")
        .setLabel("👎")
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(paused ? "np:resume" : "np:pause")
        .setLabel(paused ? "▶️" : "⏸️")
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId("np:skip")
        .setLabel("⏭️")
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId("np:stop")
        .setLabel("⏹️")
        .setStyle(ButtonStyle.Danger),
    ),
  ];
}

export function buildRadioNpButtonRows(paused: boolean): ActionRowBuilder<ButtonBuilder>[] {
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId("np:like")
        .setLabel("❤️")
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId("np:dislike")
        .setLabel("👎")
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(paused ? "np:resume" : "np:pause")
        .setLabel(paused ? "▶️" : "⏸️")
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId("np:skip")
        .setLabel("📻")
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId("np:stop")
        .setLabel("⏹️")
        .setStyle(ButtonStyle.Danger),
    ),
  ];
}

// ── Now Playing embed builder ─────────────────────────────────────────────────

interface NowPlayingEmbedOpts {
  title: string;
  url: string;
  duration: string;
  thumbnail: string | null;
  requestedBy?: string;
  queueCount?: number;
  isLive?: boolean;
}

function youtubeThumbnail(url: string): string | null {
  const m = url.match(/[?&]v=([A-Za-z0-9_-]{11})/);
  return m ? `https://i.ytimg.com/vi/${m[1]}/mqdefault.jpg` : null;
}

export function buildNowPlayingEmbed(opts: NowPlayingEmbedOpts): EmbedBuilder {
  const thumb = opts.thumbnail ?? youtubeThumbnail(opts.url);
  const color = opts.isLive ? 0xed4245 : 0x57f287;
  const title = opts.isLive ? "🔴 Live Stream" : "🎵 Now Playing";
  const durationLabel = opts.isLive ? "Status" : "Duration";
  const embed = new EmbedBuilder()
    .setColor(color)
    .setTitle(title)
    .setURL(opts.url)
    .setDescription(`**[${opts.title}](${opts.url})**`)
    .addFields(
      { name: durationLabel, value: opts.duration, inline: true },
      ...(opts.requestedBy ? [{ name: "Requested by", value: `<@${opts.requestedBy}>`, inline: true }] : []),
      ...(opts.queueCount && opts.queueCount > 0 ? [{ name: "Queue", value: `${opts.queueCount} next • \`!queue\``, inline: true }] : []),
    )
  if (thumb) embed.setThumbnail(thumb);
  return embed;
}

export async function disableNpButtonsForState(state: RadioState): Promise<void> {
  if (!state.nowPlayingMsg) return;
  const msg = state.nowPlayingMsg;
  state.nowPlayingMsg = null;
  try {
    await (msg as Message).edit({ components: [] });
  } catch {
    // Message may have been deleted — ignore
  }
}

// ── Voice channel picker (sent when user isn't in a channel) ─────────────────

export async function replyNotInVoice(message: Message, pendingKey?: string): Promise<void> {
  const guild = message.guild;
  if (!guild) {
    await message.reply("❌ You need to be in a voice channel first!");
    return;
  }

  const configuredIds = await getVoicePickerChannels(guild.id);

  // Ensure the channel cache is populated
  if (guild.channels.cache.size === 0) {
    await guild.channels.fetch().catch(() => null);
  }

  const voiceChannels = configuredIds.length > 0
    ? configuredIds
        .map(id => guild.channels.cache.get(id))
        .filter((c): c is NonNullable<typeof c> => c?.type === ChannelType.GuildVoice)
        .slice(0, 2)
    : [...guild.channels.cache.values()]
        .filter(c => c.type === ChannelType.GuildVoice)
        .slice(0, 2);

  if (voiceChannels.length === 0) {
    await message.reply("❌ You need to be in a voice channel first!");
    return;
  }

  // One link button per channel — bot auto-runs the command when user joins within 1 min
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    ...voiceChannels.slice(0, 5).map((ch) =>
      new ButtonBuilder()
        .setLabel(`🔊 ${ch.name.slice(0, 77)}`)
        .setStyle(ButtonStyle.Link)
        .setURL(`https://discord.com/channels/${guild.id}/${ch.id}`),
    ),
  );

  const embed = new EmbedBuilder()
    .setColor(0xe67e22)
    .setDescription("❌ **Join a voice channel** — the command will run automatically.");

  try {
    await message.reply({ embeds: [embed], components: [row] });
  } catch (err) {
    logger.error({ err }, "replyNotInVoice: failed to send voice picker");
    await message.reply("❌ You need to be in a voice channel first!").catch(() => null);
  }
}
