import { logger } from "./logger.js";
import { decrypt, encrypt, hashUserId, hasEncryptionKey } from "./db-crypto.js";
import { usersCol } from "./db-connection.js";
import type { UserData, UserProfileVisibility } from "./db-types.js";

// ── User CRUD ──────────────────────────────────────────────────────────

export async function getUserData(discordId: string): Promise<UserData | null> {
  if (!usersCol || !hasEncryptionKey()) return null;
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
  if (!usersCol || !hasEncryptionKey()) {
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
  if (!usersCol || !hasEncryptionKey()) return false;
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
  if (!usersCol || !hasEncryptionKey()) return false;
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
  if (!usersCol || !hasEncryptionKey()) return null;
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
  if (!usersCol || !hasEncryptionKey()) return [];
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
  if (!usersCol || !hasEncryptionKey()) return [];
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
