import { createHash } from "node:crypto";
import type { Bounds } from "./quebec-sources.js";
import type { ReferenceRoute } from "./transport-reference-tables.js";
import type { TransitMode } from "./transport-query.js";
import type { TransportTerritory } from "./transport-provider.js";

export type IrelandPackage = {
  success?: boolean;
  result?: {
    title?: string; name?: string; license_id?: string; license_title?: string; metadata_modified?: string;
    url?: string; resources?: Array<{ name?: string; format?: string; url?: string; last_modified?: string }>;
  };
};
export type LuxembourgDataset = {
  title?: string; license?: string; page?: string; resources?: Array<{ title?: string; url?: string; filesize?: number }>;
};
export type GeocodeResult = { lat?: string; lon?: string; name?: string; display_name?: string; class?: string; type?: string;
  category?: string; addresstype?: string; osm_type?: string; osm_id?: number; geojson?: unknown;
  address?: { county?: string; state?: string; region?: string; country_code?: string; city?: string; town?: string; village?: string } };
export type NationalTerritory = "ie" | "lu" | "ch" | "is" | "lv" | "cz" | "pt" | "au" | "ua";
export type NationalConfig = {
  territory: NationalTerritory; provider: string; timezone: string; title: string; page: string;
  licence: string; bounds: Bounds; resourceName: string; feedHost: string; feedPathPrefix: string;
  feedAllowlist?: Array<{ host: string; pathPrefix: string }>;
  limitations: string[]; modes?: TransitMode[];
};

export const CONFIG: Record<NationalTerritory, NationalConfig> = {
  ie: {
    territory: "ie", provider: "nta", timezone: "Europe/Dublin", title: "National Transport Authority · Irlande",
    page: "https://data.gov.ie/dataset/nta-gtfs", licence: "CC BY 4.0", bounds: [-11.2, 51.2, -5.2, 55.6],
    resourceName: "GTFS", feedHost: "www.transportforireland.ie", feedPathPrefix: "/transitData/Data/GTFS_All.zip",
    limitations: ["Horaires GTFS théoriques uniquement; le flux temps réel NTA n’est pas utilisé.",
      "La couverture se limite aux lignes et arrêts publiés dans le GTFS national."],
  },
  lu: {
    territory: "lu", provider: "atp", timezone: "Europe/Luxembourg",
    title: "Administration des transports publics · Luxembourg",
    page: "https://data.public.lu/fr/datasets/horaires-et-arrets-des-transport-publics-gtfs/",
    licence: "CC BY", bounds: [5.7, 49.4, 6.6, 50.2],
    resourceName: "GTFS hebdomadaire", feedHost: "download.data.public.lu",
    feedPathPrefix: "/resources/horaires-et-arrets-des-transport-publics-gtfs/",
    limitations: ["Horaires GTFS théoriques uniquement; aucun flux temps réel n’est intégré.",
      "La couverture se limite aux lignes et arrêts publiés dans le GTFS national."],
  },
  ch: {
    territory: "ch", provider: "odmch", timezone: "Europe/Zurich",
    title: "Horaire national · Open Data Mobilité Suisse",
    page: "https://data.opentransportdata.swiss/dataset/timetable-2026-gtfs2020",
    licence: "Conditions d’utilisation Open Data Mobilité Suisse (citation de la source requise)",
    bounds: [5.8, 45.7, 10.6, 47.9],
    resourceName: "GTFS 2026", feedHost: "data.opentransportdata.swiss",
    feedPathPrefix: "/dataset/3d2c18f9-9ef1-463f-a249-5c67604efd74/resource/",
    limitations: ["Horaires GTFS théoriques uniquement; aucun flux temps réel n’est utilisé.",
      "La couverture est celle des lignes et arrêts publiés dans l’horaire national 2026; le flux est actualisé deux fois par semaine."],
  },
  is: {
    territory: "is", provider: "straeto", timezone: "Atlantic/Reykjavik",
    title: "Strætó · autobus d’Islande", page: "https://www.straeto.is/en/about-straeto/open-data",
    licence: "Licence non précisée sur la page open data Strætó",
    bounds: [-25, 63, -13, 67.5], resourceName: "GTFS",
    feedHost: "opendata.straeto.is", feedPathPrefix: "/data/gtfs/gtfs.zip",
    limitations: ["Horaires théoriques GTFS Strætó uniquement; aucun temps réel islandais n’est utilisé.",
      "La couverture se limite aux bus, arrêts et horaires présents dans le flux Strætó."],
  },
  lv: {
    territory: "lv", provider: "data-gov-lv", timezone: "Europe/Riga", title: "Transports publics · Lettonie",
    page: "https://data.gov.lv/dati/en/dataset/atd-gtfs", licence: "CC0 1.0",
    bounds: [20.8, 55.6, 28.3, 58.1], resourceName: "GTFS", feedHost: "www.atd.lv", feedPathPrefix: "/sites/default/files/GTFS/",
    feedAllowlist: [
      { host: "www.atd.lv", pathPrefix: "/sites/default/files/GTFS/gtfs-latvia-lv.zip" },
      { host: "vivi.lv", pathPrefix: "/uploads/GTFS.zip" },
    ],
    modes: ["bus", "rail"],
    limitations: ["Bus interurbains et trains Vivi publiés en GTFS; horaires théoriques, sans temps réel intégré.",
      "Les lignes affichées sont celles des deux flux officiels lettons."],
  },
  cz: {
    territory: "cz", provider: "pid", timezone: "Europe/Prague", title: "PID · Prague et région",
    page: "https://pid.cz/en/opendata/", licence: "CC BY 4.0",
    bounds: [12.0, 48.7, 15.7, 51.1], resourceName: "GTFS PID", feedHost: "data.pid.cz", feedPathPrefix: "/PID_GTFS.zip",
    feedAllowlist: [{ host: "data.pid.cz", pathPrefix: "/PID_GTFS.zip" }],
    modes: ["bus", "metro", "tram", "rail"],
    limitations: ["Réseau PID de Prague et de sa région; ce flux ne couvre pas tous les opérateurs tchèques.",
      "Horaires théoriques GTFS; aucun flux temps réel n’est intégré."],
  },
  pt: {
    territory: "pt", provider: "dados-pt", timezone: "Europe/Lisbon", title: "Métro de Lisbonne",
    page: "https://dados.gov.pt/datasets/gtfs-do-metropolitano-de-lisboa/", licence: "CC BY 4.0",
    bounds: [-9.35, 38.45, -8.85, 38.95], resourceName: "GTFS Metropolitano de Lisboa",
    feedHost: "dados.gov.pt", feedPathPrefix: "/s/resources/gtfs-do-metropolitano-de-lisboa/",
    feedAllowlist: [{ host: "dados.gov.pt", pathPrefix: "/s/resources/gtfs-do-metropolitano-de-lisboa/" }],
    modes: ["metro"],
    limitations: ["Métro de Lisbonne uniquement; les bus et les trains portugais ne sont pas inclus.",
      "Horaires théoriques GTFS; aucun flux temps réel n’est intégré."],
  },
  au: {
    territory: "au", provider: "translink-qld", timezone: "Australia/Brisbane", title: "Translink · Queensland",
    page: "https://www.data.qld.gov.au/dataset/general-transit-feed-specification-gtfs-translink",
    licence: "CC BY 4.0", bounds: [137.5, -29.2, 154.2, -9.0], resourceName: "GTFS Translink",
    feedHost: "gtfsrt.api.translink.com.au", feedPathPrefix: "/GTFS/",
    feedAllowlist: [{ host: "gtfsrt.api.translink.com.au", pathPrefix: "/GTFS/" }],
    modes: ["bus", "rail", "tram"],
    limitations: ["Couverture partielle du Queensland : South East Queensland, Bowen, Bundaberg et Cairns.",
      "Les horaires statiques sont théoriques; le temps réel n’est pas intégré à cette recherche."],
  },
  ua: {
    territory: "ua", provider: "data-gov-ua", timezone: "Europe/Kyiv", title: "Transports publics · Lviv",
    page: "https://data.gov.ua/dataset/7748f981-dd93-41f0-80e0-243c66790077", licence: "CC BY",
    bounds: [23.55, 49.65, 24.5, 50.25], resourceName: "GTFS statique de Lviv",
    feedHost: "track.ua-gis.com", feedPathPrefix: "/gtfs/lviv/",
    feedAllowlist: [{ host: "track.ua-gis.com", pathPrefix: "/gtfs/lviv/static.zip" }],
    modes: ["bus", "tram"],
    limitations: ["Couverture limitée au réseau urbain de Lviv.",
      "Horaires théoriques GTFS; les positions de véhicules publiées séparément ne sont pas utilisées."],
  },
};
export const idFor = (territory: TransportTerritory, source: string) =>
  -1 - createHash("sha256").update(`${territory}:${source}`).digest().readUIntBE(0, 6);

export function nationalTimezone(territory: NationalTerritory) { return CONFIG[territory].timezone; }
export function nationalTimezoneMatches(territory: NationalTerritory, timezone: string) {
  const expected = nationalTimezone(territory);
  if (timezone === expected) return true;
  const verifiedSourceZones: Partial<Record<NationalTerritory, string[]>> = {
    ie: ["Europe/London"], lu: ["Europe/Berlin"], ua: ["Europe/Kiev"],
  };
  if (!verifiedSourceZones[territory]?.includes(timezone)) return false;
  try {
    const offset = (zone: string, year: number, month: number) => new Intl.DateTimeFormat("en", {
      timeZone: zone, timeZoneName: "longOffset",
    }).formatToParts(new Date(Date.UTC(year, month - 1, 15))).find(part => part.type === "timeZoneName")?.value;
    return Array.from({ length: 6 }, (_, index) => 2026 + index).every(year =>
      [1, 3, 4, 7, 10, 12].every(month => offset(timezone, year, month) === offset(expected, year, month)));
  } catch { return false; }
}
export function nationalSourceProvider(territory: NationalTerritory) { return CONFIG[territory].provider; }
export function nationalSourceInfo(territory: NationalTerritory) {
  const config = CONFIG[territory];
  return { name: config.title, url: config.page, attribution: `${config.title} · ${config.licence}`,
    limitations: config.limitations };
}
export function hasRouteMode(routes: ReferenceRoute[], mode: "bus" | "metro" | "tram" | "rail") {
  return routes.some(route => route.mode === mode);
}
