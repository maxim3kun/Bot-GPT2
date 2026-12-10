export const PAN_API = "https://transport.data.gouv.fr/api";
export const GEOCODER_API = "https://api-adresse.data.gouv.fr/search/";
export const MAX_JSON_BYTES = 25 * 1024 * 1024;
export const MAX_STATIC_FEED_BYTES = 80 * 1024 * 1024;
export const MAX_REALTIME_FEED_BYTES = 12 * 1024 * 1024;
export const MAX_FEED_AGE_SECONDS = 8 * 60;

export function safeHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  const approvedHosts = new Set([
    "api.oisemob.cityway.fr", "geocatalogue.hautsdefrance.fr", "data.toulouse-metropole.fr",
    "media.ilevia.fr", "ressources.data.sncf.com", "chouette.enroute.mobi", "ara-api.enroute.mobi",
    "eu.ftp.opendatasoft.com", "sig.hautsdefrance.fr",
    // Exact public GTFS hosts linked by the national catalogue. Keep this list
    // host-specific; do not trust arbitrary catalogue URLs or whole provider domains.
    "api.oura3.cityway.fr", "api.mrn.cityway.fr", "api.grandest2.cityway.fr", "tsi.grandest2.cityway.fr",
    "www.korrigo.bzh", "mobi-iti-pdl.okina.fr", "ssl.renfe.com", "integration-storage.dm.eurostar.com",
    "gtfs.gis.flix.tech", "www.datasud.fr", "thello.axelor.com",
    "app.mecatran.com", "proxy-data.zou.maregionsud.fr",
  ]);
  return host === "gouv.fr" || host.endsWith(".gouv.fr") || approvedHosts.has(host);
}

export function safeUrl(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== "https:" || !safeHostname(url.hostname) || url.username || url.password) {
    throw new Error("Transport provider returned an unsupported resource URL");
  }
  return url;
}

export function maxBytesExceeded(response: Response, maxBytes: number): boolean {
  const headerLength = Number(response.headers.get("content-length"));
  return Number.isFinite(headerLength) && headerLength > maxBytes;
}
