import type { CatalogResource, TransportSource } from "./public-transport.js";
import type { TransitMode } from "./transport-query.js";
import type { APIEmbed } from "discord.js";
import type { GtfsSelection } from "./gtfs-selective.js";
import { isMobilityTerritory, type TransportTerritory } from "./transport-provider.js";

export interface TransportLine {
  routeId: string;
  label: string;
  description: string;
  mode: TransitMode;
  nearbyStopIds: string[];
  resource: CatalogResource;
  realtime: CatalogResource[];
  source: TransportSource;
  selection?: GtfsSelection;
  territory?: TransportTerritory;
  alerts?: CatalogResource[];
  allStops?: boolean;
}
export interface StopGroup { label: string; ids: string[]; viaTransfer?: boolean }
export interface LineListing { lines: TransportLine[]; unavailable: number; targeted?: boolean; networkScoped?: boolean;
  issues?: string[]; centerFallback?: boolean; refreshing?: boolean }
export interface TransportDepartureResult {
  content: string;
  source: TransportSource;
  embed?: APIEmbed;
  expandedEmbed?: APIEmbed;
  expandedContent?: string;
  hasMore?: boolean;
}
export interface TransportTimeOptions {
  serviceDate?: string;
  departureAfter?: number;
  arrivalBefore?: number;
  maxDurationSeconds?: number;
  connectionAfter?: number;
  minimumWaitSeconds?: number;
}
export const MODE_NAMES: Record<TransitMode, string> = { bus: "Bus", metro: "Métro", tram: "Tram", rail: "Train / RER" };
export const modeName = (mode: TransitMode, territory?: TransportTerritory) =>
  ((["qc", "en", "ie", "lu", "ch", "no", "sg", "lv", "cz", "pt", "au", "ua"].includes(territory ?? "") ||
    isMobilityTerritory(territory)) && mode === "rail") ? "Train" :
    territory === "qc" && mode === "tram" ? "Train léger / tram" : MODE_NAMES[mode];
