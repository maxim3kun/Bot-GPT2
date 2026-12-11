// ── Escalating troll-ban system ───────────────────────────────────────────────
//
// Level 0 — warned (troll message shown, no block yet)
// Level 1 — 3-min unknown-command block (real commands still work)
// Level 2 — 12h unknown-command block (real commands still work)
// Level 3 — 2h full block (ALL commands including !help) + admin notify
// Level 4 — permanent full ban + admin notify

export interface BanRecord {
  level: 0 | 1 | 2 | 3 | 4;
  blockedUntil: number;   // epoch ms; 0 = not blocked; Infinity = permanent
  levelSetAt: number;     // when this level was imposed
  permanent: boolean;
}

export interface BlockStatus {
  blocked: boolean;
  fullBlock: boolean;   // true = all commands blocked (levels 3 & 4)
  permanent: boolean;
  remainingMs: number;  // ms until unblock; 0 if permanent
  level: number;
}

export const banMap = new Map<string, BanRecord>();

const L1_DURATION  = 3  * 60 * 1000;               // 3 minutes
const L2_DURATION  = 12 * 60 * 60 * 1000;           // 12 hours
const L3_DURATION  = 2  * 60 * 60 * 1000;           // 2 hours
const L1_WINDOW    = 6  * 60 * 60 * 1000;           // reoffend within 6h after L1 → L2
const L2_WINDOW    = 12 * 60 * 60 * 1000;           // reoffend within 12h after L2 → L3
const L3_WINDOW    = 3  * 24 * 60 * 60 * 1000;      // reoffend within 3 days after L3 → L4

/** Returns the current full-block status (levels 3 & 4). Level 1/2 are handled inside handleUnknownCommand. */
export function checkCommandBlock(userId: string): BlockStatus {
  const rec = banMap.get(userId);
  if (!rec) return { blocked: false, fullBlock: false, permanent: false, remainingMs: 0, level: 0 };

  const now = Date.now();

  if (rec.permanent) {
    return { blocked: true, fullBlock: true, permanent: true, remainingMs: 0, level: 4 };
  }

  if (rec.level >= 3 && rec.blockedUntil > now) {
    return { blocked: true, fullBlock: true, permanent: false, remainingMs: rec.blockedUntil - now, level: rec.level };
  }

  return { blocked: false, fullBlock: false, permanent: false, remainingMs: 0, level: rec.level };
}

/** Unblocks a user. Returns false if the user had no record. */
export function unblockUser(userId: string): boolean {
  if (!banMap.has(userId)) return false;
  banMap.delete(userId);
  return true;
}

export interface BanListEntry {
  userId: string;
  level: 0 | 1 | 2 | 3 | 4;
  permanent: boolean;
  remainingMs: number;   // 0 if permanent or level 0 (warned)
  levelSetAt: number;
}

/** Returns all users with an active ban record (any level ≥ 0). */
export function getBanList(): BanListEntry[] {
  const now = Date.now();
  const entries: BanListEntry[] = [];
  for (const [userId, rec] of banMap) {
    entries.push({
      userId,
      level: rec.level,
      permanent: rec.permanent,
      remainingMs: rec.permanent ? 0 : Math.max(0, rec.blockedUntil - now),
      levelSetAt: rec.levelSetAt,
    });
  }
  return entries.sort((a, b) => b.level - a.level);
}

/** Escalates the troll level for a user. Returns the new record. */
export function escalateTroll(userId: string): BanRecord {
  const now = Date.now();
  const rec = banMap.get(userId);

  if (!rec) {
    // First troll detection → warning (level 0, no block)
    const newRec: BanRecord = { level: 0, blockedUntil: 0, levelSetAt: now, permanent: false };
    banMap.set(userId, newRec);
    return newRec;
  }

  if (rec.permanent) return rec;

  const age = now - rec.levelSetAt;

  switch (rec.level) {
    case 0: {
      // Was warned → 3-min unknown-command block
      const newRec: BanRecord = { level: 1, blockedUntil: now + L1_DURATION, levelSetAt: now, permanent: false };
      banMap.set(userId, newRec);
      return newRec;
    }
    case 1: {
      if (age <= L1_WINDOW) {
        // Within 6h → 12h unknown-command block
        const newRec: BanRecord = { level: 2, blockedUntil: now + L2_DURATION, levelSetAt: now, permanent: false };
        banMap.set(userId, newRec);
        return newRec;
      }
      // Window expired → reset to warning
      const newRec: BanRecord = { level: 0, blockedUntil: 0, levelSetAt: now, permanent: false };
      banMap.set(userId, newRec);
      return newRec;
    }
    case 2: {
      if (age <= L2_WINDOW) {
        // Within 12h → 2h full block
        const newRec: BanRecord = { level: 3, blockedUntil: now + L3_DURATION, levelSetAt: now, permanent: false };
        banMap.set(userId, newRec);
        return newRec;
      }
      const newRec: BanRecord = { level: 0, blockedUntil: 0, levelSetAt: now, permanent: false };
      banMap.set(userId, newRec);
      return newRec;
    }
    case 3: {
      if (age <= L3_WINDOW) {
        // Within 3 days → permanent ban
        const newRec: BanRecord = { level: 4, blockedUntil: Infinity, levelSetAt: now, permanent: true };
        banMap.set(userId, newRec);
        return newRec;
      }
      const newRec: BanRecord = { level: 0, blockedUntil: 0, levelSetAt: now, permanent: false };
      banMap.set(userId, newRec);
      return newRec;
    }
    case 4:
      return rec;
  }
}

// ── Rapid-fire unknown tracker (initial troll detection gate) ─────────────────

const trollTracker = new Map<string, { count: number; since: number }>();
const TROLL_WINDOW_MS  = 30_000;
const TROLL_THRESHOLD  = 3;

export function recordUnknown(userId: string): boolean {
  const now   = Date.now();
  const entry = trollTracker.get(userId);
  if (!entry || now - entry.since > TROLL_WINDOW_MS) {
    trollTracker.set(userId, { count: 1, since: now });
    return false;
  }
  entry.count++;
  if (entry.count >= TROLL_THRESHOLD) {
    trollTracker.delete(userId);
    return true;
  }
  return false;
}
