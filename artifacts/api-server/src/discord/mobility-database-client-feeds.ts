import type { CatalogResource } from "./public-transport.js";
import { API, MAX_FEED_BYTES, MAX_REALTIME_FEED_BYTES, RESOURCE_PROVIDER, SAFE_FEED_ID, type MobilityFeed } from "./mobility-database-config.js";
import { isMobilityDatabaseResource, mobilityRealtimeFeedIds, mobilityRealtimeLink, safeMobilityDatasetUrl, resourceId, safeMobilityRealtimeUrl } from "./mobility-database-safety.js";
import { MobilityDatabaseTransportClientCore } from "./mobility-database-client-core.js";

export class MobilityDatabaseTransportClientFeeds extends MobilityDatabaseTransportClientCore {
  private readonly files = new Map<number, { expiresAt: number; bytes: Uint8Array }>();
  private readonly filePending = new Map<number, Promise<Uint8Array>>();
  private readonly realtimeResourcesCache = new Map<string, { expiresAt: number; resources: CatalogResource[] }>();
  private readonly realtimeResourcesPending = new Map<string, Promise<CatalogResource[]>>();
  private readonly realtimeFiles = new Map<number, { expiresAt: number; bytes: Uint8Array }>();
  private readonly realtimeFilePending = new Map<number, Promise<Uint8Array>>();
  private readonly realtimeFailedUntil = new Map<number, number>();

  async staticFeed(resource: CatalogResource): Promise<Uint8Array> {
    if (!isMobilityDatabaseResource(resource)) throw new Error("Unsupported Mobility Database resource");
    const cached = this.files.get(resource.id);
    if (cached && cached.expiresAt > this.now()) return cached.bytes;
    const pending = this.filePending.get(resource.id);
    if (pending) return pending;
    const work = this.downloadHostedArchive(resource.url).then(bytes => {
      for (const [id, entry] of this.files) if (entry.expiresAt <= this.now()) this.files.delete(id);
      while (this.files.size >= 1) this.files.delete(this.files.keys().next().value!);
      this.files.set(resource.id, { bytes, expiresAt: this.now() + 15 * 60_000 });
      return bytes;
    }).finally(() => this.filePending.delete(resource.id));
    this.filePending.set(resource.id, work);
    return work;
  }

  /** Only use trip-update feeds explicitly associated with this selected static GTFS feed. */
  async realtimeResources(staticResource: CatalogResource, selectedStaticFeedId?: string): Promise<CatalogResource[]> {
    if (!isMobilityDatabaseResource(staticResource)) return [];
    const resourceFeedId = staticResource.metadata?.mobilityFeedId;
    if (selectedStaticFeedId && typeof resourceFeedId === "string" && resourceFeedId !== selectedStaticFeedId) return [];
    const feedId = selectedStaticFeedId ?? resourceFeedId;
    if (typeof feedId !== "string" || !SAFE_FEED_ID.test(feedId)) return [];
    const cached = this.realtimeResourcesCache.get(feedId);
    if (cached && cached.expiresAt > this.now()) return cached.resources;
    const pending = this.realtimeResourcesPending.get(feedId);
    if (pending) return pending;

    const work = (async () => {
      const response = await this.apiJson<unknown>(
        `${API}/v1/gtfs_feeds/${encodeURIComponent(feedId)}/gtfs_rt_feeds`, 2_000);
      if (!Array.isArray(response)) throw new Error("Mobility Database returned an invalid GTFS-Realtime list");
      const resources = response.flatMap((entry: MobilityFeed) => {
        const realtimeId = typeof entry.id === "string" ? entry.id : "";
        const references = Array.isArray(entry.feed_references) ? entry.feed_references : [];
        const entityTypes = Array.isArray(entry.entity_types) ? entry.entity_types : [];
        const auth = entry.source_info?.authentication_type;
        const producerUrl = entry.source_info?.producer_url;
        if (!SAFE_FEED_ID.test(realtimeId) || entry.data_type !== "gtfs_rt" ||
          String(entry.status).toLowerCase() !== "active" ||
          !references.includes(feedId) || !entityTypes.includes("tu") ||
          (auth !== undefined && auth !== null && auth !== 0 && auth !== "0") ||
          typeof producerUrl !== "string") return [];
        let url: URL;
        try { url = safeMobilityRealtimeUrl(producerUrl); } catch { return []; }
        const id = resourceId(`mobilitydatabase-realtime:${realtimeId}`);
        return [{
          id, provider: RESOURCE_PROVIDER, title: "GTFS-Realtime · Mobility Database",
          format: "GTFS-RT", type: mobilityRealtimeLink(feedId, realtimeId), url: url.href, original_url: url.href,
          is_available: true,
        } satisfies CatalogResource];
      }).slice(0, 2);
      this.realtimeResourcesCache.set(feedId, { resources, expiresAt: this.now() + 15 * 60_000 });
      return resources;
    })().finally(() => this.realtimeResourcesPending.delete(feedId));
    this.realtimeResourcesPending.set(feedId, work);
    return work;
  }

  async realtimeFeed(resource: CatalogResource): Promise<Uint8Array> {
    const [staticFeedId, realtimeFeedId] = mobilityRealtimeFeedIds(resource) ?? [];
    if (!isMobilityDatabaseResource(resource) || resource.format !== "GTFS-RT" ||
      !staticFeedId || !realtimeFeedId) {
      throw new Error("Unsupported Mobility Database GTFS-Realtime resource");
    }
    const cached = this.realtimeFiles.get(resource.id);
    if (cached && cached.expiresAt > this.now()) return cached.bytes;
    const failedUntil = this.realtimeFailedUntil.get(resource.id) ?? 0;
    if (failedUntil > this.now()) throw new Error("Mobility Database GTFS-Realtime feed is temporarily unavailable");
    if (failedUntil) this.realtimeFailedUntil.delete(resource.id);
    const pending = this.realtimeFilePending.get(resource.id);
    if (pending) return pending;
    const work = (async () => {
      const url = safeMobilityRealtimeUrl(resource.url);
      const response = await this.request(url.href, { method: "GET" }, 3_000);
      if (!response.ok) throw new Error(`Mobility Database GTFS-Realtime returned HTTP ${response.status}`);
      const length = Number(response.headers.get("content-length"));
      if (Number.isFinite(length) && length > MAX_REALTIME_FEED_BYTES)
        throw new Error("Mobility Database GTFS-Realtime feed exceeds its size limit");
      const bytes = await this.readBody(response, MAX_REALTIME_FEED_BYTES, 2_500);
      if (!bytes.length) throw new Error("Mobility Database GTFS-Realtime response is empty");
      for (const [id, entry] of this.realtimeFiles) if (entry.expiresAt <= this.now()) this.realtimeFiles.delete(id);
      while (this.realtimeFiles.size >= 16) this.realtimeFiles.delete(this.realtimeFiles.keys().next().value!);
      this.realtimeFiles.set(resource.id, { bytes, expiresAt: this.now() + 12_000 });
      return bytes;
    })().catch(error => {
      for (const [id, until] of this.realtimeFailedUntil) if (until <= this.now()) this.realtimeFailedUntil.delete(id);
      while (this.realtimeFailedUntil.size >= 16)
        this.realtimeFailedUntil.delete(this.realtimeFailedUntil.keys().next().value!);
      this.realtimeFailedUntil.set(resource.id, this.now() + 10_000);
      throw error;
    }).finally(() => this.realtimeFilePending.delete(resource.id));
    this.realtimeFilePending.set(resource.id, work);
    return work;
  }

  private async downloadHostedArchive(initial: string): Promise<Uint8Array> {
    let current = safeMobilityDatasetUrl(initial);
    for (let redirects = 0; redirects <= 3; redirects++) {
      const response = await this.request(current.href, { redirect: "manual" }, 15_000);
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (!location || redirects === 3) throw new Error("Mobility Database dataset redirect is invalid");
        try { current = safeMobilityDatasetUrl(new URL(location, current).href); }
        catch { throw new Error("Mobility Database dataset redirect is not an approved hosted URL"); }
        continue;
      }
      if (!response.ok) throw new Error(`Mobility Database dataset returned HTTP ${response.status}`);
      const size = Number(response.headers.get("content-length"));
      if (Number.isFinite(size) && size > MAX_FEED_BYTES) throw new Error("Mobility Database GTFS archive exceeds its size limit");
      if (!response.body) throw new Error("Mobility Database dataset response is empty");
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.length;
          if (total > MAX_FEED_BYTES) {
            await reader.cancel().catch(() => undefined);
            throw new Error("Mobility Database GTFS archive exceeds its size limit");
          }
          chunks.push(value);
        }
      } finally { reader.releaseLock(); }
      const bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
      if (!bytes.length) throw new Error("Mobility Database dataset response is empty");
      return bytes;
    }
    throw new Error("Mobility Database dataset redirect limit exceeded");
  }
}
