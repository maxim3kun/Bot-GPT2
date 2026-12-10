// Bounded in-memory TTL cache.
//
// Several process-global Maps (Suno callback results, yt-dlp search
// results, login rate-limit entries) only ever grew: expired entries were
// ignored on read but never deleted, and distinct keys accumulated for
// the whole uptime. This cache caps the entry count (oldest evicted
// first, reads refresh recency) and drops expired entries on access.

export class BoundedTtlCache<K, V> {
  private readonly entries = new Map<K, { value: V; expiresAt: number }>();

  constructor(
    private readonly maxEntries: number,
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
  ) {
    if (!Number.isFinite(maxEntries) || maxEntries < 1) {
      throw new Error("BoundedTtlCache: maxEntries must be >= 1");
    }
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new Error("BoundedTtlCache: ttlMs must be > 0");
    }
  }

  get size(): number {
    return this.entries.size;
  }

  get(key: K): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    // Refresh recency so hot keys survive eviction.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  has(key: K): boolean {
    return this.get(key) !== undefined;
  }

  set(key: K, value: V): void {
    this.entries.delete(key);
    if (this.entries.size >= this.maxEntries) {
      this.pruneExpired();
      while (this.entries.size >= this.maxEntries) {
        const oldest = this.entries.keys().next().value as K;
        this.entries.delete(oldest);
      }
    }
    this.entries.set(key, { value, expiresAt: this.now() + this.ttlMs });
  }

  delete(key: K): boolean {
    return this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  /** Drop every expired entry; returns how many were removed. */
  pruneExpired(): number {
    const now = this.now();
    let removed = 0;
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) {
        this.entries.delete(key);
        removed++;
      }
    }
    return removed;
  }
}
