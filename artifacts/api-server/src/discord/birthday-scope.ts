export interface BirthdayEntry {
  userId: string;
  userName: string;
  day: number;
  month: number;
}

export function getGuildBirthdayEntries<T extends { userId: string }>(
  birthdaysByUser: ReadonlyMap<string, T>,
  memberIds: ReadonlySet<string>,
): T[] {
  return [...birthdaysByUser.values()].filter(entry => memberIds.has(entry.userId));
}

export function canDeleteBirthday(authorId: string, birthdayOwnerId: string): boolean {
  return authorId === birthdayOwnerId;
}
