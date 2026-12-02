// The immutable Discord account ID configured as the bot owner.
export const DISCORD_OWNER_ID = "562005937884233730";

export function isBotOwner(userId: string): boolean {
  return userId === DISCORD_OWNER_ID;
}

export type OwnerGuildSettingsAuthorization = {
  actorId: string;
  guildId: string;
};

export function isOwnerAuthorizedForGuildSettings(
  userId: string,
  guildId: string | null,
  authorization?: OwnerGuildSettingsAuthorization,
): boolean {
  return Boolean(
    authorization
    && isBotOwner(userId)
    && authorization.actorId === userId
    && authorization.guildId === guildId,
  );
}
