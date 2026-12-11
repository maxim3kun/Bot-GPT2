import { isStaticScheduleResource } from "./public-transport.js";
import type { TransitMode } from "./transport-query.js";
import { logger } from "../lib/logger.js";
import { API, COUNTRY_COVERAGE_CACHE_KEY, COUNTRY_LIST_CACHE_KEY, type MobilityCountry, type MobilityCountryCoverage, type MobilityLocation, type MobilityLocationPage } from "./mobility-database-config.js";
import { MobilityDatabaseTransportClientTables } from "./mobility-database-client-tables.js";

export class MobilityDatabaseTransportClient extends MobilityDatabaseTransportClientTables {
  async countries(): Promise<MobilityCountry[]> {
    return (await this.countryDirectory()).countries;
  }

  private async countryDirectory(): Promise<{ countries: MobilityCountry[]; complete: boolean }> {
    const cached = await this.metadata.staleWhileRevalidate<{ countries: MobilityCountry[]; complete: boolean }>(
      COUNTRY_LIST_CACHE_KEY, 24 * 60 * 60_000, 7 * 24 * 60 * 60_000,
      async () => {
        const token = await this.token();
        const unique = new Map<string, MobilityCountry>();
        let total = 0, complete = true, received = 0;
        for (let offset = 0; offset < 1_000 && offset < Math.max(total, 100); offset += 100) {
          const url = new URL("/v1/locations", API);
          url.searchParams.set("location_type", "country");
          url.searchParams.set("limit", "100");
          url.searchParams.set("offset", String(offset));
          const response = await this.request(url.href, { headers: { authorization: `Bearer ${token}` } });
          const page = await this.json<MobilityLocationPage>(response);
          if (!Array.isArray(page.results) || typeof page.total !== "number" ||
            !Number.isSafeInteger(page.total) || page.total < 0) {
            throw new Error("Mobility Database returned an invalid country list");
          }
          if (offset === 0) total = page.total;
          else if (page.total !== total) complete = false;
          if (total > 1_000) complete = false;
          received += page.results.length;
          for (const item of page.results as MobilityLocation[]) {
            const code = typeof item.country_code === "string" ? item.country_code.trim().toUpperCase() : "";
            const name = typeof item.country_name === "string" ? item.country_name.trim()
              : typeof item.name === "string" ? item.name.trim() : "";
            if (item.location_type === "country" && /^[A-Z]{2}$/.test(code) && name && !unique.has(code)) {
              unique.set(code, { code, name });
            }
          }
          if (offset + page.results.length >= total) break;
          if (page.results.length < 100) { complete = false; break; }
        }
        if (received < total) complete = false;
        return {
          countries: [...unique.values()].sort((a, b) => a.name.localeCompare(b.name, "en")),
          complete,
        };
      });
    return cached.value;
  }

  /**
   * Public, shared coverage metadata. A cold cache starts the catalogue scan
   * in the background and returns no unverified countries to the menu.
   */
  async countryCoverage(): Promise<MobilityCountryCoverage> {
    const cached = await this.metadata.staleWhileRevalidate<MobilityCountryCoverage>(
      COUNTRY_COVERAGE_CACHE_KEY, 24 * 60 * 60_000, 7 * 24 * 60 * 60_000,
      async () => {
        const directory = await this.countryDirectory();
        const countries = directory.countries;
        let next = 0;
        const coverage = new Array<MobilityCountryCoverage["countries"][number]>(countries.length);
        // A route check downloads a real GTFS archive. Keep parallel downloads low
        // so a country-wide refresh cannot compete with interactive searches.
        const workers = Array.from({ length: Math.min(2, countries.length) }, async () => {
          while (true) {
            const index = next++;
            const country = countries[index];
            if (!country) return;
            try {
              const result = await this.countryRouteCoverage(country.code);
              coverage[index] = { code: country.code, name: country.name, covered: result.covered,
                modes: result.modes, routeCount: result.routeCount };
            } catch (error) {
              coverage[index] = { ...country, covered: false, modes: [], routeCount: 0 };
              logger.debug({ country: country.code, err: error }, "Mobility country route coverage unavailable");
            }
          }
        });
        await Promise.all(workers);
        return { countries: coverage, complete: directory.complete };
      }, undefined, { countries: [], complete: false });
    return cached.value;
  }

  private async countryRouteCoverage(countryCode: string): Promise<{
    covered: boolean; modes: TransitMode[]; routeCount: number;
  }> {
    const catalog = await this.catalogForCountry(countryCode);
    const candidates = catalog.flatMap(dataset => dataset.resources
      .filter(isStaticScheduleResource)
      .map(resource => ({ resource, official: /source officielle/i.test(dataset.title),
        size: Number(resource.metadata?.zippedFolderSizeMb) }))
    ).sort((a, b) => Number(b.official) - Number(a.official) ||
      (Number.isFinite(a.size) ? a.size : Number.MAX_SAFE_INTEGER) -
      (Number.isFinite(b.size) ? b.size : Number.MAX_SAFE_INTEGER))
      .slice(0, 2);

    const modes = new Set<TransitMode>();
    let routeCount = 0;
    for (const { resource } of candidates) {
      try {
        const routes = await this.referenceRoutes(resource);
        const usable = routes.filter(route => route.mode !== null);
        if (!usable.length) continue;
        routeCount += usable.length;
        for (const route of usable) modes.add(route.mode!);
      } catch {
        // A bad feed must not keep this country's other routes or countries
        // from being verified.
      }
    }
    return {
      covered: routeCount > 0 && modes.size > 0,
      modes: [...modes].sort(),
      routeCount,
    };
  }
}
