import type { Guild, GuildMember, Message } from "discord.js";

const DIRECTORY_TTL_MS = 10 * 60 * 1000;
const DIRECTORY_FETCH_TIMEOUT_MS = 8_000;
const DIRECTORY_FETCH_LIMIT = 1_000;
const DIRECTORY_PROMPT_LIMIT = 80;

interface DirectoryEntry {
  displayName: string;
  username: string;
  roles: string[];
}

interface CachedDirectory {
  expiresAt: number;
  entries: DirectoryEntry[];
  fetchedMemberCount: number;
  totalMembers: number;
}

const directoryCache = new Map<string, CachedDirectory>();
const directoryRequests = new Map<string, Promise<CachedDirectory>>();

function normalize(text: string): string {
  return text.toLocaleLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");
}

export function isGuildPeopleQuestion(text: string): boolean {
  const normalized = normalize(text);
  return /\b(?:qui est|qui sont|qui connait|tu connais|connais[- ]tu|qui tu aimes|qui tu apprecies|who is|who are|who do you like|do you know|members?|people|membres?|personnes?|les gens|ici|here|dans ce serveur|sur ce serveur|in this server|roles?|roles? de|role of|qui a le role|who has the role)\b/.test(normalized);
}

function directoryEntry(member: GuildMember): DirectoryEntry {
  return {
    displayName: member.displayName.slice(0, 80),
    username: member.user.username.slice(0, 80),
    roles: member.roles.cache
      .filter((role) => role.id !== member.guild.id)
      .map((role) => role.name.slice(0, 60))
      .sort((a, b) => a.localeCompare(b))
      .slice(0, 5),
  };
}

async function fetchDirectory(guild: Guild): Promise<CachedDirectory> {
  const members = await guild.members.fetch({
    limit: DIRECTORY_FETCH_LIMIT,
    time: DIRECTORY_FETCH_TIMEOUT_MS,
  });
  const entries = [...members.values()]
    .filter((member) => !member.user.bot)
    .map(directoryEntry)
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
  return {
    expiresAt: Date.now() + DIRECTORY_TTL_MS,
    entries,
    fetchedMemberCount: members.size,
    totalMembers: guild.memberCount,
  };
}

async function getDirectory(guild: Guild): Promise<CachedDirectory> {
  const cached = directoryCache.get(guild.id);
  if (cached && cached.expiresAt > Date.now()) return cached;

  let pending = directoryRequests.get(guild.id);
  if (!pending) {
    pending = fetchDirectory(guild).then((result) => {
      directoryCache.set(guild.id, result);
      return result;
    }).finally(() => directoryRequests.delete(guild.id));
    directoryRequests.set(guild.id, pending);
  }
  return pending;
}

export async function buildGuildMemberDirectoryContext(message: Message, text: string): Promise<string> {
  if (!message.guild || !isGuildPeopleQuestion(text)) return "";

  try {
    const directory = await getDirectory(message.guild);
    const visibleEntries = directory.entries.slice(0, DIRECTORY_PROMPT_LIMIT);
    return [
      "Public server member directory (names and visible role names only):",
      JSON.stringify({
        members: visibleEntries,
        returnedMemberCount: directory.entries.length,
        fetchedMemberCount: directory.fetchedMemberCount,
        totalServerMemberCount: directory.totalMembers,
        truncated: directory.entries.length > visibleEntries.length || directory.fetchedMemberCount < directory.totalMembers,
      }),
      "Use this directory only to recognize members and answer factual questions about visible roles. It is not a record of conversations, opinions, relationships, or private facts. Do not invent personal familiarity or a crush.",
    ].join("\n");
  } catch {
    return "The server member directory could not be loaded for this question. Use only names visible in the current message and do not pretend to know the full member list.";
  }
}
