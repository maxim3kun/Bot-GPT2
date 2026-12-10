// Façade navigateur transport : ré-exporte l’API publique des modules transport-browser-* (voir README).
export {
  MODE_NAMES,
  modeName,
  type LineListing,
  type StopGroup,
  type TransportDepartureResult,
  type TransportLine,
  type TransportTimeOptions,
} from "./transport-browser-types.js";
export { arrivalOptions, groupStops, originOptions } from "./transport-browser-stops.js";
export { TransportBrowserClient } from "./transport-browser-client-departures.js";
