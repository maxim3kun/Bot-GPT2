// The immutable Discord account ID configured as the bot owner.
export const DISCORD_OWNER_ID = "562005937884233730";

export function isBotOwner(userId: string): boolean {
  return userId === DISCORD_OWNER_ID;
}
