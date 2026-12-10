import { FranceTransportClient, type TransportLocation } from "./public-transport.js";
import { normalizeTransitText, type TransitMode } from "./transport-query.js";
import type { JourneyIndex } from "./gtfs-journey.js";
import { isIdfmGtfs } from "./gtfs-selective.js";
import { IdfmLiveClient, idfmLineCode, ruleActive, stopClosed, type IdfmTraffic } from "./idfm-live.js";
import { isMobilityTerritory, mobilityCountryCodeForTerritory, type TransportProvider,
  type TransportTerritory } from "./transport-provider.js";
import { QuebecTransportClient } from "./quebec-transport.js";
import { parseGtfsAlerts } from "./gtfs-alerts.js";
import { TransportDataError } from "./transport-data-error.js";
import { EnglandTransportClient } from "./england-transport.js";
import { IrelandTransportClient, LuxembourgTransportClient, NationalGtfsTransportClient,
  SwitzerlandTransportClient } from "./national-gtfs-transport.js";
import { NorwayNetexTransportClient } from "./norway-netex-transport.js";
import { IcelandGtfsTransportClient } from "./iceland-gtfs-transport.js";
import { SingaporeDataMallTransportClient } from "./singapore-datamall-transport.js";
import { isMobilityDatabaseResource, MobilityDatabaseTransportClient,
  type MobilityCountryCoverage } from "./mobility-database-transport.js";
import { MODE_NAMES, type LineListing, type StopGroup, type TransportLine } from "./transport-browser-types.js";

export class TransportBrowserClientCore {

  protected readonly listings = new Map<string, { expires: number; value: LineListing }>();
  protected readonly indexes = new Map<string, { expires: number; value: JourneyIndex }>();
  protected readonly pending = new Map<string, Promise<unknown>>();
  protected readonly unavailableUntil = new Map<number, number>();
  protected scanTail: Promise<unknown> = Promise.resolve();
  private queuedScans = 0;
  private alertCache = new Map<string, { checked: number; good: number; traffic: IdfmTraffic }>();
  protected mobilityDatabase?: MobilityDatabaseTransportClient;

  readonly territories = ["fr", "qc", "en", "ie", "lu", "no", "is", "sg", "lv", "cz", "pt", "au", "ua"] as const;
  constructor(readonly provider: TransportProvider = new FranceTransportClient(), protected readonly now = Date.now,
    readonly idfm = new IdfmLiveClient(fetch, now), readonly quebec: TransportProvider = new QuebecTransportClient(fetch, now),
    readonly england = new EnglandTransportClient(), readonly ireland: TransportProvider = new IrelandTransportClient(fetch, now),
    readonly luxembourg: TransportProvider = new LuxembourgTransportClient(fetch, now),
    readonly switzerland: TransportProvider = new SwitzerlandTransportClient(fetch, now),
    readonly norway: NorwayNetexTransportClient = new NorwayNetexTransportClient(fetch, now),
     readonly iceland: IcelandGtfsTransportClient = new IcelandGtfsTransportClient(fetch, now),
     readonly singapore: SingaporeDataMallTransportClient = new SingaporeDataMallTransportClient(fetch, now),
     readonly latvia: NationalGtfsTransportClient = new NationalGtfsTransportClient("lv", fetch, now),
     readonly czechia: NationalGtfsTransportClient = new NationalGtfsTransportClient("cz", fetch, now),
     readonly portugal: NationalGtfsTransportClient = new NationalGtfsTransportClient("pt", fetch, now),
     readonly australia: NationalGtfsTransportClient = new NationalGtfsTransportClient("au", fetch, now),
      readonly ukraine: NationalGtfsTransportClient = new NationalGtfsTransportClient("ua", fetch, now),
      mobilityDatabase?: MobilityDatabaseTransportClient) {
    this.mobilityDatabase = mobilityDatabase;
  }

  enableMobilityDatabase(client = new MobilityDatabaseTransportClient(fetch, this.now)) {
    this.mobilityDatabase = client;
    return this;
  }

  async mobilityCountries(): Promise<MobilityCountryCoverage | undefined> {
    return this.mobilityDatabase?.countryCoverage();
  }

  protected requiredMobilityDatabase() {
    if (!this.mobilityDatabase) throw new TransportDataError("Mobility Database is not enabled for this transport client.");
    return this.mobilityDatabase;
  }

  currentTimeSeconds() { return Math.floor(this.now() / 1000); }

  protected providerFor(territory?: TransportTerritory): TransportProvider {
    return territory === "qc" ? this.quebec : territory === "ie" ? this.ireland :
      territory === "lu" ? this.luxembourg : territory === "ch" ? this.switzerland :
        territory === "no" ? this.norway : territory === "is" ? this.iceland :
          territory === "sg" ? this.singapore : territory === "lv" ? this.latvia :
            territory === "cz" ? this.czechia : territory === "pt" ? this.portugal :
              territory === "au" ? this.australia : territory === "ua" ? this.ukraine : this.provider;
  }

  protected metadataProvider(territory?: TransportTerritory) {
    return territory === "qc" ? "donneesquebec" : territory === "ie" ? "nta" :
      territory === "lu" ? "atp" : territory === "ch" ? "odmch" :
        territory === "no" ? "entur-netex" : territory === "is" ? "straeto" :
          territory === "sg" ? "lta-datamall" : territory === "lv" ? "data-gov-lv" :
            territory === "cz" ? "pid" : territory === "pt" ? "dados-pt" :
              territory === "au" ? "translink-qld" : territory === "ua" ? "data-gov-ua" : "pan";
  }

  protected providerForLine(line: TransportLine): TransportProvider {
    if (isMobilityDatabaseResource(line.resource)) {
      return this.requiredMobilityDatabase() as unknown as TransportProvider;
    }
    return this.providerFor(line.territory);
  }

  async availableModes(territory: TransportTerritory): Promise<TransitMode[]> {
    if (isMobilityTerritory(territory)) {
      const countryCode = territory.slice("mobility:".length).toUpperCase();
      const coverage = await this.requiredMobilityDatabase().countryCoverage();
      return coverage.countries.find(country => country.code === countryCode && country.covered)?.modes ?? [];
    }
    if (["ie", "lu", "ch", "no", "is", "sg", "lv", "cz", "pt", "au", "ua"].includes(territory)) {
      const provider = this.providerFor(territory);
      if (!provider.availableModes) throw new TransportDataError("Le catalogue des modes de ce territoire est indisponible.");
      return provider.availableModes();
    }
    return Object.keys(MODE_NAMES) as TransitMode[];
  }

  protected usesIdfm(line: TransportLine) { return (!line.territory || line.territory === "fr") && isIdfmGtfs(line.resource) && !!idfmLineCode(line.routeId); }

  protected async traffic(line: TransportLine, index: JourneyIndex): Promise<IdfmTraffic | null> {
    if (this.usesIdfm(line)) return this.idfm.traffic(line.routeId);
    if (!line.alerts?.length) return null;
    const key = `${line.territory}:${line.resource.id}:${line.routeId}`, old = this.alertCache.get(key), now = this.now();
    if (old && now - old.checked < 12_000) return old.traffic;
    let traffic: IdfmTraffic;
    try {
      const feeds = await Promise.all(line.alerts.map(async r => parseGtfsAlerts(
        await this.providerForLine(line).realtimeFeed(r), index, Math.floor(now / 1000))));
      traffic = { available: feeds.every(f => f.available), rules: feeds.flatMap(f => f.rules) };
    } catch { traffic = { available: false, rules: [] }; }
    if (!traffic.available && old && now - old.good < 30 * 60_000) traffic.rules = old.traffic.rules;
    if (this.alertCache.size >= 64) this.alertCache.delete(this.alertCache.keys().next().value!);
    this.alertCache.set(key, { checked: now, good: traffic.available ? now : old?.good ?? 0, traffic });
    return traffic;
  }

  async availableStops(line: TransportLine, index: JourneyIndex, groups: StopGroup[], language: string) {
    if (line.territory === "en") return { options: groups, note: index.sourceWarning ?? "" };
    const traffic = await this.traffic(line, index), at = Math.floor(this.now() / 1000), fr = language === "fr";
    if (!traffic) return { options: groups, note: index.sourceWarning ?? "" };
    const unknown = traffic.rules.some(r => r.blocking && !r.tripIds?.size && r.unresolved && ruleActive(r, at));
    if (unknown) return { options: [], note: fr
      ? "Une interruption est signalée mais son périmètre ne peut pas être vérifié. Aucun trajet n’est confirmé."
      : "A disruption is reported but its scope cannot be verified. No journey is confirmed." };
    const closed: string[] = [];
    const options = groups.flatMap(group => {
      const ids = group.ids.filter(id => !stopClosed(traffic, index, id, at));
      if (ids.length !== group.ids.length) closed.push(group.label);
      return ids.length ? [{ ...group, ids }] : [];
    });
    return { options, note: [
      closed.length ? (fr ? "Fermetures prises en compte sur cette ligne : " : "Closures accounted for on this line: ") +
        [...new Set(closed)].join(", ").slice(0, 450) + "." : "",
      !traffic.available ? (fr ? "Alertes de perturbation indisponibles : desserte non confirmée."
        : "Disruption alerts unavailable: service not confirmed.") : "",
      index.sourceWarning ?? "",
    ].filter(Boolean).join("\n") };
  }

  protected async scan<T>(load: () => Promise<T>): Promise<T> {
    if (this.queuedScans >= 8) throw new Error("Transport lookups are busy");
    this.queuedScans++;
    const previous = this.scanTail;
    const request = previous.catch(() => undefined).then(load);
    this.scanTail = request.catch(() => undefined);
    try { return await request; } finally { this.queuedScans--; }
  }

  protected scheduleBackgroundRefresh(refresh: () => void) {
    const attempt = () => {
      if (this.queuedScans > 0) {
        const retry = setTimeout(attempt, 5_000);
        retry.unref?.();
        return;
      }
      refresh();
    };
    const timer = setTimeout(attempt, 2_000);
    timer.unref?.();
  }

  cities(place: string, territory: TransportTerritory = "fr", mode?: TransitMode | null): Promise<TransportLocation[]> {
    if (isMobilityTerritory(territory)) {
      const countryCode = mobilityCountryCodeForTerritory(territory);
      return countryCode ? this.requiredMobilityDatabase().municipalities(place, countryCode) : Promise.resolve([]);
    }
    if (territory === "en") return this.england.cities(place, mode);
    if (territory === "fr" && mode === "rail" && this.provider.railLocations) return this.provider.railLocations(place);
    return this.providerFor(territory).municipalities(place);
  }

  async inferTerritory(place: string): Promise<TransportTerritory | undefined> {
    const query = normalizeTransitText(place.replace(/(?:\s+|\s*\()(\d{2,5}|2[ab])\)?$/i, ""));
    if (!query) return undefined;
    if (query === "london" || query === "londres") return "en";
    const [france, quebec] = await Promise.allSettled([
      this.cities(place, "fr", "bus"), this.cities(place, "qc", "bus"),
    ]);
    // A failed gazetteer cannot prove that the other territory is unique.
    if (france.status !== "fulfilled" || quebec.status !== "fulfilled") return undefined;
    const matches = new Set<TransportTerritory>();
    if (france.value.some(city => normalizeTransitText(city.name) === query)) matches.add("fr");
    if (quebec.value.some(city => normalizeTransitText(city.name) === query)) matches.add("qc");
    return matches.size === 1 ? [...matches][0] : undefined;
  }
}
