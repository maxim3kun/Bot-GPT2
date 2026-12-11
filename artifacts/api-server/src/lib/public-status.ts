import { getBotStats, getUptimeSeconds, type BotStats } from "./bot-stats.js";

/**
 * Public, aggregate-only status for the website (www.maximegpt.com).
 *
 * Deliberately minimal: online flag, uptime, guild count and the public
 * invite URL. No user data, no provider usage, no configuration details —
 * those stay behind the authenticated /api/stats.
 */
export interface PublicStatus {
  online: boolean;
  uptimeSeconds: number;
  guildCount: number;
  botTag: string;
  inviteUrl: string | null;
  websiteUrl: string;
  // Public Discord application id of the Activity, so the website can
  // embed /activity/<clientId> (the bare /activity route has no app id
  // and the page cannot start outside Discord). Id only, never a secret.
  activityClientId: string | null;
}

export function resolveActivityClientId(
  environment: Partial<Pick<
    NodeJS.ProcessEnv,
    "DISCORD_ACTIVITY_CLIENT_ID" | "DISCORD_CLIENT_ID" | "VITE_DISCORD_CLIENT_ID"
  >> = process.env,
  fallbackBotId = "",
): string | null {
  const candidate = environment.DISCORD_ACTIVITY_CLIENT_ID?.trim()
    || environment.DISCORD_CLIENT_ID?.trim()
    || environment.VITE_DISCORD_CLIENT_ID?.trim()
    || fallbackBotId.trim();
  return /^\d{17,20}$/.test(candidate) ? candidate : null;
}

export const WEBSITE_URL = "https://www.maximegpt.com/";

export function buildInviteUrl(botId: string): string | null {
  if (!/^\d{17,20}$/.test(botId)) return null;
  const params = new URLSearchParams({
    client_id: botId,
    scope: "bot applications.commands",
  });
  return `https://discord.com/oauth2/authorize?${params.toString()}`;
}

export function buildPublicStatus(
  stats: Readonly<BotStats> = getBotStats(),
  uptimeSeconds: number = getUptimeSeconds(),
): PublicStatus {
  return {
    online: stats.botId !== "",
    uptimeSeconds: Math.max(0, Math.floor(uptimeSeconds)),
    guildCount: Math.max(0, Math.floor(stats.guildCount) || 0),
    botTag: stats.botTag,
    inviteUrl: buildInviteUrl(stats.botId),
    websiteUrl: WEBSITE_URL,
    activityClientId: resolveActivityClientId(process.env, stats.botId),
  };
}
