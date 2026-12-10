import type { CatalogDataset, CatalogResource } from "./public-transport.js";
import { TransportDataError } from "./transport-data-error.js";
import type { Bounds } from "./quebec-sources.js";
import type { TransitMode } from "./transport-query.js";
import { idFor, type IrelandPackage, type LuxembourgDataset } from "./national-gtfs-config.js";
import { NationalGtfsTransportClientCore } from "./national-gtfs-client-core.js";

export class NationalGtfsTransportClientCatalog extends NationalGtfsTransportClientCore {
  private async loadCatalog(): Promise<CatalogDataset[]> {
    if (["lv", "cz", "pt", "au", "ua"].includes(this.territory)) return this.loadAddedCatalog();
    let resource: CatalogResource;
    let title = this.config.title;
    let licence = this.config.licence;
    let updated: string | undefined;
    if (this.territory === "ie") {
      const data = await this.json<IrelandPackage>("https://data.gov.ie/api/3/action/package_show?id=nta-gtfs");
      const entry = data.success && data.result;
      if (!entry || !Array.isArray(entry.resources) ||
        !/CC-BY-4\.0/i.test(`${entry.license_id ?? ""} ${entry.license_title ?? ""}`)) {
        throw new TransportDataError("La source NTA ne confirme pas actuellement la licence CC BY 4.0.");
      }
      const feed = entry.resources.find(item => item.name?.trim().toLowerCase() === this.config.resourceName.toLowerCase() &&
        /^(?:csv\.zip|zip)$/i.test(item.format ?? ""));
      if (!feed?.url) throw new TransportDataError("Le flux GTFS statique NTA n’est pas publié dans le catalogue.");
      const url = this.safeFeedUrl(feed.url).href;
      updated = feed.last_modified || entry.metadata_modified;
      resource = { id: idFor(this.territory, url), title: "GTFS national NTA", format: "GTFS", url,
        original_url: url, is_available: true, ...(updated ? { updated } : {}) };
      title = entry.title || title;
      licence = "CC BY 4.0";
    } else if (this.territory === "lu") {
      const data = await this.json<LuxembourgDataset>(
        "https://data.public.lu/api/1/datasets/horaires-et-arrets-des-transport-publics-gtfs/");
      if (!Array.isArray(data.resources) || !/^cc-by$/i.test(data.license ?? "")) {
        throw new TransportDataError("La source luxembourgeoise ne confirme pas actuellement sa licence CC BY.");
      }
      const feed = data.resources.find(item => item.url && /\.zip(?:\?|$)/i.test(item.url) &&
        /^gtfs-/i.test(item.title ?? ""));
      if (!feed?.url) throw new TransportDataError("Le flux GTFS hebdomadaire luxembourgeois est indisponible.");
      const url = this.safeFeedUrl(feed.url).href;
      resource = { id: idFor(this.territory, url), title: feed.title || this.config.resourceName, format: "GTFS",
        url, original_url: url, is_available: true };
      title = data.title || title;
      licence = "CC BY";
    } else if (this.territory === "ch") {
      const html = await this.html(this.config.page);
      const candidates = [...html.matchAll(/href=["'](https:\/\/data\.opentransportdata\.swiss\/dataset\/3d2c18f9-9ef1-463f-a249-5c67604efd74\/resource\/[a-f\d-]{36}\/download\/gtfs_fp2026_([\d-]+)\.zip)["']/gi)]
        .map(match => ({ url: match[1]!, version: match[2]!.replaceAll("-", "") }))
        .sort((a, b) => b.version.localeCompare(a.version));
      const feed = candidates[0];
      if (!feed) throw new TransportDataError("Le flux GTFS national suisse n’est pas publié dans le catalogue.");
      const url = this.safeFeedUrl(feed.url).href;
      updated = feed.version;
      resource = { id: idFor(this.territory, url), title: `GTFS national 2026 · ${feed.version}`,
        format: "GTFS", url, original_url: url, is_available: true, updated };
    } else {
      const url = this.safeFeedUrl(`https://${this.config.feedHost}${this.config.feedPathPrefix}`).href;
      resource = { id: idFor(this.territory, url), title: this.config.resourceName, format: "GTFS",
        url, original_url: url, is_available: true };
    }
    await this.probe(resource);
    return [{
      id: `${this.territory}:national-gtfs`, title, slug: `${this.territory}-national-gtfs`,
      page_url: this.config.page, type: "public-transit", licence, resources: [resource],
      territory: this.territory, bounds: this.config.bounds, limitations: this.config.limitations,
      publisher: this.config.provider === "nta" ? "National Transport Authority" :
        this.config.provider === "atp" ? "Administration des transports publics" :
          this.config.provider === "odmch" ? "Open Data Mobilité Suisse" : "Strætó",
    }];
  }

  private async loadAddedCatalog(): Promise<CatalogDataset[]> {
    const makeResource = (title: string, rawUrl: string, modes: TransitMode[], updated?: string) => {
      const url = this.safeFeedUrl(rawUrl).href;
      return { id: idFor(this.territory, url), title, format: "GTFS", url, original_url: url,
        is_available: true, modes, ...(updated ? { updated } : {}) } satisfies CatalogResource;
    };
    const makeDataset = (slug: string, title: string, page: string, licence: string,
      bounds: Bounds, resource: CatalogResource, limitations = this.config.limitations): CatalogDataset => ({
      id: `${this.territory}:${slug}`, slug, title, page_url: page, type: "public-transit", licence,
      resources: [resource], territory: this.territory, bounds, modes: resource.modes, limitations,
      publisher: this.config.provider,
    });
    if (this.territory === "lv") {
      const [bus, rail] = await Promise.all([
        this.json<IrelandPackage>("https://data.gov.lv/dati/api/3/action/package_show?id=atd-gtfs"),
        this.json<IrelandPackage>("https://data.gov.lv/dati/api/3/action/package_show?id=iekszemes-dzelzcela-vilcienu-kustibas-saraksts-gtfs-formata"),
      ]);
      const busEntry = bus.success && bus.result, railEntry = rail.success && rail.result;
      if (!busEntry || !railEntry || !/CC0\s*1\.0/i.test(busEntry.license_title ?? "") ||
        !/CC0\s*1\.0/i.test(railEntry.license_title ?? "")) {
        throw new TransportDataError("Le catalogue letton ne confirme pas la licence CC0 des horaires.");
      }
      const busUrl = busEntry.resources?.find(item => /gtfs-latvia-lv\.zip$/i.test(item.url ?? ""))?.url;
      const railUrl = railEntry.resources?.find(item => /\/uploads\/GTFS\.zip$/i.test(item.url ?? ""))?.url;
      if (!busUrl || !railUrl) throw new TransportDataError("Les flux GTFS lettons ne sont pas publiés.");
      return [
        makeDataset("atd-bus", "Autobus lettons · ATD", this.config.page, "CC0 1.0", this.config.bounds,
          makeResource("GTFS national · bus", busUrl, ["bus"], busEntry.metadata_modified)),
        makeDataset("vivi-rail", "Trains lettons · Vivi", "https://data.gov.lv/dati/en/dataset/iekszemes-dzelzcela-vilcienu-kustibas-saraksts-gtfs-formata",
          "CC0 1.0", this.config.bounds, makeResource("GTFS national · trains", railUrl, ["rail"], railEntry.metadata_modified)),
      ];
    }
    if (this.territory === "cz") {
      const url = this.safeFeedUrl("https://data.pid.cz/PID_GTFS.zip").href;
      return [makeDataset("pid", this.config.title, this.config.page, this.config.licence, this.config.bounds,
        makeResource(this.config.resourceName, url, this.config.modes ?? []),
        ["PID couvre Prague et sa région, pas tous les opérateurs tchèques.",
          "Horaires théoriques GTFS; aucun flux temps réel n’est intégré."])];
    }
    if (this.territory === "pt") {
      const data = await this.json<{ title?: string; license?: string; resources?: Array<{ title?: string; url?: string }> }>(
        "https://dados.gov.pt/api/1/datasets/gtfs-do-metropolitano-de-lisboa/");
      if (!/^cc-by$/i.test(data.license ?? "")) {
        throw new TransportDataError("Le catalogue portugais ne confirme pas actuellement la licence CC BY.");
      }
      const feeds = (data.resources ?? []).flatMap(item => item.url && /\.zip(?:\?|$)/i.test(item.url) &&
        item.url.includes("/s/resources/gtfs-do-metropolitano-de-lisboa/")
        ? [{ url: item.url, version: item.url.match(/\/(\d{8})[-/]/)?.[1] ?? "" }] : [])
        .sort((a, b) => b.version.localeCompare(a.version));
      const feed = feeds[0];
      if (!feed) throw new TransportDataError("Le flux GTFS du métro de Lisbonne n’est pas publié.");
      return [makeDataset("lisbon-metro", data.title || this.config.title, this.config.page, "CC BY 4.0",
        this.config.bounds, makeResource(this.config.resourceName, feed.url, ["metro"], feed.version))];
    }
    if (this.territory === "au") {
      const data = await this.json<IrelandPackage>(
        "https://www.data.qld.gov.au/api/3/action/package_show?id=general-transit-feed-specification-gtfs-translink");
      const entry = data.success && data.result;
      if (!entry || !/Creative Commons Attribution 4\.0/i.test(entry.license_title ?? "")) {
        throw new TransportDataError("Le catalogue Translink ne confirme pas actuellement la licence CC BY 4.0.");
      }
      const regions: Array<{ code: string; matches: RegExp; title: string; bounds: Bounds; modes: TransitMode[] }> = [
        { code: "SEQ", matches: /South East Queensland/i, title: "South East Queensland",
          bounds: [151.0, -28.5, 153.7, -25.1], modes: ["bus", "rail", "tram"] },
        { code: "BOW", matches: /^Bowen/i, title: "Bowen", bounds: [147.4, -20.4, 148.0, -19.8], modes: ["bus"] },
        { code: "BUN", matches: /^Bundaberg/i, title: "Bundaberg", bounds: [151.7, -25.4, 152.8, -24.5], modes: ["bus"] },
        { code: "CNS", matches: /^Cairns/i, title: "Cairns", bounds: [144.6, -17.3, 146.0, -16.3], modes: ["bus"] },
      ];
      const available = entry.resources ?? [];
      return regions.flatMap(region => {
        const feed = available.find(item => region.matches.test(item.name ?? "") &&
          new URL(item.url ?? "https://invalid.example").pathname === `/GTFS/${region.code}_GTFS.zip`);
        if (!feed?.url) return [];
        const page = "https://www.data.qld.gov.au/dataset/general-transit-feed-specification-gtfs-translink";
        return [makeDataset(`translink-${region.code.toLowerCase()}`, `Translink · ${region.title}`, page,
          "CC BY 4.0", region.bounds, makeResource(`GTFS · ${region.title}`, feed.url, region.modes, entry.metadata_modified))];
      });
    }
    if (this.territory === "ua") {
      const data = await this.json<IrelandPackage>(
        "https://data.gov.ua/api/3/action/package_show?id=7748f981-dd93-41f0-80e0-243c66790077");
      const entry = data.success && data.result;
      if (!entry || !/Creative Commons Attribution/i.test(entry.license_title ?? "")) {
        throw new TransportDataError("Le catalogue de Lviv ne confirme pas actuellement sa licence CC BY.");
      }
      const rawUrl = entry.resources?.find(item => /static\.zip$/i.test(item.url ?? ""))?.url;
      if (!rawUrl) throw new TransportDataError("Le flux GTFS statique de Lviv n’est pas publié.");
      const url = new URL(rawUrl);
      if (url.hostname === "track.ua-gis.com" && url.protocol === "http:") url.protocol = "https:";
      return [makeDataset("lviv", this.config.title, this.config.page, this.config.licence, this.config.bounds,
        makeResource(this.config.resourceName, url.href, this.config.modes ?? [], entry.metadata_modified))];
    }
    return [];
  }

  async getCatalog(): Promise<CatalogDataset[]> {
    const result = await this.metadata.staleWhileRevalidate<CatalogDataset[]>({
      territory: this.territory, provider: this.config.provider, kind: "catalog",
      source: `${this.config.provider}:national-static-gtfs`, version: "catalog-v1",
    }, 60 * 60_000, 7 * 24 * 60 * 60_000, () => this.loadCatalog());
    return result.value;
  }
}
