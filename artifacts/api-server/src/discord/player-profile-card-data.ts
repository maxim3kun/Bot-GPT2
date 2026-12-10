import type { GuildMember, User } from "discord.js";
import { logger } from "../lib/logger.js";
import { getCasinoUserStats } from "./casino-store.js";
import type { PlayerProfileCardData } from "./player-profile.js";
import { getEffectiveLanguage } from "./effective-language.js";
import { USER_LANG_LABELS } from "./user-lang-store.js";
import { getUserProfileVisibility } from "../lib/db.js";
import { getUserQuestData } from "./quests.js";

// ── Player profile card data ─────────────────────────────────────────────────
// Loads everything the profile card needs, degrading gracefully when the
// visibility or casino lookups fail.

export async function loadPlayerProfileCardData(
  user: User,
  member: GuildMember | null,
  guildId: string | null,
  guildName: string | null,
): Promise<PlayerProfileCardData> {
  const language = getEffectiveLanguage(guildId, user.id);
  let profileVisibility = { quests: false, games: false };
  try {
    profileVisibility = await getUserProfileVisibility(user.id);
  } catch (err) {
    logger.warn({ err, guildId }, "Could not load profile visibility for a private cosmetic preview");
  }

  let casino = null;
  let casinoStatsState: PlayerProfileCardData["casinoStatsState"] = "no-server";
  if (guildId) {
    try {
      casino = await getCasinoUserStats(guildId, user.id);
      casinoStatsState = "available";
    } catch (err) {
      logger.warn({ err, guildId }, "Could not load game stats for a private cosmetic preview");
      casinoStatsState = "unavailable";
    }
  }

  return {
    displayName: member?.displayName ?? user.username,
    avatarUrl: user.displayAvatarURL({ size: 512 }),
    language,
    languageLabel: USER_LANG_LABELS[language] ?? "🇬🇧 English",
    isSelf: true,
    accountCreatedAt: user.createdAt,
    guildJoinedAt: member?.joinedAt ?? null,
    guildName,
    roleColor: member?.displayColor,
    quests: getUserQuestData(user.id),
    casino,
    casinoStatsState,
    profileVisibility,
  };
}
