import { MongoClient, type Db, type Collection, type Filter } from "mongodb";
import { createCipheriv, createDecipheriv, randomBytes, createHash } from "crypto";
import { logger } from "./logger.js";
import { isAiPersonaVisibleToViewer } from "./ai-persona-public-view.js";
import { createGuildBullyPersonaRecord } from "../discord/ai-bully-policy.js";

// ── Config ────────────────────────────────────────────────────────────

// DATABASE_URL is the sole project database secret. Never interpret a
// PostgreSQL connection string as a MongoDB address.
const _dbUrl = process.env["DATABASE_URL"] ?? "";
const mongoUrl = /^mongodb(?:\+srv)?:\/\//.test(_dbUrl) ? _dbUrl : "";
const ENCRYPTION_KEY_HEX = process.env["ENCRYPTION_KEY"] ?? "";

let encKey: Buffer | null = null;

if (ENCRYPTION_KEY_HEX) {
  if (ENCRYPTION_KEY_HEX.length !== 64) {
    logger.warn("ENCRYPTION_KEY must be a 64-character hex string (32 bytes) — encryption disabled");
  } else {
    encKey = Buffer.from(ENCRYPTION_KEY_HEX, "hex");
  }
}

// ── SHA-256 hashing ───────────────────────────────────────────────────────

export function hashUserId(discordId: string): string {
  return createHash("sha256").update(discordId).digest("hex");
}

// ── AES-256-GCM encryption ─────────────────────────────────────────────────────

export function encrypt(plaintext: string): string {
  if (!encKey) throw new Error("ENCRYPTION_KEY not configured");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encKey, iv);
  const ct  = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${tag.toString("hex")}:${ct.toString("hex")}`;
}

export function decrypt(data: string): string {
  if (!encKey) throw new Error("ENCRYPTION_KEY not configured");
  const parts = data.split(":");
  if (parts.length !== 3) throw new Error("Invalid encrypted format");
  const iv      = Buffer.from(parts[0]!, "hex");
  const tag     = Buffer.from(parts[1]!, "hex");
  const ct      = Buffer.from(parts[2]!, "hex");
  const decipher = createDecipheriv("aes-256-gcm", encKey, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
}

// ── Document types ─────────────────────────────────────────────────────────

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
    waitingFor: "name" | "description";
  };
}

export interface AiPersonaPublicProfileRecord {
  ownerId: string;
  guildId: string;
  text: string;
  updatedAt: string;
}

interface AiMemoryDoc {
  _id: string;
  encryptedData: string;
  updatedAt: Date;
}

interface OneTimeDiscordActionDoc {
  _id: string;
  claimedAt: Date;
}

interface AiPersonaDoc {
  _id: string;
  ownerKey: string;
  guildKey: string | null;
  guildKeys?: string[];
  visibility: AiPersonaVisibility;
  encryptedData: string;
  updatedAt: Date;
}

interface AiPersonaSessionDoc {
  _id: string;
  ownerKey: string;
  scopeKey: string;
  encryptedData: string;
  updatedAt: Date;
}

interface AiPersonaPublicProfileDoc {
  _id: string;
  ownerKey: string;
  guildKey: string;
  encryptedData: string;
  updatedAt: Date;
}

interface PrivateAgendaDoc {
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

let mongoClient: MongoClient | null = null;
let db: Db | null = null;
let mongoHealthy = false;
/** Public reference data only, never timetables or personal transport searches. */
export function getTransportMetadataCollection(): Collection<import("../discord/transport-metadata-cache.js").MetadataDocument> | null {
  return db?.collection<import("../discord/transport-metadata-cache.js").MetadataDocument>("public_transport_metadata") ?? null;
}
/** Public, kilometre-scale model cache only: no Discord identities or address labels. */
export function getWeatherCacheCollection<T extends import("mongodb").Document>(): Collection<T> | null {
  return db?.collection<T>("public_weather_cache") ?? null;
}
/** Encrypted per-user simulated portfolios only; never exchange credentials or real balances. */
export function getCryptoPaperAccountsCollection<T extends import("mongodb").Document>(): Collection<T> | null {
  return db?.collection<T>("crypto_paper_accounts") ?? null;
}
/** Encrypted, per-Discord-user paper-trading state; indexed metadata is only a hash, status and revision. */
export function getCryptoPaperAutopilotsCollection<T extends import("mongodb").Document>(): Collection<T> | null {
  return db?.collection<T>("crypto_paper_autopilots") ?? null;
}
export function getTransportPreferencesCollection(): Collection<TransportPreferencesDoc> | null {
  return transportPreferencesCol;
}
export function getCommandFavoritesCollection(): Collection<CommandFavoritesDoc> | null {
  return commandFavoritesCol;
}
/** Encrypted, owner-managed custom command replies, partitioned by Discord bot ID. */
export function getCustomBotCommandsCollection<T extends import("mongodb").Document>(): Collection<T> | null {
  return db?.collection<T>("bot_custom_commands") ?? null;
}
export function getConversationMemoryCollection<T extends import("mongodb").Document>(): Collection<T> | null {
  return db?.collection<T>("ai_conversation_memory") ?? null;
}
/** Encrypted, consent-scoped correction claims; source attribution stays encrypted with each entry. */
export function getAiCorrectionsCollection<T extends import("mongodb").Document>(): Collection<T> | null {
  return db?.collection<T>("ai_corrections") ?? null;
}
/** Encrypted per-author, per-server playful-banter markers; never stores message text. */
export function getAiBanterMemoryCollection<T extends import("mongodb").Document>(): Collection<T> | null {
  return db?.collection<T>("ai_banter_memory") ?? null;
}
/** Encrypted owner-managed FAQ entries and enum-only bot style preferences. */
export function getAiOwnerKnowledgeCollection<T extends import("mongodb").Document>(): Collection<T> | null {
  return db?.collection<T>("ai_owner_knowledge") ?? null;
}
/** Encrypted owner-only improvement questions; documents contain no member messages or Discord IDs. */
export function getAiOwnerLearningQuestionsCollection<T extends import("mongodb").Document>(): Collection<T> | null {
  return db?.collection<T>("ai_owner_learning_questions") ?? null;
}
/** Only dedicated, metadata-only bot telemetry collections are exposed here. */
export function getBotTelemetryCollection<T extends import("mongodb").Document>(
  name: "ai_response_feedback" | "ai_response_registry" | "bot_diagnostic_events" | "bot_diagnostic_deliveries",
): Collection<T> | null {
  return db?.collection<T>(name) ?? null;
}
export function getDiscordActivitySessionsCollection(): Collection<DiscordActivitySessionDoc> | null {
  return discordActivitySessionsCol;
}
export function getDiscordActivityStoriesCollection(): Collection<DiscordActivityStoryDoc> | null {
  return discordActivityStoriesCol;
}
/** Cache of fixed, non-personal voice greetings; never stores conversation audio or transcripts. */
export function getVoiceGreetingCacheCollection<T extends import("mongodb").Document>(): Collection<T> | null {
  return db?.collection<T>("voice_greeting_audio_cache") ?? null;
}
interface DailyImageQuotaDoc {
  _id: string;
  count: number;
  updatedAt: Date;
}
interface TransportPreferencesDoc {
  _id: string; // hashed Discord user id
  encryptedData: string;
  updatedAt: Date;
}
interface CommandFavoritesDoc {
  _id: string; // hashed Discord user id
  encryptedData: string;
  updatedAt: Date;
}

interface LegifranceOAuthTokenDoc {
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

export let usersCol: Collection<UserDoc> | null = null;
export let guildsCol: Collection<GuildDoc> | null = null;
export let logoBrandsCacheCol: Collection<LogoBrandCacheDoc> | null = null;
export let logoBrandsCol: Collection<LogoBrandMongoDoc> | null = null;
export let artistCacheCol: Collection<ArtistCacheDoc> | null = null;
export let customStationsCol: Collection<CustomStationDoc> | null = null;
export let foodHistoryCol: Collection<FoodHistoryDoc> | null = null;
export let aiConsentCol: Collection<{
  userId: string;
  status?: "accepted" | "declined";
  consentVersion?: number;
  memoryStatus?: "accepted" | "declined";
  geminiRoutingStatus?: "accepted" | "declined";
  geminiRoutingPromptedAt?: number;
}> | null = null;
export let aiMemoryCol: Collection<AiMemoryDoc> | null = null;
export let aiPersonasCol: Collection<AiPersonaDoc> | null = null;
export let aiPersonaSessionsCol: Collection<AiPersonaSessionDoc> | null = null;
export let aiPersonaPublicProfilesCol: Collection<AiPersonaPublicProfileDoc> | null = null;
export let aiTimezoneCol: Collection<AiTimezoneDoc> | null = null;
let privateAgendaCol: Collection<PrivateAgendaDoc> | null = null;
let transportPreferencesCol: Collection<TransportPreferencesDoc> | null = null;
let commandFavoritesCol: Collection<CommandFavoritesDoc> | null = null;
let oneTimeDiscordActionsCol: Collection<OneTimeDiscordActionDoc> | null = null;
let legifranceOAuthTokensCol: Collection<LegifranceOAuthTokenDoc> | null = null;
let discordActivitySessionsCol: Collection<DiscordActivitySessionDoc> | null = null;
let discordActivityStoriesCol: Collection<DiscordActivityStoryDoc> | null = null;
export let dailyImageQuotaCol: Collection<DailyImageQuotaDoc> | null = null;
export let betaTestersCol: Collection<BetaTesterDoc> | null = null;
export let mgLeaderboardCol: Collection<{
  userId: string; guildId: string; username: string; avatarUrl?: string;
  bestScore: number; gamesPlayed: number; totalWon: number; wins: number; lastPlayed: Date;
}> | null = null;
export let sgStatsCol: Collection<{
  userId: string;
  gamesPlayed: number; wins: number; losses: number;
  currentStreak: number; bestStreak: number;
  coinsEarned: number; xpEarned: number; diamondsFound: number; jackpotsFound: number;
  dailyRewardsClaimed: number; lastPlayed: Date;
  dailyCoinDate: string | null; dailyCoinCount: number;
}> | null = null;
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
export let casinoWalletsCol: Collection<CasinoWalletDoc> | null = null;
export let casinoGamesCol: Collection<CasinoGameDoc> | null = null;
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
export let casinoRolePurchasesCol: Collection<CasinoRolePurchaseDoc> | null = null;

/** True when MongoDB is connected AND encryption key is ready (required for user-data CRUD). */
export function isDbReady(): boolean {
  return db !== null && encKey !== null;
}

export async function getLegifranceOAuthRefreshToken(): Promise<string | null> {
  if (!isDbReady() || !legifranceOAuthTokensCol) return null;
  const document = await legifranceOAuthTokensCol.findOne({ _id: "legifrance" });
  return document ? decrypt(document.encryptedRefreshToken) : null;
}

export async function saveLegifranceOAuthRefreshToken(token: string): Promise<void> {
  if (!isDbReady() || !legifranceOAuthTokensCol) {
    throw new Error("MongoDB and ENCRYPTION_KEY are required to store the Legifrance OAuth token.");
  }
  const refreshToken = token.trim();
  if (!refreshToken) throw new Error("A Legifrance refresh token is required.");
  await legifranceOAuthTokensCol.updateOne(
    { _id: "legifrance" },
    { $set: { encryptedRefreshToken: encrypt(refreshToken), updatedAt: new Date() } },
    { upsert: true },
  );
}

/** True when MongoDB is connected (no encryption key required). Used for non-sensitive collections like logo_brands. */
export function isMongoConnected(): boolean {
  return db !== null;
}

/** Reports the latest known MongoDB heartbeat state without changing JSON fallback behavior. */
export function isMongoAvailable(): boolean {
  return db !== null && mongoHealthy;
}

export async function connectDb(): Promise<void> {
  if (!mongoUrl) {
    mongoHealthy = false;
    logger.warn("DATABASE_URL is missing or is not a MongoDB URL — running without MongoDB (JSON fallback active)");
    return;
  }
  if (!encKey) {
    logger.warn("ENCRYPTION_KEY not set — user-data encryption disabled; logo/guild data will still use MongoDB if DATABASE_URL is configured");
  }
  try {
    mongoClient = new MongoClient(mongoUrl, {
      connectTimeoutMS: 10_000,
      serverSelectionTimeoutMS: 10_000,
    });
    mongoClient.on("serverHeartbeatSucceeded", () => {
      mongoHealthy = true;
    });
    mongoClient.on("serverHeartbeatFailed", () => {
      mongoHealthy = false;
    });
    await mongoClient.connect();
    db = mongoClient.db();
    mongoHealthy = true;
    usersCol  = db.collection<UserDoc>("users");
    guildsCol = db.collection<GuildDoc>("guilds");
    logoBrandsCacheCol = db.collection<LogoBrandCacheDoc>("logo_brands_cache");
    logoBrandsCol = db.collection<LogoBrandMongoDoc>("logo_brands");
    artistCacheCol = db.collection<ArtistCacheDoc>("artist_cache");
    customStationsCol = db.collection<CustomStationDoc>("custom_radio_stations");
    foodHistoryCol = db.collection<FoodHistoryDoc>("food_history");
    aiConsentCol = db.collection("ai_consent");
    aiMemoryCol = db.collection<AiMemoryDoc>("ai_memory");
    await db.collection("ai_corrections").createIndex({ scopeKey: 1, ownerKey: 1, createdAt: -1 });
    await db.collection("ai_banter_memory").createIndex({ guildKey: 1 });
    aiPersonasCol = db.collection<AiPersonaDoc>("ai_personas");
    aiPersonaSessionsCol = db.collection<AiPersonaSessionDoc>("ai_persona_sessions");
    aiPersonaPublicProfilesCol = db.collection<AiPersonaPublicProfileDoc>("ai_persona_public_profiles");
    aiTimezoneCol = db.collection<AiTimezoneDoc>("ai_timezones");
    privateAgendaCol = db.collection<PrivateAgendaDoc>("private_agendas");
    transportPreferencesCol = db.collection<TransportPreferencesDoc>("transport_preferences");
    commandFavoritesCol = db.collection<CommandFavoritesDoc>("command_favorites");
    oneTimeDiscordActionsCol = db.collection<OneTimeDiscordActionDoc>("one_time_discord_actions");
    legifranceOAuthTokensCol = db.collection<LegifranceOAuthTokenDoc>("civic_oauth_tokens");
    discordActivitySessionsCol = db.collection<DiscordActivitySessionDoc>("discord_activity_sessions");
    discordActivityStoriesCol = db.collection<DiscordActivityStoryDoc>("discord_activity_stories");
    await db.collection("voice_greeting_audio_cache").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    dailyImageQuotaCol = db.collection<DailyImageQuotaDoc>("daily_image_quotas");
    betaTestersCol = db.collection<BetaTesterDoc>("beta_testers");
    await aiConsentCol.createIndex({ userId: 1 }, { unique: true });
    await aiMemoryCol.createIndex({ updatedAt: -1 });
    await aiPersonasCol.createIndex({ ownerKey: 1, updatedAt: -1 });
    await aiPersonasCol.createIndex({ guildKey: 1, visibility: 1, updatedAt: -1 });
    await aiPersonasCol.createIndex({ guildKeys: 1, visibility: 1, updatedAt: -1 });
    await aiPersonaSessionsCol.createIndex({ ownerKey: 1, scopeKey: 1 }, { unique: true });
    await aiPersonaPublicProfilesCol.createIndex({ ownerKey: 1, guildKey: 1 }, { unique: true });
    await aiTimezoneCol.createIndex({ updatedAt: -1 });
    await privateAgendaCol.createIndex({ updatedAt: -1 });
    await discordActivitySessionsCol.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await dailyImageQuotaCol.createIndex({ updatedAt: 1 }, { expireAfterSeconds: 60 * 24 * 60 * 60 });
    await betaTestersCol.createIndex({ addedAt: -1 });
    mgLeaderboardCol = db.collection("mg_leaderboard");
    await mgLeaderboardCol.createIndex({ guildId: 1, bestScore: -1 });
    await mgLeaderboardCol.createIndex({ userId: 1, guildId: 1 }, { unique: true });
    sgStatsCol = db.collection("sg_stats");
    await sgStatsCol.createIndex({ userId: 1 }, { unique: true });
    casinoWalletsCol = db.collection<CasinoWalletDoc>("casino_wallets");
    casinoGamesCol = db.collection<CasinoGameDoc>("casino_games");
    casinoRolePurchasesCol = db.collection<CasinoRolePurchaseDoc>("casino_role_purchases");
    await casinoGamesCol.createIndex({ guildId: 1, status: 1, updatedAt: -1 });
    await casinoGamesCol.createIndex({ userId: 1, status: 1, game: 1 });
    await casinoGamesCol.createIndex({ guildId: 1, userId: 1, status: 1 });
    await casinoRolePurchasesCol.createIndex({ guildId: 1, userId: 1, status: 1 });
    await logoBrandsCol.createIndex({ tier: 1, approved: 1 });
    await usersCol.createIndex({ birthdayDay: 1, birthdayMonth: 1 }, { sparse: true });
    logger.info("MongoDB connected");
  } catch (err) {
    logger.error({ err }, "MongoDB connection failed — running without MongoDB (JSON fallback active)");
    mongoHealthy = false;
    mongoClient = null;
    db          = null;
    usersCol    = null;
    guildsCol   = null;
    dailyImageQuotaCol = null;
    aiMemoryCol = null;
    aiPersonaPublicProfilesCol = null;
    transportPreferencesCol = null;
    commandFavoritesCol = null;
    discordActivitySessionsCol = null;
    discordActivityStoriesCol = null;
    casinoWalletsCol = null;
    casinoGamesCol = null;
    casinoRolePurchasesCol = null;
    betaTestersCol = null;
  }
}

// ── Beta tester access ──────────────────────────────────────────────────────

export async function addBetaTester(userId: string, addedBy: string): Promise<boolean> {
  if (!betaTestersCol) return false;
  try {
    const existing = await betaTestersCol.findOne({ _id: userId });
    if (existing) return false;
    await betaTestersCol.insertOne({ _id: userId, addedBy, addedAt: new Date() });
    return true;
  } catch (err) {
    logger.error({ err }, "addBetaTester failed");
    return false;
  }
}

export async function removeBetaTester(userId: string): Promise<boolean> {
  if (!betaTestersCol) return false;
  try {
    const result = await betaTestersCol.deleteOne({ _id: userId });
    return result.deletedCount > 0;
  } catch (err) {
    logger.error({ err }, "removeBetaTester failed");
    return false;
  }
}

export async function isBetaTester(userId: string): Promise<boolean> {
  if (!betaTestersCol) return false;
  try {
    const doc = await betaTestersCol.findOne({ _id: userId });
    return !!doc;
  } catch (err) {
    logger.error({ err }, "isBetaTester failed");
    return false;
  }
}

export async function listBetaTesters(): Promise<BetaTesterDoc[]> {
  if (!betaTestersCol) return [];
  try {
    return await betaTestersCol.find({}).sort({ addedAt: -1 }).toArray();
  } catch (err) {
    logger.error({ err }, "listBetaTesters failed");
    return [];
  }
}

// ── AI timezone preference ───────────────────────────────────────────────────

export async function getAiTimezone(discordId: string): Promise<AiTimezoneDoc | null> {
  if (!aiTimezoneCol) return null;
  try {
    return await aiTimezoneCol.findOne({ _id: hashUserId(discordId) });
  } catch (err) {
    logger.error({ err }, "getAiTimezone failed");
    return null;
  }
}

export async function saveAiTimezone(discordId: string, place: string, timezone: string): Promise<void> {
  if (!aiTimezoneCol) return;
  try {
    await aiTimezoneCol.updateOne(
      { _id: hashUserId(discordId) },
      { $set: { place, timezone, updatedAt: new Date() } },
      { upsert: true },
    );
  } catch (err) {
    logger.error({ err }, "saveAiTimezone failed");
  }
}

// ── AI memory CRUD ────────────────────────────────────────────────────────
// Memory is always encrypted and keyed by a one-way hash of the Discord scope.
// User memories use guildId + userId; server memories use guildId + "server".

function aiMemoryId(guildId: string, userId: string): string {
  return `${hashUserId(guildId)}:${hashUserId(userId)}`;
}

export async function getAiMemory(guildId: string, userId: string): Promise<AiMemoryEntry[]> {
  if (!aiMemoryCol || !encKey) return [];
  try {
    const doc = await aiMemoryCol.findOne({ _id: aiMemoryId(guildId, userId) });
    if (!doc) return [];
    const parsed = JSON.parse(decrypt(doc.encryptedData)) as { entries?: AiMemoryEntry[] };
    return Array.isArray(parsed.entries) ? parsed.entries.slice(-20) : [];
  } catch (err) {
    logger.error({ err }, "getAiMemory failed");
    return [];
  }
}

export async function saveAiMemory(
  guildId: string,
  userId: string,
  entries: AiMemoryEntry[],
): Promise<boolean> {
  if (!aiMemoryCol || !encKey) return false;
  try {
    const bounded = entries
      .filter((entry) => entry.text.trim().length > 0)
      .slice(-20)
      .map((entry) => ({ ...entry, text: entry.text.trim().slice(0, 500) }));
    await aiMemoryCol.updateOne(
      { _id: aiMemoryId(guildId, userId) },
      {
        $set: {
          encryptedData: encrypt(JSON.stringify({ entries: bounded })),
          updatedAt: new Date(),
        },
      },
      { upsert: true },
    );
    return true;
  } catch (err) {
    logger.error({ err }, "saveAiMemory failed");
    return false;
  }
}

export async function clearAiMemory(guildId: string, userId: string): Promise<boolean> {
  if (!aiMemoryCol) return false;
  try {
    await aiMemoryCol.deleteOne({ _id: aiMemoryId(guildId, userId) });
    return true;
  } catch (err) {
    logger.error({ err }, "clearAiMemory failed");
    return false;
  }
}

/** Claim a fixed one-time Discord action atomically; never falls back to memory-only state. */
export async function claimOneTimeDiscordAction(
  actionId: string,
): Promise<"claimed" | "already_claimed" | "unavailable"> {
  if (!oneTimeDiscordActionsCol || !/^[a-z0-9:_-]{1,120}$/i.test(actionId)) return "unavailable";
  try {
    await oneTimeDiscordActionsCol.insertOne({ _id: actionId, claimedAt: new Date() });
    return "claimed";
  } catch (error) {
    if ((error as { code?: number }).code === 11000) return "already_claimed";
    logger.error({ error }, "claimOneTimeDiscordAction failed");
    return "unavailable";
  }
}

// ── AI personas ─────────────────────────────────────────────────────────────
// Persona content and generated avatar bytes are encrypted; searchable scope
// keys are one-way hashes so private records aren't indexed by Discord IDs.

function decodeAiPersona(doc: AiPersonaDoc): AiPersonaRecord {
  return JSON.parse(decrypt(doc.encryptedData)) as AiPersonaRecord;
}

function requireAiPersonaStorage(): Collection<AiPersonaDoc> {
  if (!aiPersonasCol || !encKey) {
    throw new Error("MongoDB and ENCRYPTION_KEY are required for persona storage");
  }
  return aiPersonasCol;
}

export async function listAiPersonasOwnedBy(ownerId: string): Promise<AiPersonaRecord[]> {
  const collection = requireAiPersonaStorage();
  const docs = await collection.find({ ownerKey: hashUserId(ownerId) })
    .sort({ updatedAt: -1 })
    .limit(100)
    .toArray();
  return docs.map(decodeAiPersona);
}

export async function listVisibleAiPersonas(
  guildId: string | null,
  userId: string,
): Promise<AiPersonaRecord[]> {
  const collection = requireAiPersonaStorage();
  const filters: Filter<AiPersonaDoc>[] = [{ ownerKey: hashUserId(userId) }];
  if (guildId) {
    const guildKey = hashUserId(guildId);
    filters.push({
      visibility: "public",
      $or: [{ guildKey }, { guildKeys: guildKey }],
    });
  }
  const docs = await collection.find({ $or: filters })
    .sort({ updatedAt: -1 })
    .limit(100)
    .toArray();
  return docs
    .map(decodeAiPersona)
    .filter((persona) => isAiPersonaVisibleToViewer(persona, guildId, userId));
}

/**
 * Creates one shared Bully persona per server. Its stable server-derived id
 * uses MongoDB's unique _id constraint to make concurrent first activations safe.
 */
export async function getOrCreateGuildBullyPersona(guildId: string): Promise<AiPersonaRecord> {
  const collection = requireAiPersonaStorage();
  const persona = createGuildBullyPersonaRecord(guildId);
  const doc: AiPersonaDoc = {
    _id: persona.id,
    ownerKey: hashUserId(persona.ownerId),
    guildKey: hashUserId(guildId),
    visibility: "public",
    encryptedData: encrypt(JSON.stringify(persona)),
    updatedAt: new Date(persona.updatedAt),
  };

  try {
    await collection.insertOne(doc);
    return persona;
  } catch (error) {
    if (!error || typeof error !== "object" || !("code" in error) || error.code !== 11000) {
      throw error;
    }
    const existing = await collection.findOne({ _id: persona.id });
    if (!existing) throw error;
    const saved = decodeAiPersona(existing);
    if (saved.guildId !== guildId || saved.visibility !== "public") {
      throw new Error("Guild Bully persona id resolved to a different server record");
    }
    return saved;
  }
}

export async function getAiPersona(id: string): Promise<AiPersonaRecord | null> {
  const collection = requireAiPersonaStorage();
  const doc = await collection.findOne({ _id: id });
  return doc ? decodeAiPersona(doc) : null;
}

const AI_PERSONA_STYLE_OPTIONS: Record<AiPersonaStyleCategory, AiPersonaStyleValue[]> = {
  brevity: ["concise", "detailed"],
  warmth: ["warm", "neutral"],
  humor: ["playful", "serious"],
  questions: ["more", "fewer"],
  formality: ["informal", "formal"],
};

function sanitizePersonaStylePreferences(
  preferences: AiPersonaStylePreferences | undefined,
): AiPersonaStylePreferences {
  const sanitized: AiPersonaStylePreferences = {};
  for (const [category, value] of Object.entries(preferences ?? {})) {
    if (
      category in AI_PERSONA_STYLE_OPTIONS
      && AI_PERSONA_STYLE_OPTIONS[category as AiPersonaStyleCategory].includes(value as AiPersonaStyleValue)
    ) {
      sanitized[category as AiPersonaStyleCategory] = value as AiPersonaStyleValue;
    }
  }
  return sanitized;
}

export async function saveAiPersona(persona: AiPersonaRecord): Promise<void> {
  const collection = requireAiPersonaStorage();
  if (persona.visibility === "public" && !persona.guildId && !persona.authorizedGuildIds?.length) {
    throw new Error("A public persona must belong to a Discord server");
  }
  const bounded: AiPersonaRecord = {
    ...persona,
    name: persona.name.trim().slice(0, 50),
    authorizedGuildIds: persona.authorizedGuildIds === undefined
      ? undefined
      : [...new Set(persona.authorizedGuildIds.map((id) => id.trim()).filter(Boolean))].slice(0, 500),
    description: persona.description.trim().slice(0, 2_000),
    profile: persona.profile.trim().slice(0, 2_000),
    visualDescription: persona.visualDescription?.trim().slice(0, 2_000),
    visualSeed: Number.isInteger(persona.visualSeed)
      && (persona.visualSeed ?? -1) >= 0
      && (persona.visualSeed ?? 0) <= 0x7fffffff
      ? persona.visualSeed
      : undefined,
    knowledgeSummaries: persona.knowledgeSummaries
      .map((summary) => summary.trim().slice(0, 1_000))
      .filter(Boolean)
      .slice(-20),
    knowledgeMemories: (persona.knowledgeMemories ?? [])
      .map((memory) => ({
        messageId: memory.messageId.trim().slice(0, 64),
        summary: memory.summary.trim().slice(0, 300),
        interestScore: Math.max(0, Math.min(10, Math.floor(memory.interestScore))),
        createdAt: memory.createdAt,
      }))
      .filter((memory) => memory.messageId && memory.summary)
      .sort((a, b) => b.interestScore - a.interestScore || a.createdAt.localeCompare(b.createdAt))
      .slice(0, 2_000),
    learnedMessageIds: [...new Set(persona.learnedMessageIds)].slice(-2_000),
    processedMessageIds: [...new Set([
      ...(persona.processedMessageIds ?? []),
      ...persona.learnedMessageIds,
    ])].slice(-5_000),
    userLearning: (persona.userLearning ?? [])
      .filter((learning) => learning.userId && learning.learningConsent)
      .map((learning) => ({
        userId: learning.userId.slice(0, 64),
        learningConsent: true,
        creatorContributionConsentVersion: Number.isInteger(learning.creatorContributionConsentVersion)
          ? Math.max(0, Math.min(100, Math.floor(learning.creatorContributionConsentVersion!)))
          : undefined,
        knowledgeMemories: (learning.knowledgeMemories ?? [])
          .map((memory) => ({
            messageId: memory.messageId.trim().slice(0, 64),
            summary: memory.summary.trim().slice(0, 300),
            interestScore: Math.max(0, Math.min(10, Math.floor(memory.interestScore))),
            createdAt: memory.createdAt,
          }))
          .filter((memory) => memory.messageId && memory.summary)
          .sort((a, b) => b.interestScore - a.interestScore || a.createdAt.localeCompare(b.createdAt))
          .slice(0, 40),
        creatorObservations: (learning.creatorObservations ?? [])
          .map((memory) => ({
            messageId: memory.messageId.trim().slice(0, 64),
            summary: memory.summary.trim().slice(0, 300),
            interestScore: Math.max(0, Math.min(10, Math.floor(memory.interestScore))),
            createdAt: memory.createdAt,
          }))
          .filter((memory) => memory.messageId && memory.summary)
          .sort((a, b) => b.interestScore - a.interestScore || a.createdAt.localeCompare(b.createdAt))
          .slice(0, 40),
        processedMessageIds: [...new Set(learning.processedMessageIds ?? [])].slice(-300),
        messagesAnalyzedTotal: Math.max(0, Math.min(1_000_000_000, Math.floor(learning.messagesAnalyzedTotal))),
        stylePreferences: sanitizePersonaStylePreferences(learning.stylePreferences),
        privateQuestionsEnabled: learning.privateQuestionsEnabled === true,
        lastPrivateQuestionCheckAt: learning.lastPrivateQuestionCheckAt?.slice(0, 40),
        lastPrivateQuestionAt: learning.lastPrivateQuestionAt?.slice(0, 40),
        pendingPrivateQuestion: learning.pendingPrivateQuestion?.trim().slice(0, 300),
        pendingPrivateQuestionMessageId: learning.pendingPrivateQuestionMessageId?.trim().slice(0, 64),
        pendingPrivateQuestionAt: learning.pendingPrivateQuestionAt?.slice(0, 40),
        updatedAt: learning.updatedAt.slice(0, 40),
      }))
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
      .slice(-100),
    messagesAnalyzedTotal: Math.max(0, Math.min(1_000_000_000, Math.floor(persona.messagesAnalyzedTotal))),
    generatedAvatarBase64: persona.generatedAvatarBase64?.slice(0, 6_000_000),
    customAvatarBase64: persona.customAvatarBase64?.slice(0, 400_000),
    avatarCdnUrl: persona.avatarCdnUrl?.slice(0, 2_000),
    avatarCdnUpdatedAt: persona.avatarCdnUpdatedAt?.slice(0, 40),
    avatarImageOptimized: persona.avatarImageOptimized === true,
    recentReplyMessageIds: [...new Set(persona.recentReplyMessageIds ?? [])].slice(-300),
  };
  const updatedAt = new Date();
  bounded.updatedAt = updatedAt.toISOString();
  await collection.updateOne(
    { _id: bounded.id },
    {
      $set: {
        ownerKey: hashUserId(bounded.ownerId),
        guildKey: bounded.authorizedGuildIds === undefined && bounded.guildId
          ? hashUserId(bounded.guildId)
          : null,
        guildKeys: bounded.authorizedGuildIds === undefined
          ? (bounded.guildId ? [hashUserId(bounded.guildId)] : [])
          : bounded.authorizedGuildIds.map(hashUserId),
        visibility: bounded.visibility,
        encryptedData: encrypt(JSON.stringify(bounded)),
        updatedAt,
      },
    },
    { upsert: true },
  );
}

function aiPersonaSessionId(userId: string, guildId: string | null): string {
  return hashUserId(`ai-persona-session:${guildId ?? "dm"}:${userId}`);
}

function requireAiPersonaSessionStorage(): Collection<AiPersonaSessionDoc> {
  if (!aiPersonaSessionsCol || !encKey) {
    throw new Error("MongoDB and ENCRYPTION_KEY are required for persona sessions");
  }
  return aiPersonaSessionsCol;
}

export async function getAiPersonaSession(
  userId: string,
  guildId: string | null,
): Promise<AiPersonaSessionRecord | null> {
  const collection = requireAiPersonaSessionStorage();
  const doc = await collection.findOne({ _id: aiPersonaSessionId(userId, guildId) });
  if (!doc) return null;
  const session = JSON.parse(decrypt(doc.encryptedData)) as AiPersonaSessionRecord;
  return session.userId === userId && session.guildId === guildId ? session : null;
}

export async function saveAiPersonaSession(session: AiPersonaSessionRecord): Promise<void> {
  const collection = requireAiPersonaSessionStorage();
  const id = aiPersonaSessionId(session.userId, session.guildId);
  if (!session.activePersonaId && !session.lastPersonaId && !session.pendingDraft) {
    await collection.deleteOne({ _id: id, ownerKey: hashUserId(session.userId) });
    return;
  }
  const bounded: AiPersonaSessionRecord = {
    userId: session.userId,
    guildId: session.guildId,
    activePersonaId: session.activePersonaId?.slice(0, 64) ?? null,
    ...(session.lastPersonaId ? { lastPersonaId: session.lastPersonaId.slice(0, 64) } : {}),
    ...(session.pendingDraft ? {
      pendingDraft: {
        name: session.pendingDraft.name.trim().slice(0, 50),
        description: session.pendingDraft.description.trim().slice(0, 2_000),
        waitingFor: session.pendingDraft.waitingFor,
      },
    } : {}),
  };
  const scopeKey = hashUserId(session.guildId ?? "dm");
  await collection.updateOne(
    { _id: id },
    {
      $set: {
        ownerKey: hashUserId(session.userId),
        scopeKey,
        encryptedData: encrypt(JSON.stringify(bounded)),
        updatedAt: new Date(),
      },
    },
    { upsert: true },
  );
}

function aiPersonaPublicProfileId(ownerId: string, guildId: string): string {
  return hashUserId(`ai-persona-public-profile:${guildId}:${ownerId}`);
}

function requireAiPersonaPublicProfileStorage(): Collection<AiPersonaPublicProfileDoc> {
  if (!aiPersonaPublicProfilesCol || !encKey) {
    throw new Error("MongoDB and ENCRYPTION_KEY are required for persona public profiles");
  }
  return aiPersonaPublicProfilesCol;
}

export async function getAiPersonaPublicProfile(
  ownerId: string,
  guildId: string,
): Promise<AiPersonaPublicProfileRecord | null> {
  const collection = requireAiPersonaPublicProfileStorage();
  const doc = await collection.findOne({
    _id: aiPersonaPublicProfileId(ownerId, guildId),
    ownerKey: hashUserId(ownerId),
    guildKey: hashUserId(guildId),
  });
  if (!doc) return null;
  const profile = JSON.parse(decrypt(doc.encryptedData)) as AiPersonaPublicProfileRecord;
  return profile.ownerId === ownerId && profile.guildId === guildId ? profile : null;
}

export async function saveAiPersonaPublicProfile(
  ownerId: string,
  guildId: string,
  text: string,
): Promise<void> {
  const collection = requireAiPersonaPublicProfileStorage();
  const normalized = text.trim().slice(0, 1_000);
  if (normalized.length < 8) throw new Error("Persona public profile must contain at least 8 characters");
  const updatedAt = new Date().toISOString();
  const profile: AiPersonaPublicProfileRecord = { ownerId, guildId, text: normalized, updatedAt };
  await collection.updateOne(
    {
      _id: aiPersonaPublicProfileId(ownerId, guildId),
      ownerKey: hashUserId(ownerId),
      guildKey: hashUserId(guildId),
    },
    {
      $set: {
        ownerKey: hashUserId(ownerId),
        guildKey: hashUserId(guildId),
        encryptedData: encrypt(JSON.stringify(profile)),
        updatedAt: new Date(updatedAt),
      },
    },
    { upsert: true },
  );
}

export async function deleteAiPersonaPublicProfile(ownerId: string, guildId: string): Promise<void> {
  const collection = requireAiPersonaPublicProfileStorage();
  await collection.deleteOne({
    _id: aiPersonaPublicProfileId(ownerId, guildId),
    ownerKey: hashUserId(ownerId),
    guildKey: hashUserId(guildId),
  });
}

export type DailyImageQuotaResult = "reserved" | "limit_reached" | "unavailable";

export async function reserveDailyImageQuota(dayKey: string, limit: number): Promise<DailyImageQuotaResult> {
  const collection = dailyImageQuotaCol;
  if (!collection || !/^\d{4}-\d{2}-\d{2}(?::image)?$/.test(dayKey) || !Number.isInteger(limit) || limit < 1) {
    return "unavailable";
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await collection.updateOne(
        { _id: dayKey, count: { $lt: limit } },
        { $inc: { count: 1 }, $set: { updatedAt: new Date() } },
        { upsert: true },
      );
      return "reserved";
    } catch (error) {
      const isDuplicateKey = typeof error === "object"
        && error !== null
        && "code" in error
        && error.code === 11000;
      if (isDuplicateKey) {
        const current = await collection.findOne({ _id: dayKey }).catch(() => null);
        if ((current?.count ?? 0) >= limit) return "limit_reached";
        continue;
      }
      logger.error({ error }, "Could not reserve daily image quota");
      return "unavailable";
    }
  }
  return "unavailable";
}

export async function releaseDailyImageQuota(dayKey: string): Promise<void> {
  const collection = dailyImageQuotaCol;
  if (!collection || !/^\d{4}-\d{2}-\d{2}(?::image)?$/.test(dayKey)) return;
  try {
    await collection.updateOne(
      { _id: dayKey, count: { $gt: 0 } },
      { $inc: { count: -1 }, $set: { updatedAt: new Date() } },
    );
  } catch (error) {
    logger.error({ error }, "Could not release daily image quota");
  }
}

export async function deleteAiPersona(id: string, ownerId: string): Promise<boolean> {
  const collection = requireAiPersonaStorage();
  const result = await collection.deleteOne({ _id: id, ownerKey: hashUserId(ownerId) });
  return result.deletedCount > 0;
}

// ── Encrypted personal agenda ────────────────────────────────────────────────

function requirePrivateAgendaCollection(): Collection<PrivateAgendaDoc> {
  if (!privateAgendaCol || !encKey) {
    throw new Error("Encrypted private agenda storage is unavailable");
  }
  return privateAgendaCol;
}

function isPrivateAgendaPayload(value: unknown): value is PrivateAgendaData {
  if (!value || typeof value !== "object") return false;
  const data = value as Partial<PrivateAgendaData>;
  if (typeof data.userId !== "string" || typeof data.timezone !== "string" || data.timezone.length > 100
    || typeof data.updatedAt !== "string" || !Number.isFinite(Date.parse(data.updatedAt)) || !Array.isArray(data.events)) {
    return false;
  }
  return data.events.every((candidate) => {
    if (!candidate || typeof candidate !== "object") return false;
    const event = candidate as Partial<PrivateAgendaEvent>;
    const recurrence = event.recurrence;
    const validRecurrence = recurrence === undefined || (
      !!recurrence && typeof recurrence === "object"
      && (recurrence.frequency === "daily" || recurrence.frequency === "weekly")
      && typeof recurrence.timezone === "string" && recurrence.timezone.length > 0 && recurrence.timezone.length <= 100
      && typeof recurrence.localTime === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(recurrence.localTime)
      && (recurrence.endsOn === undefined || (typeof recurrence.endsOn === "string" && /^\d{4}-\d{2}-\d{2}$/.test(recurrence.endsOn)))
      && (recurrence.frequency !== "weekly" || Array.isArray(recurrence.weekdays))
      && (recurrence.weekdays === undefined || (
        recurrence.frequency === "weekly" && Array.isArray(recurrence.weekdays)
        && recurrence.weekdays.length > 0 && recurrence.weekdays.length <= 7
        && recurrence.weekdays.every(day => Number.isInteger(day) && day >= 0 && day <= 6)
        && new Set(recurrence.weekdays).size === recurrence.weekdays.length
      ))
      && (recurrence.frequency !== "daily" || recurrence.weekdays === undefined)
    );
    return typeof event.id === "string" && event.id.length > 0 && event.id.length <= 32
      && (event.kind === "event" || event.kind === "timer")
      && typeof event.title === "string" && event.title.length > 0 && event.title.length <= 120
      && typeof event.startsAt === "string" && Number.isFinite(Date.parse(event.startsAt))
      && (event.reminderAt === null || (typeof event.reminderAt === "string" && Number.isFinite(Date.parse(event.reminderAt))))
      && Number.isSafeInteger(event.reminderLeadMs) && (event.reminderLeadMs ?? -1) >= 0
      && ["pending", "sending", "sent", "cancelled", "failed"].includes(event.reminderStatus ?? "")
      && (event.reminderPlan === undefined || (
        Array.isArray(event.reminderPlan) && event.reminderPlan.length <= 4
        && event.reminderPlan.every(item =>
          !!item && typeof item === "object"
          && typeof item.at === "string" && Number.isFinite(Date.parse(item.at))
          && Number.isSafeInteger(item.leadMs) && item.leadMs >= 0,
        )
      ))
      && validRecurrence
      && (event.currentOccurrenceId === undefined || (typeof event.currentOccurrenceId === "string" && event.currentOccurrenceId.length > 0 && event.currentOccurrenceId.length <= 32))
      && (event.seriesId === undefined || (typeof event.seriesId === "string" && event.seriesId.length > 0 && event.seriesId.length <= 32))
      && typeof event.createdAt === "string" && Number.isFinite(Date.parse(event.createdAt))
      && typeof event.updatedAt === "string" && Number.isFinite(Date.parse(event.updatedAt));
  });
}

export async function getPrivateAgenda(discordId: string): Promise<PrivateAgendaData | null> {
  const collection = requirePrivateAgendaCollection();
  const ownerKey = hashUserId(discordId);
  let doc: PrivateAgendaDoc | null;
  try {
    doc = await collection.findOne({ _id: ownerKey });
  } catch {
    throw new Error("Private agenda storage could not be read");
  }
  if (!doc) return null;
  try {
    const data: unknown = JSON.parse(decrypt(doc.encryptedData));
    if (!isPrivateAgendaPayload(data) || data.userId !== discordId) {
      throw new Error("Private agenda owner or payload is invalid");
    }
    return data;
  } catch {
    logger.error({ ownerKey }, "Private agenda could not be decrypted or validated");
    throw new Error("Private agenda data could not be verified");
  }
}

export async function savePrivateAgenda(discordId: string, data: PrivateAgendaData): Promise<void> {
  const collection = requirePrivateAgendaCollection();
  if (!isPrivateAgendaPayload(data) || data.userId !== discordId) {
    throw new Error("Private agenda owner or payload is invalid");
  }
  const ownerKey = hashUserId(discordId);
  try {
    const updatedAt = new Date();
    const encryptedData = encrypt(JSON.stringify({ ...data, userId: discordId, updatedAt: updatedAt.toISOString() }));
    await collection.updateOne(
      { _id: ownerKey },
      { $set: { encryptedData, updatedAt } },
      { upsert: true },
    );
  } catch {
    throw new Error("Private agenda could not be saved securely");
  }
}

export async function getAllPrivateAgendas(): Promise<PrivateAgendaData[]> {
  const collection = requirePrivateAgendaCollection();
  let docs: PrivateAgendaDoc[];
  try {
    docs = await collection.find({}).toArray();
  } catch {
    throw new Error("Private agenda storage could not be read");
  }
  const agendas: PrivateAgendaData[] = [];
  for (const doc of docs) {
    try {
      const data: unknown = JSON.parse(decrypt(doc.encryptedData));
      if (!isPrivateAgendaPayload(data) || hashUserId(data.userId) !== doc._id) {
        throw new Error("Owner key does not match the encrypted payload");
      }
      agendas.push(data);
    } catch {
      logger.error({ ownerKey: doc._id }, "Private agenda record skipped because it could not be verified");
    }
  }
  return agendas;
}

// ── User CRUD ──────────────────────────────────────────────────────────

export async function getUserData(discordId: string): Promise<UserData | null> {
  if (!usersCol || !encKey) return null;
  try {
    const doc = await usersCol.findOne({ _id: hashUserId(discordId) });
    if (!doc) return null;
    return JSON.parse(decrypt(doc.encryptedData)) as UserData;
  } catch (err) {
    logger.error({ err }, "getUserData failed");
    return null;
  }
}

/** Profile statistics are public by default; fail explicitly if preferences cannot be read. */
export async function getUserProfileVisibility(discordId: string): Promise<UserProfileVisibility> {
  if (!usersCol || !encKey) {
    throw new Error("Profile visibility storage is unavailable");
  }
  try {
    const doc = await usersCol.findOne({ _id: hashUserId(discordId) });
    if (!doc) return { quests: true, games: true };
    const data = JSON.parse(decrypt(doc.encryptedData)) as UserData;
    return {
      quests: data.profileVisibility?.quests !== false,
      games: data.profileVisibility?.games !== false,
    };
  } catch (err) {
    logger.error({ err }, "getUserProfileVisibility failed");
    throw new Error("Profile visibility preferences could not be read");
  }
}

export async function upsertUserData(discordId: string, data: UserData): Promise<boolean> {
  if (!usersCol || !encKey) return false;
  try {
    const hash          = hashUserId(discordId);
    const dataWithId: UserData = { ...data, discordId };
    const encryptedData = encrypt(JSON.stringify(dataWithId));
    if (dataWithId.birthday) {
      await usersCol.updateOne(
        { _id: hash },
        { $set: { encryptedData, birthdayDay: dataWithId.birthday.day, birthdayMonth: dataWithId.birthday.month, updatedAt: new Date() } },
        { upsert: true },
      );
    } else {
      await usersCol.updateOne(
        { _id: hash },
        { $set: { encryptedData, updatedAt: new Date() }, $unset: { birthdayDay: "", birthdayMonth: "" } },
        { upsert: true },
      );
    }
    return true;
  } catch (err) {
    logger.error({ err }, "upsertUserData failed");
    return false;
  }
}

/**
 * Read-modify-write: merges `patch` over the stored UserData for a given Discord user.
 * Bug 3 fix: per-user mutex (Promise chain) so concurrent writes for the same user
 * are serialized instead of overwriting each other.
 */
const _patchLocks = new Map<string, Promise<boolean>>();

export async function patchUserData(discordId: string, patch: Partial<UserData>): Promise<boolean> {
  if (!usersCol || !encKey) return false;
  const key = hashUserId(discordId);
  const prev = _patchLocks.get(key) ?? Promise.resolve(true);
  const next = prev.then(async () => {
    try {
      const existing = (await getUserData(discordId)) ?? {};
      const merged: UserData = { ...existing, ...patch };
      if (patch.profileVisibility) {
        merged.profileVisibility = {
          ...existing.profileVisibility,
          ...patch.profileVisibility,
        };
      }
      return await upsertUserData(discordId, merged);
    } catch (err) {
      logger.error({ err }, "patchUserData failed");
      return false;
    }
  });
  _patchLocks.set(key, next);
  next.finally(() => {
    if (_patchLocks.get(key) === next) _patchLocks.delete(key);
  }).catch(() => null);
  return await next;
}

/** Returns only the language preference from encrypted user records. */
export async function getAllUserLangPreferences(): Promise<Array<{ userId: string; lang: string }> | null> {
  if (!usersCol || !encKey) return null;
  try {
    const docs = await usersCol.find({}).toArray();
    const preferences: Array<{ userId: string; lang: string }> = [];
    for (const doc of docs) {
      try {
        const data = JSON.parse(decrypt(doc.encryptedData)) as UserData;
        if (typeof data.discordId === "string" && typeof data.userLang === "string") {
          preferences.push({ userId: data.discordId, lang: data.userLang });
        }
      } catch (err) {
        logger.error({ hash: doc._id, err }, "Failed to read user language preference");
      }
    }
    return preferences;
  } catch (err) {
    logger.error({ err }, "getAllUserLangPreferences failed");
    return null;
  }
}

/** Stores or removes a language preference without replacing the user's other data. */
export async function saveUserLangPreference(userId: string, lang: string | null): Promise<boolean> {
  return patchUserData(userId, { userLang: lang ?? undefined });
}

export async function getAllUserDocs(): Promise<Array<{ hash: string; data: UserData }>> {
  if (!usersCol || !encKey) return [];
  try {
    const docs = await usersCol.find({}).toArray();
    const out: Array<{ hash: string; data: UserData }> = [];
    for (const doc of docs) {
      try {
        out.push({ hash: doc._id, data: JSON.parse(decrypt(doc.encryptedData)) as UserData });
      } catch (err) {
        logger.error({ err, hash: doc._id }, "Failed to decrypt user doc — skipping");
      }
    }
    return out;
  } catch (err) {
    logger.error({ err }, "getAllUserDocs failed");
    return [];
  }
}

export async function getUsersWithBirthday(day: number, month: number): Promise<UserData[]> {
  if (!usersCol || !encKey) return [];
  try {
    const docs = await usersCol.find({ birthdayDay: day, birthdayMonth: month }).toArray();
    const out: UserData[] = [];
    for (const doc of docs) {
      try {
        out.push(JSON.parse(decrypt(doc.encryptedData)) as UserData);
      } catch (err) {
        logger.error({ err, hash: doc._id }, "Failed to decrypt birthday doc — skipping");
      }
    }
    return out;
  } catch (err) {
    logger.error({ err }, "getUsersWithBirthday failed");
    return [];
  }
}

// ── Guild CRUD ──────────────────────────────────────────────────────────

export async function getGuildDoc(guildId: string): Promise<GuildDoc | null> {
  if (!guildsCol) return null;
  try {
    return await guildsCol.findOne({ _id: guildId });
  } catch (err) {
    logger.error({ err }, "getGuildDoc failed");
    return null;
  }
}

export async function upsertGuildDoc(
  guildId: string,
  patch: Partial<Omit<GuildDoc, "_id" | "updatedAt">>,
): Promise<boolean> {
  if (!guildsCol) return false;
  try {
    await guildsCol.updateOne(
      { _id: guildId },
      { $set: { ...patch, updatedAt: new Date() } },
      { upsert: true },
    );
    return true;
  } catch (err) {
    logger.error({ err }, "upsertGuildDoc failed");
    return false;
  }
}

/** Voice settings must not report success after a swallowed database error. */
export async function setGuildTtsVoice(guildId: string, voiceId: string | null): Promise<void> {
  if (!guildsCol) throw new Error("MongoDB is unavailable");
  await guildsCol.updateOne(
    { _id: guildId },
    voiceId === null
      ? { $unset: { ttsVoiceId: "" }, $set: { updatedAt: new Date() } }
      : { $set: { ttsVoiceId: voiceId, updatedAt: new Date() } },
    { upsert: true },
  );
}

export async function getGuildTtsProvider(guildId: string): Promise<"elevenlabs" | "gilles" | null> {
  if (!guildsCol) throw new Error("MongoDB is unavailable");
  const guild = await guildsCol.findOne({ _id: guildId });
  if (guild?.ttsProvider === "elevenlabs" || guild?.ttsProvider === "gilles") return guild.ttsProvider;
  // Old !voice gilles settings are still meaningful as a local-voice override.
  return guild?.ttsVoiceId === "gilles" ? "gilles" : null;
}

export async function setGuildTtsProvider(
  guildId: string,
  provider: "elevenlabs" | "gilles" | null,
): Promise<void> {
  if (!guildsCol) throw new Error("MongoDB is unavailable");
  await guildsCol.updateOne(
    { _id: guildId },
    provider === null
      ? { $unset: { ttsProvider: "", ttsVoiceId: "" }, $set: { updatedAt: new Date() } }
      : { $set: { ttsProvider: provider, updatedAt: new Date() }, $unset: { ttsVoiceId: "" } },
    { upsert: true },
  );
}

export async function getAllGuildDocs(): Promise<GuildDoc[]> {
  if (!guildsCol) return [];
  try {
    return await guildsCol.find({}).toArray();
  } catch (err) {
    logger.error({ err }, "getAllGuildDocs failed");
    return [];
  }
}

// ── Food history CRUD ───────────────────────────────────────────────────────

export async function saveFoodHistory(discordId: string, entry: FoodHistoryEntry): Promise<void> {
  if (!foodHistoryCol) return;
  try {
    const hash = hashUserId(discordId);
    await foodHistoryCol.updateOne(
      { _id: hash },
      {
        $push: {
          entries: {
            $each: [entry],
            $slice: -FOOD_HISTORY_MAX,
          },
        } as never,
        $set: { updatedAt: new Date() },
      },
      { upsert: true },
    );
  } catch (err) {
    logger.error({ err }, "saveFoodHistory failed");
  }
}

export async function getFoodHistory(discordId: string): Promise<FoodHistoryEntry[]> {
  if (!foodHistoryCol) return [];
  try {
    const doc = await foodHistoryCol.findOne({ _id: hashUserId(discordId) });
    return doc?.entries ?? [];
  } catch (err) {
    logger.error({ err }, "getFoodHistory failed");
    return [];
  }
}

export async function clearFoodHistory(discordId: string): Promise<void> {
  if (!foodHistoryCol) return;
  try {
    await foodHistoryCol.deleteOne({ _id: hashUserId(discordId) });
  } catch (err) {
    logger.error({ err }, "clearFoodHistory failed");
  }
}

// ── DB storage stats ────────────────────────────────────────────────────────

export interface DbStats {
  dataSize: number;    // bytes — uncompressed data
  storageSize: number; // bytes — allocated on disk
  objects: number;     // total document count
  collections: number;
}

export async function getDbStats(): Promise<DbStats | null> {
  if (!db) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const s: any = await db.command({ dbStats: 1 });
    return {
      dataSize:    Number(s.dataSize    ?? 0),
      storageSize: Number(s.storageSize ?? 0),
      objects:     Number(s.objects     ?? 0),
      collections: Number(s.collections ?? 0),
    };
  } catch (err) {
    logger.error({ err }, "getDbStats failed");
    return null;
  }
}
