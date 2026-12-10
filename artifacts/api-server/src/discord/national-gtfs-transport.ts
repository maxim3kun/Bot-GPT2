// Façade GTFS national : ré-exporte l’API publique des modules national-gtfs-* (voir README).
export { boundaryContains } from "./national-gtfs-boundary.js";
export {
  IrelandTransportClient,
  LuxembourgTransportClient,
  NationalGtfsTransportClient,
  SwitzerlandTransportClient,
} from "./national-gtfs-client.js";
export {
  hasRouteMode,
  nationalSourceInfo,
  nationalSourceProvider,
  nationalTimezone,
  nationalTimezoneMatches,
} from "./national-gtfs-config.js";
