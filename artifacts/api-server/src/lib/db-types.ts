export interface UserDoc {
  _id: string;
  encryptedData: string;
  birthdayDay?: number;
  birthdayMonth?: number;
  updatedAt: Date;
}

export interface GuildDoc {
  _id: string;
  ttsVoiceId?: string;
  ttsProvider?: "elevenlabs" | "gilles";
  prefix?: string;
  lang?: string;
  casinoNicknameEnabled?: boolean;
  casinoNicknameLastChangedAt?: Date;
  casinoNicknameLastPurchaseId?: string;
  casinoNicknamePending?: {
    attemptId: string;
    userId: string;
    nickname: string;
    previousNickname: string | null;
    price: number;
    status: "processing" | "refund_pending";
    createdAt: Date;
  };
  casinoShopRoles?: Array<{
    roleId: string;
    price: number;
    updatedBy: string;
    updatedAt: Date;
  }>;
  birthdayChannelId?: string | null;
  birthdayEntries?: Array<{ userId: string; userName: string; day: number; month: number }>;
  birthdayLegacyMigrationVersion?: number;
  adminChannelId?: string | null;
  playlists?: Record<string, string[]>;
  voicePickerChannelIds?: string[];
  updatedAt: Date;
}

export interface LikedTrack {
  title: string;
  url: string;
  likedAt: string; // ISO 8601
}

export interface UserData {
  discordId?: string;
  userLang?: string;
  questProfile?: Record<string, unknown>;
  profileVisibility?: {
    quests?: boolean;
    games?: boolean;
  };
  suggestPref?: boolean;
  birthday?: { day: number; month: number; userName: string };
  likes?: LikedTrack[];
}

export interface UserProfileVisibility {
  quests: boolean;
  games: boolean;
}

export type PrivateAgendaReminderStatus = "pending" | "sending" | "sent" | "cancelled" | "failed";
export interface PrivateAgendaRecurrence {
  frequency: "daily" | "weekly";
  weekdays?: number[];
  timezone: string;
  localTime: string;
  endsOn?: string;
}
export interface PrivateAgendaEvent {
  id: string;
  kind: "event" | "timer";
  title: string;
  startsAt: string;
  reminderAt: string | null;
  reminderLeadMs: number;
  reminderStatus: PrivateAgendaReminderStatus;
  reminderPlan?: { at: string; leadMs: number }[];
  reminderClaimedAt?: string;
  recurrence?: PrivateAgendaRecurrence;
  currentOccurrenceId?: string;
  seriesId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PrivateAgendaData {
  userId: string;
  timezone: string;
  events: PrivateAgendaEvent[];
  updatedAt: string;
}

export interface AiMemoryEntry {
  id: string;
  text: string;
  createdAt: string;
}

export type AiPersonaVisibility = "public" | "private";

export interface AiPersonaMemory {
  messageId: string;
  summary: string;
  interestScore: number;
  createdAt: string;
}

export type AiPersonaStyleCategory = "brevity" | "warmth" | "humor" | "questions" | "formality";
export type AiPersonaStyleValue =
  | "concise" | "detailed"
  | "warm" | "neutral"
  | "playful" | "serious"
  | "more" | "fewer"
  | "informal" | "formal";

export type AiPersonaStylePreferences = Partial<Record<AiPersonaStyleCategory, AiPersonaStyleValue>>;

export interface AiPersonaUserLearning {
  userId: string;
  learningConsent: boolean;
  knowledgeMemories: AiPersonaMemory[];
  creatorObservations?: AiPersonaMemory[];
  creatorContributionConsentVersion?: number;
  processedMessageIds: string[];
  messagesAnalyzedTotal: number;
  stylePreferences: AiPersonaStylePreferences;
  privateQuestionsEnabled?: boolean;
  lastPrivateQuestionCheckAt?: string;
  lastPrivateQuestionAt?: string;
  pendingPrivateQuestion?: string;
  pendingPrivateQuestionMessageId?: string;
  pendingPrivateQuestionAt?: string;
  updatedAt: string;
}

export interface AiPersonaSharedReport {
  reporterId: string;
  reason?: string;
  createdAt: string;
}

export interface AiPersonaShared {
  publishedAt: string;
  tone?: string;
  reports?: AiPersonaSharedReport[];
  adoptions?: number;
}

export interface AiPersonaRecord {
  id: string;
  ttsVoiceId?: string;
  ownerId: string;
  guildId: string | null;
  authorizedGuildIds?: string[];
  name: string;
  description: string;
  profile: string;
  visualDescription?: string;
  visualSeed?: number;
  visibility: AiPersonaVisibility;
  shared?: AiPersonaShared;
  avatarConsent: boolean;
  generatedAvatarBase64?: string;
  customAvatarBase64?: string;
  avatarCdnUrl?: string;
  avatarCdnUpdatedAt?: string;
  avatarImageOptimized?: boolean;
  recentReplyMessageIds?: string[];
  knowledgeSummaries: string[];
  knowledgeMemories?: AiPersonaMemory[];
  learnedMessageIds: string[];
  processedMessageIds?: string[];
  userLearning?: AiPersonaUserLearning[];
  messagesAnalyzedTotal: number;
  learningConsent: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AiPersonaSessionRecord {
  userId: string;
  guildId: string | null;
  activePersonaId: string | null;
  lastPersonaId?: string;
  pendingDraft?: {
    name: string;
    description: string;
    waitingFor: "name" | "description" | "tone" | "avatar" | "preview";
    tone?: string;
    avatarUrl?: string;
    guided?: boolean;
  };
}

export interface AiPersonaPublicProfileRecord {
  ownerId: string;
  guildId: string;
  text: string;
  updatedAt: string;
}

export interface AiMemoryDoc {
  _id: string;
  encryptedData: string;
  updatedAt: Date;
}

export interface OneTimeDiscordActionDoc {
  _id: string;
  claimedAt: Date;
}

export interface AiPersonaDoc {
  _id: string;
  ownerKey: string;
  guildKey: string | null;
  guildKeys?: string[];
  visibility: AiPersonaVisibility;
  /** Non-sensitive index marker: true only when the creator opted in to the cross-server gallery. */
  sharedPublished?: boolean;
  sharedPublishedAt?: Date | null;
  encryptedData: string;
  updatedAt: Date;
}

export interface AiPersonaSessionDoc {
  _id: string;
  ownerKey: string;
  scopeKey: string;
  encryptedData: string;
  updatedAt: Date;
}

export interface AiPersonaPublicProfileDoc {
  _id: string;
  ownerKey: string;
  guildKey: string;
  encryptedData: string;
  updatedAt: Date;
}

export interface PrivateAgendaDoc {
  _id: string; // hashed Discord user id; contents are AES-GCM encrypted
  encryptedData: string;
  updatedAt: Date;
}

export interface AiTimezoneDoc {
  _id: string; // hashed Discord user id
  place: string;
  timezone: string;
  updatedAt: Date;
}

export interface BetaTesterDoc {
  _id: string; // Discord user id
  addedBy: string;
  addedAt: Date;
}

// ── MongoDB client ────────────────────────────────────────────────────────

// ── Logo brands cache ───────────────────────────────────────────────────────

export interface LogoBrandCacheDoc {
  _id: "logo_brands";
  brands: unknown[];
  updatedAt: Date;
}

// ── Logo brands store (per-brand documents with OCR test results) ──────────────

export interface LogoBrandMongoDoc {
  _id: string;           // domain, e.g. "apple.com"
  name: string;
  aliases: string[];
  domain: string;
  category: string;
  country: string;
  tier: 1 | 2 | 3;
  hints: string[];
  textLogo?: boolean;    // manual flag (pre-OCR era)
  // Image test results
  imageOk: boolean | null;
  imageSizeBytes: number | null;
  hasTextLogo: boolean | null;   // OCR detected brand name in image
  detectedText: string | null;   // raw OCR output
  lastTested: Date | null;
  // Admin overrides
  manualExclude: boolean;
  approved: boolean;     // imageOk && !hasTextLogo && !manualExclude
  updatedAt: Date;
}

export interface ArtistCacheDoc {
  _id: string;
  updatedAt: Date;
}

export interface CustomStationDoc {
  _id: string;
  name: string;
  url: string;
  emoji: string;
  genre: string;
  lang: "fr" | "es" | "en";
  addedBy: string;
  addedAt: Date;
}

// ── Food history ─────────────────────────────────────────────────────────

export interface FoodHistoryEntry {
  productName: string;
  brand: string;
  nutriscoreGrade: string;
  code: string;
  detectedAs: string; // "manual", "OCR: ...", "AI: ..."
  lookedUpAt: Date;
}

export interface FoodHistoryDoc {
  _id: string;           // hashed userId
  entries: FoodHistoryEntry[];
  updatedAt: Date;
}

export const FOOD_HISTORY_MAX = 10;

export interface DailyImageQuotaDoc {
  _id: string;
  count: number;
  updatedAt: Date;
}
export interface TransportPreferencesDoc {
  _id: string; // hashed Discord user id
  encryptedData: string;
  updatedAt: Date;
}
export interface CommandFavoritesDoc {
  _id: string; // hashed Discord user id
  encryptedData: string;
  updatedAt: Date;
}

export interface LegifranceOAuthTokenDoc {
  _id: "legifrance";
  encryptedRefreshToken: string;
  updatedAt: Date;
}

export interface DiscordActivitySessionDoc {
  _id: string; // SHA-256 of the Discord guild id
  sessionId: string;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
}

export interface DiscordActivityStoryDoc {
  _id: string; // SHA-256 of the guild and member ids
  consentAccepted: boolean;
  consentAcceptedAt?: Date;
  encryptedStory?: string;
  updatedAt: Date;
}

export interface CasinoWalletDoc {
  _id: string;
  balance: number;
  recentOperationIds: string[];
  activeGameId?: string | null;
  dailyClaimAt?: Date;
  dailyPlayRewardDate?: string;
  dailyPlayRewardGameId?: string;
  dailyGameChallengeClaimPeriod?: string;
  weeklyGameChallengeClaimPeriod?: string;
  challengeRewardBoosts?: number;
  ownedProfileCosmetics?: string[];
  equippedProfileCosmetics?: Partial<Record<"banner" | "theme" | "title" | "badge", string>>;
  totalTipCoins?: number;
  tipCount?: number;
  lastTipAt?: Date;
  updatedAt: Date;
}
export interface CasinoGameDoc {
  _id: string;
  userId: string;
  guildId: string;
  username: string;
  game: "roulette" | "blackjack" | "shellgame";
  wager: number;
  status: "starting" | "active" | "settling" | "settled" | "rejected" | "cancelled";
  state?: Record<string, unknown>;
  result?: string;
  payout?: number;
  netCoins?: number;
  won?: boolean;
  dailyPlayRewardCoins?: number;
  revision: number;
  messageId?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CasinoRolePurchaseDoc {
  _id: string;
  guildId: string;
  userId: string;
  roleId: string;
  price: number;
  attemptId: string;
  status: "pending" | "refund_pending" | "owned" | "rejected";
  updatedAt: Date;
}

export interface DbStats {
  dataSize: number;    // bytes — uncompressed data
  storageSize: number; // bytes — allocated on disk
  objects: number;     // total document count
  collections: number;
}
