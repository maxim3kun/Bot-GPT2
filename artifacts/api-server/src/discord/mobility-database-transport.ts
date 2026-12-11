// Façade Mobility Database : ré-exporte l'API publique des modules mobility-database-* (voir README).
export { MobilityDatabaseTransportClient } from "./mobility-database-client.js";
export { queueMobilityGeocode } from "./mobility-database-client-geocode.js";
export { isMobilityDatabaseResource, safeMobilityDatasetUrl } from "./mobility-database-safety.js";
export type { MobilityCountry, MobilityCountryCoverage, MobilityRegionalIndex, MobilityRegionIndexStatus } from "./mobility-database-config.js";
