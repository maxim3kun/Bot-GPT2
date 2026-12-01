export interface ScopedBirthdayEntry {
  userId: string;
  userName: string;
  day: number;
  month: number;
}

export function parseLegacyBirthdayCommand(
  content: string,
  authorId: string,
  prefixes: readonly string[],
): ScopedBirthdayEntry | null {
  for (const prefix of [...new Set(prefixes)].sort((a, b) => b.length - a.length)) {
    if (!content.startsWith(prefix)) continue;
    const command = content.slice(prefix.length).trim();
    const match = command.match(
      /^(?:birthday|anniversaire|b)\s+add\s+(\d{1,2}[/.\\-]\d{1,2})(?:\s+<@!?(\d+)>)?\s*$/i,
    );
    if (!match) continue;
    const date = match[1]!.split(/[/.\\-]/).map(Number);
    const [day, month] = date;
    if (!day || !month || day < 1 || day > 31 || month < 1 || month > 12) return null;
    return {
      userId: match[2] ?? authorId,
      userName: "",
      day,
      month,
    };
  }
  return null;
}

export function getGuildBirthdayEntries<T>(
  birthdaysByGuild: ReadonlyMap<string, ReadonlyMap<string, T>>,
  guildId: string,
): T[] {
  return [...(birthdaysByGuild.get(guildId)?.values() ?? [])];
}
