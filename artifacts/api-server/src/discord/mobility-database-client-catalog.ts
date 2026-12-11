import type { CatalogDataset, CatalogResource, TransportLocation } from "./public-transport.js";
import { mobilityCountryCodeForTerritory, type TransportTerritory } from "./transport-provider.js";
import { logger } from "../lib/logger.js";
import { API, CACHE_FRESH_MS, CACHE_RETAIN_MS, COUNTRY_CODES, MAX_CATALOG_FEEDS, MAX_VISIBLE_FEEDS, PAGE_SIZE, RESOURCE_PROVIDER, SAFE_FEED_ID, type MobilityFeed } from "./mobility-database-config.js";
import { boxIntersects, licenseId, numericBounds, resourceId, safeMobilityDatasetUrl } from "./mobility-database-safety.js";
import { MobilityDatabaseTransportClientFeeds } from "./mobility-database-client-feeds.js";

export class MobilityDatabaseTransportClientCatalog extends MobilityDatabaseTransportClientFeeds {
  /** Return usable, licensed feeds whose published geographic bounds overlap the chosen town. */
  async catalogForLocation(city: TransportLocation, budgetMs = 350): Promise<CatalogDataset[]> {
    const countryCode = city.mobilityCountryCode?.toUpperCase() ??
      mobilityCountryCodeForTerritory(city.territory) ?? COUNTRY_CODES[city.territory ?? "fr"];
    if (!countryCode || !this.refreshToken()?.trim() ||
      !Number.isFinite(city.latitude) || !Number.isFinite(city.longitude)) return [];
    const latCell = Math.floor(city.latitude * 10) / 10;
    const lonCell = Math.floor(city.longitude * 10) / 10;
    const source = `active:${countryCode}:${latCell.toFixed(1)}:${lonCell.toFixed(1)}`;
    const work = this.metadata.staleWhileRevalidate<CatalogDataset[]>({
      territory: city.territory ?? "fr", provider: RESOURCE_PROVIDER, kind: "catalog",
      source, version: "mobility-gtfs-catalog-v2",
    }, CACHE_FRESH_MS, CACHE_RETAIN_MS, () => this.fetchCatalog(countryCode, city.territory ?? "fr", latCell, lonCell))
      .then(result => result.value)
      .catch(error => {
        // Do not log request URLs or response bodies. The OAuth value is never part of this context.
        logger.debug({ territory: city.territory ?? "fr" }, "Mobility Database catalog unavailable; existing transport sources remain active");
        return [] as CatalogDataset[];
      });
    if (budgetMs <= 0) return [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>(resolve => {
      timer = setTimeout(() => resolve(null), budgetMs);
      timer.unref?.();
    });
    const result = await Promise.race([work, timeout]);
    if (timer) clearTimeout(timer);
    if (!result) return [];
    const reach = 0.06;
    const lonReach = Math.min(0.6, reach / Math.max(0.2, Math.cos(city.latitude * Math.PI / 180)));
    const local: NonNullable<CatalogDataset["bounds"]> = [
      city.longitude - lonReach, city.latitude - reach, city.longitude + lonReach, city.latitude + reach,
    ];
    return result.filter(dataset => dataset.bounds && boxIntersects(dataset.bounds, local))
      .sort((a, b) => Number(!/source officielle/i.test(a.title)) - Number(!/source officielle/i.test(b.title)) ||
        a.title.localeCompare(b.title, "fr", { numeric: true }))
      .slice(0, MAX_VISIBLE_FEEDS);
  }

  /** Country-wide candidate feeds are public metadata; schedules remain in the source archive. */
  async catalogForCountry(countryCode: string, territory: TransportTerritory = `mobility:${countryCode.toUpperCase()}`): Promise<CatalogDataset[]> {
    const code = countryCode.trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(code)) return [];
    const cached = await this.metadata.staleWhileRevalidate<CatalogDataset[]>({
      territory, provider: RESOURCE_PROVIDER, kind: "catalog",
      source: `country-feeds:${code}`, version: "mobility-country-open-gtfs-v2",
    }, CACHE_FRESH_MS, CACHE_RETAIN_MS, () => this.fetchCountryCatalog(code, territory));
    return cached.value;
  }

  private async fetchCountryCatalog(countryCode: string, territory: TransportTerritory): Promise<CatalogDataset[]> {
    const output: CatalogDataset[] = [];
    for (let offset = 0; offset < MAX_CATALOG_FEEDS; offset += PAGE_SIZE) {
      const url = new URL(`${API}/v1/gtfs_feeds`);
      url.searchParams.set("country_code", countryCode);
      url.searchParams.set("limit", String(PAGE_SIZE));
      url.searchParams.set("offset", String(offset));
      const page = await this.apiJson<unknown>(url.href);
      if (!Array.isArray(page)) throw new Error("Mobility Database feed list has an unexpected format");
      for (const item of page) {
        const dataset = this.toCatalogDataset(item as MobilityFeed, countryCode, territory);
        if (dataset) output.push(dataset);
      }
      if (page.length < PAGE_SIZE) break;
    }
    const seen = new Set<string>();
    return output.filter(dataset => {
      if (seen.has(dataset.id)) return false;
      seen.add(dataset.id); return true;
    });
  }

  private async fetchCatalog(countryCode: string, territory: TransportTerritory,
    latCell: number, lonCell: number): Promise<CatalogDataset[]> {
    const south = latCell - 0.06, north = latCell + 0.16;
    const west = lonCell - 0.06, east = lonCell + 0.16;
    const output: CatalogDataset[] = [];
    for (let offset = 0; offset < MAX_CATALOG_FEEDS; offset += PAGE_SIZE) {
      const url = new URL(`${API}/v1/gtfs_feeds`);
      url.searchParams.set("country_code", countryCode);
      url.searchParams.set("dataset_latitudes", `${south.toFixed(4)},${north.toFixed(4)}`);
      url.searchParams.set("dataset_longitudes", `${west.toFixed(4)},${east.toFixed(4)}`);
      url.searchParams.set("bounding_filter_method", "partially_enclosed");
      url.searchParams.set("limit", String(PAGE_SIZE));
      url.searchParams.set("offset", String(offset));
      const page = await this.apiJson<unknown>(url.href);
      if (!Array.isArray(page)) throw new Error("Mobility Database feed list has an unexpected format");
      for (const item of page) {
        const dataset = this.toCatalogDataset(item as MobilityFeed, countryCode, territory);
        if (dataset) output.push(dataset);
      }
      if (page.length < PAGE_SIZE || output.length >= MAX_CATALOG_FEEDS) break;
    }
    return [...new Map(output.map(dataset => [dataset.id, dataset])).values()];
  }

  private toCatalogDataset(feed: MobilityFeed, countryCode: string, territory: TransportTerritory): CatalogDataset | null {
    const id = typeof feed.id === "string" ? feed.id : "";
    const latest = feed.latest_dataset;
    const bounds = numericBounds(latest?.bounding_box ?? feed.bounding_box);
    const license = licenseId(feed);
    const locations = Array.isArray(feed.locations) ? feed.locations : [];
    const size = latest?.zipped_folder_size_mb;
    if (!SAFE_FEED_ID.test(id) || String(feed.status).toLowerCase() !== "active" ||
      feed.data_type !== undefined && feed.data_type !== "gtfs" ||
      !latest || typeof latest.hosted_url !== "string" || !bounds || !license ||
      size !== undefined && (typeof size !== "number" || !Number.isFinite(size) || size <= 0 || size > 80) ||
      locations.length && !locations.some(location => location.country_code === countryCode)) return null;
    let hostedUrl: URL;
    try { hostedUrl = safeMobilityDatasetUrl(latest.hosted_url); } catch { return null; }
    const title = typeof feed.provider === "string" && feed.provider.trim()
      ? feed.provider.trim().slice(0, 120)
      : typeof feed.feed_name === "string" && feed.feed_name.trim() ? feed.feed_name.trim().slice(0, 120) : id;
    const official = feed.official === true;
    const resource: CatalogResource = {
      id: resourceId(id), provider: RESOURCE_PROVIDER, title: "GTFS · Mobility Database",
      format: "GTFS", type: "static_schedule", url: hostedUrl.href, original_url: hostedUrl.href,
      is_available: true, metadata: {
        mobilityFeedId: id, mobilityCountryCode: countryCode,
        ...(typeof size === "number" ? { zippedFolderSizeMb: size } : {}),
      },
      ...(typeof latest.downloaded_at === "string" ? { updated: latest.downloaded_at } : {}),
    };
    return {
      id: `${RESOURCE_PROVIDER}:${id}`,
      title: `${title} · ${official ? "source officielle" : "Mobility Database"}`,
      slug: id, page_url: "https://mobilitydatabase.org/", type: "public-transit",
      licence: license, resources: [resource], territory, bounds,
      limitations: [
        `Catalogue Mobility Database · licence ${license}.`,
        "GTFS statique; mode et desserte à confirmer dans le flux sélectionné.",
        "Le temps réel n’est utilisé que si Mobility Database le relie explicitement au GTFS sélectionné.",
      ],
    };
  }
}
