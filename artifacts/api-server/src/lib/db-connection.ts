import { MongoClient, type Db, type Collection } from "mongodb";
import { logger } from "./logger.js";
import { decrypt, encrypt, hasEncryptionKey } from "./db-crypto.js";
import type {
  AiMemoryDoc, AiPersonaDoc, AiPersonaPublicProfileDoc, AiPersonaSessionDoc,
  AiTimezoneDoc, ArtistCacheDoc, BetaTesterDoc, CasinoGameDoc, CasinoRolePurchaseDoc,
  CasinoWalletDoc, CommandFavoritesDoc, CustomStationDoc, DailyImageQuotaDoc, DbStats,
  DiscordActivitySessionDoc, DiscordActivityStoryDoc, FoodHistoryDoc, GuildDoc,
  LegifranceOAuthTokenDoc, LogoBrandCacheDoc, LogoBrandMongoDoc, OneTimeDiscordActionDoc,
  PrivateAgendaDoc, TransportPreferencesDoc, UserDoc,
} from "./db-types.js";

// ── Config ────────────────────────────────────────────────────────────

// DATABASE_URL is the sole project database secret. Never interpret a
// PostgreSQL connection string as a MongoDB address.
const _dbUrl = process.env["DATABASE_URL"] ?? "";
const mongoUrl = /^mongodb(?:\+srv)?:\/\//.test(_dbUrl) ? _dbUrl : "";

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
/** Shared /live companion state: one public document, no personal data. */
export function getCompanionStateCollection<T extends import("mongodb").Document>(): Collection<T> | null {
  return db?.collection<T>("companion_state") ?? null;
}
/** Monthly provider-usage totals only (Groq/ElevenLabs/Suno/images); no user data. */
export function getProviderUsageMonthlyCollection<T extends import("mongodb").Document>(): Collection<T> | null {
  return db?.collection<T>("provider_usage_monthly") ?? null;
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
export let privateAgendaCol: Collection<PrivateAgendaDoc> | null = null;
export let transportPreferencesCol: Collection<TransportPreferencesDoc> | null = null;
export let commandFavoritesCol: Collection<CommandFavoritesDoc> | null = null;
export let oneTimeDiscordActionsCol: Collection<OneTimeDiscordActionDoc> | null = null;
export let legifranceOAuthTokensCol: Collection<LegifranceOAuthTokenDoc> | null = null;
export let discordActivitySessionsCol: Collection<DiscordActivitySessionDoc> | null = null;
export let discordActivityStoriesCol: Collection<DiscordActivityStoryDoc> | null = null;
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
export let casinoWalletsCol: Collection<CasinoWalletDoc> | null = null;
export let casinoGamesCol: Collection<CasinoGameDoc> | null = null;
export let casinoRolePurchasesCol: Collection<CasinoRolePurchaseDoc> | null = null;

/** True when MongoDB is connected AND encryption key is ready (required for user-data CRUD). */
export function isDbReady(): boolean {
  return db !== null && hasEncryptionKey();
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
  if (!hasEncryptionKey()) {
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

// ── DB storage stats ────────────────────────────────────────────────────────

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
