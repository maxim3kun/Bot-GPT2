export interface ScopedBirthdayEntry {
  userId: string;
  userName: string;
  day: number;
  month: number;
}

export function getGuildBirthdayEntries<T>(
  birthdaysByGuild: ReadonlyMap<string, ReadonlyMap<string, T>>,
  guildId: string,
): T[] {
  return [...(birthdaysByGuild.get(guildId)?.values() ?? [])];
}
