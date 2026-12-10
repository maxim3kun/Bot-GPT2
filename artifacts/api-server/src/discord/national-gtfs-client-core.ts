import type { CatalogResource } from "./public-transport.js";
import { TransportMetadataCache, resourceVersion } from "./transport-metadata-cache.js";
import { TransportDataError } from "./transport-data-error.js";
import { CONFIG, type NationalConfig, type NationalTerritory } from "./national-gtfs-config.js";
import { scheduleMetadataRefresh } from "./national-gtfs-cache.js";

/** National static GTFS sources only. ZIP entries are read with bounded HTTP ranges;
 * no national archive, trip, calendar or stop-time data is written to MongoDB. */
export class NationalGtfsTransportClientCore {
  readonly metadata: TransportMetadataCache;
  protected readonly config: NationalConfig;
  private rangeQueue: Promise<void> = Promise.resolve();

  constructor(readonly territory: NationalTerritory, protected readonly fetcher: typeof fetch = fetch,
    protected readonly now: () => number = Date.now, metadata?: TransportMetadataCache) {
    this.config = CONFIG[territory];
    this.metadata = metadata ?? new TransportMetadataCache(undefined, now);
  }

  protected async json<T>(url: string, maximum = 2 * 1024 * 1024): Promise<T> {
    const response = await this.fetcher(url, {
      headers: { accept: "application/json", "user-agent": "MaximeGPT public transport/1.0" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new TransportDataError(`Le catalogue ${this.config.title} est indisponible (HTTP ${response.status}).`);
    const length = Number(response.headers.get("content-length"));
    if (Number.isFinite(length) && length > maximum) {
      await response.body?.cancel();
      throw new TransportDataError("Le catalogue national dépasse sa limite de taille.");
    }
    const body = await response.text();
    if (Buffer.byteLength(body) > maximum) throw new TransportDataError("Le catalogue national dépasse sa limite de taille.");
    try { return JSON.parse(body) as T; }
    catch { throw new TransportDataError("Le catalogue national est illisible."); }
  }

  protected async html(url: string, maximum = 2 * 1024 * 1024): Promise<string> {
    const response = await this.fetcher(url, {
      headers: { accept: "text/html", "user-agent": "MaximeGPT public transport/1.0" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new TransportDataError(`Le catalogue ${this.config.title} est indisponible (HTTP ${response.status}).`);
    const length = Number(response.headers.get("content-length"));
    if (Number.isFinite(length) && length > maximum) {
      await response.body?.cancel();
      throw new TransportDataError("Le catalogue national dépasse sa limite de taille.");
    }
    const body = await response.text();
    if (Buffer.byteLength(body) > maximum) throw new TransportDataError("Le catalogue national dépasse sa limite de taille.");
    return body;
  }

  protected safeFeedUrl(value: string): URL {
    let url: URL;
    try { url = new URL(value); } catch { throw new TransportDataError("L’adresse du flux GTFS national est invalide."); }
    const configuredAllowlist = this.config.feedAllowlist;
    const allowedByConfig = configuredAllowlist?.some(item =>
      url.hostname === item.host && url.pathname.startsWith(item.pathPrefix));
    if (url.protocol !== "https:" || url.username || url.password ||
      url.port || !(configuredAllowlist ? allowedByConfig : this.territory === "ie" || this.territory === "is"
        ? url.hostname === this.config.feedHost && url.pathname === this.config.feedPathPrefix
        : this.territory === "ch"
          ? url.hostname === this.config.feedHost && url.pathname.startsWith(this.config.feedPathPrefix) &&
            /\/download\/gtfs_fp2026_[\d-]+\.zip$/i.test(url.pathname)
          : url.hostname === this.config.feedHost && url.pathname.startsWith(this.config.feedPathPrefix))) {
      throw new TransportDataError("Le catalogue national a publié une adresse de flux non autorisée.");
    }
    return url;
  }

  private async rangeFetch(url: string, init: RequestInit): Promise<Response> {
    if (this.territory !== "pt") return this.fetcher(url, init);
    const previous = this.rangeQueue;
    let release!: () => void;
    this.rangeQueue = new Promise<void>(resolve => { release = resolve; });
    await previous;
    try {
      const response = await this.fetcher(url, init);
      const length = Number(response.headers.get("content-length"));
      if (Number.isFinite(length) && length > 16 * 1024 * 1024) {
        await response.body?.cancel();
        throw new TransportDataError("Une plage du flux du métro de Lisbonne dépasse la limite de lecture.");
      }
      const body = await response.arrayBuffer();
      if (body.byteLength > 16 * 1024 * 1024) {
        throw new TransportDataError("Une plage du flux du métro de Lisbonne dépasse la limite de lecture.");
      }
      return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
    }
    finally { release(); }
  }

  protected async rangeResponse(resource: CatalogResource, range: string, validator?: Record<string, string>) {
    const url = this.safeFeedUrl(resource.url);
    // Several official GTFS hosts reject a narrow ZIP Accept value with HTTP 406.
    const headers = { accept: "*/*", "user-agent": "MaximeGPT public transport/1.0",
      range, ...validator };
    let response: Response | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        response = await this.rangeFetch(url.href, {
          headers,
          signal: AbortSignal.timeout(90_000), redirect: "manual",
        });
      } catch (error) {
        if (attempt === 2) throw error;
        await new Promise(resolve => setTimeout(resolve, 150 * (attempt + 1)));
        continue;
      }
      if (![429, 500, 502, 503, 504].includes(response.status) || attempt === 2) break;
      await response.body?.cancel();
      await new Promise(resolve => setTimeout(resolve, 150 * (attempt + 1)));
    }
    if (!response) throw new TransportDataError("Le flux GTFS national est temporairement injoignable.");
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      let target: URL | undefined;
      try { if (location) target = new URL(location, url); } catch { /* Reject malformed redirects below. */ }
      const resourceId = url.pathname.match(/\/resource\/([a-f\d-]{36})\/download\//i)?.[1]?.toLowerCase();
      const signedSwissDownload = this.territory === "ch" && target?.protocol === "https:" &&
        /^[a-z\d-]+\.eu\.r2\.cloudflarestorage\.com$/i.test(target.hostname) &&
        !target.username && !target.password && !target.port && !!resourceId &&
        target.pathname.includes(`/resources/${resourceId}/`);
      if (signedSwissDownload) {
        response = await this.rangeFetch(target!.href, {
          headers, signal: AbortSignal.timeout(90_000), redirect: "manual",
        });
        if ([301, 302, 303, 307, 308].includes(response.status)) {
          await response.body?.cancel();
          throw new TransportDataError("Le stockage du flux GTFS suisse a redirigé vers une adresse non autorisée.");
        }
      } else if (!target || this.safeFeedUrl(target.href).href !== url.href) {
        throw new TransportDataError("Le flux GTFS national a redirigé vers une adresse non autorisée.");
      } else {
        throw new TransportDataError("Le flux GTFS national redirige au lieu de répondre aux requêtes par plages.");
      }
    }
    const modified = response.headers.get("last-modified");
    if (modified && Number.isFinite(Date.parse(modified))) resource.updated = modified;
    return response;
  }

  private async downloadSmallLisbonFeed(resource: CatalogResource): Promise<Uint8Array> {
    const limit = 4 * 1024 * 1024;
    const url = this.safeFeedUrl(resource.url);
    const response = await this.fetcher(url.href, {
      headers: { accept: "*/*", "user-agent": "MaximeGPT public transport/1.0" },
      signal: AbortSignal.timeout(30_000), redirect: "manual",
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new TransportDataError(`Le flux du métro de Lisbonne est indisponible (HTTP ${response.status}).`);
    }
    const length = Number(response.headers.get("content-length"));
    if (Number.isFinite(length) && length > limit) {
      await response.body?.cancel();
      throw new TransportDataError("Le flux du métro de Lisbonne dépasse la limite de téléchargement sécurisé.");
    }
    const reader = response.body?.getReader();
    if (!reader) throw new TransportDataError("Le flux du métro de Lisbonne est vide.");
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > limit) {
          await reader.cancel();
          throw new TransportDataError("Le flux du métro de Lisbonne dépasse la limite de téléchargement sécurisé.");
        }
        chunks.push(Buffer.from(value));
      }
    } finally { reader.releaseLock(); }
    if (!total) throw new TransportDataError("Le flux du métro de Lisbonne est vide.");
    return Buffer.concat(chunks, total);
  }

  protected async smallLisbonFeed(resource: CatalogResource): Promise<Uint8Array> {
    const result = await this.metadata.staleWhileRevalidateMemory<{ payload: string }>({
      territory: "pt", provider: this.config.provider, kind: "small-static-feed",
      source: `lisbon-static-feed:${resource.id}`, version: resourceVersion(resource),
    }, 15 * 60_000, 6 * 60 * 60_000, async () => ({
      payload: Buffer.from(await this.downloadSmallLisbonFeed(resource)).toString("base64"),
    }), scheduleMetadataRefresh);
    return Buffer.from(result.value.payload, "base64");
  }

  protected async probe(resource: CatalogResource): Promise<void> {
    const response = await this.rangeResponse(resource, "bytes=-1");
    if (response.status !== 206 || !/^bytes \d+-\d+\/\d+$/.test(response.headers.get("content-range") ?? "")) {
      await response.body?.cancel();
      throw new TransportDataError("Le flux GTFS national ne prend pas en charge la lecture bornée par plages.");
    }
    const reader = response.body?.getReader();
    if (!reader) throw new TransportDataError("Le flux GTFS national est vide.");
    try {
      const { done, value } = await reader.read();
      if (done || !value?.length || value.length > 1) throw new TransportDataError("La validation du flux GTFS national a échoué.");
    } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  }
}
