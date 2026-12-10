import type { APIEmbed, ButtonBuilder, Message, MessageCreateOptions } from "discord.js";
import { TransportBrowserClient, type StopGroup, type TransportDepartureResult, type TransportLine,
  type TransportTimeOptions } from "./transport-browser.js";
import type { CatalogDataset, TransportLocation } from "./public-transport.js";
import type { TransportTerritory } from "./transport-provider.js";
import type { TransitMode } from "./transport-query.js";
import type { JourneyIndex } from "./gtfs-journey.js";
import { addDays, localDate, scheduledEpoch } from "./gtfs-realtime.js";
import type { TransportFavorite, TransportPreferencesStore } from "./transport-preferences.js";
import type { TransportRegion } from "./transport-regions.js";
import type { MobilityCountryCoverage } from "./mobility-database-transport.js";

export const browser = new TransportBrowserClient().enableMobilityDatabase();
export const active = new Map<string, () => void>();
export const voiceSessions = new Map<string, (input: string) => Promise<boolean>>();
export type Stage = "territory" | "mode" | "city" | "regions" | "provinces" | "counties" | "cities" | "networks" | "lines" | "origins" | "arrivals" | "result" | "error";
export type Choice = { label: string; description?: string; value: string };

export interface TransportVoiceOptions {
  speak: (text: string) => Promise<void>;
}

export interface TransportSearch {
  place: string; direction?: string; line?: string; territory?: TransportTerritory; mode: TransitMode | null;
}

export interface TransportMenuSession {
  message: Message;
  language: string;
  prefix: string;
  service: TransportBrowserClient;
  lookupTimeoutMs: number;
  authorize?: () => Promise<boolean>;
  preferencesStore: TransportPreferencesStore;
  voiceOptions?: TransportVoiceOptions;
  french: boolean;
  text: (fr: string, en: string) => string;
  sessionKey: string;
  id: string;
  prompt: Awaited<ReturnType<Message["reply"]>>;
  collector: ReturnType<Awaited<ReturnType<Message["reply"]>>["createMessageComponentCollector"]>;
  button: (action: string, label: string, style?: ButtonBuilder["data"]["style"]) => ButtonBuilder;
  iconButton: (action: string, emoji: string) => ButtonBuilder;
  edit: (content: string, components?: NonNullable<MessageCreateOptions["components"]>, embed?: APIEmbed,
    spokenText?: string) => Promise<void>;
  openFavorites: () => Promise<void>;
  place: string;
  direction: string;
  lineFilter: string;
  selectedMode: TransitMode | null;
  preferredTerritory: TransportTerritory | undefined;
  resumeFavorite: TransportFavorite | undefined;
  territory: TransportTerritory | undefined;
  stage: Stage;
  availableModes: TransitMode[] | undefined;
  networks: CatalogDataset[];
  network: CatalogDataset | undefined;
  region: TransportRegion | undefined;
  regions: string[];
  province: string;
  city: TransportLocation | undefined;
  cities: TransportLocation[];
  lines: TransportLine[];
  line: TransportLine | undefined;
  index: JourneyIndex | undefined;
  origins: StopGroup[];
  arrivals: StopGroup[];
  origin: StopGroup | undefined;
  arrival: StopGroup | undefined;
  filter: string;
  page: number;
  busy: boolean;
  modalGeneration: number;
  listingNote: string;
  serviceNote: string;
  live: boolean;
  sequence: number;
  lastEmbed: APIEmbed | undefined;
  lastResult: TransportDepartureResult | undefined;
  timeOptions: TransportTimeOptions;
  showPreviousStops: boolean;
  favoriteNotice: string;
  expanded: boolean;
  showingOtherTerritories: boolean;
  revision: number;
  mobilityCoverage: MobilityCountryCoverage | undefined;
  mobilityCoverageLoaded: boolean;
  validControls: Set<string>;
  voiceHandler: ((input: string) => Promise<boolean>) | undefined;
  lastContent: string;
}

export function compareRouteNumbers(a: TransportLine, b: TransportLine) {
  const left = a.label.trim(), right = b.label.trim();
  const leftNumeric = /^\d+$/.test(left), rightNumeric = /^\d+$/.test(right);
  if (leftNumeric && rightNumeric) {
    const difference = Number(left) - Number(right);
    if (difference) return difference;
  } else if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
  return left.localeCompare(right, "fr", { numeric: true, sensitivity: "base" }) ||
    a.routeId.localeCompare(b.routeId, "fr", { numeric: true, sensitivity: "base" });
}

export function journeyDateOption(value: string, reference: number, timezone: string): string | null {
  const input = value.trim();
  const today = localDate(reference, timezone);
  let date = today;
  if (input) {
    const frenchMatch = input.match(/^(\d{2})[/.-](\d{2})[/.-](\d{4})$/);
    if (frenchMatch) {
      date = `${frenchMatch[3]}-${frenchMatch[2]}-${frenchMatch[1]}`;
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(input)) {
      date = input;
    } else {
      return null;
    }
  }
  const start = scheduledEpoch(date, "12:00:00", timezone);
  if (start === null || localDate(start, timezone) !== date) return null;
  if (date < today || date > addDays(today, 7)) return null;
  return date;
}

export function formatDateInput(date: string, language: string): string {
  const match = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return date;
  return language === "fr" ? `${match[3]}/${match[2]}/${match[1]}` : date;
}

export function localTimeOption(value: string, date: string, timezone: string): number | null | undefined {
  const input = value.trim();
  if (!input) return undefined;
  const match = input.match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  if (!match) return null;
  return scheduledEpoch(date, `${match[1]}:${match[2]}:00`, timezone);
}

export function localTimeAfter(value: string, reference: number, timezone: string): number | null | undefined {
  const date = localDate(reference, timezone);
  let result = localTimeOption(value, date, timezone);
  if (result !== undefined && result !== null && result < reference)
    result = localTimeOption(value, addDays(date, 1), timezone);
  return result;
}

export function displayLocalTime(epoch: number, timezone: string) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .format(new Date(epoch * 1000));
}

export function displayLocalDate(date: string, timezone: string, language: string) {
  const at = scheduledEpoch(date, "12:00:00", timezone);
  return at === null ? date : new Intl.DateTimeFormat(language === "fr" ? "fr-FR" : "en-GB", {
    timeZone: timezone, day: "2-digit", month: "2-digit", year: "numeric",
  }).format(new Date(at * 1000));
}

export function parseTransferOptions(value: string): { connectionTime?: string; waitMinutes?: number } | null {
  const input = value.trim();
  if (!input) return {};
  const match = input.match(/^\s*(?:(\d{2}:\d{2})(?:\s*[/,;]\s*|\s+)?)?(?:(\d{1,3})\s*(?:min(?:ute)?s?)?)?\s*$/i);
  if (!match) return null;
  return {
    ...(match[1] ? { connectionTime: match[1] } : {}),
    ...(match[2] ? { waitMinutes: Number(match[2]) } : {}),
  };
}

export async function transportDeadline<T>(work: Promise<T>, milliseconds = 45_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Transport lookup timed out")), milliseconds);
      timer.unref();
    })]);
  } finally { if (timer) clearTimeout(timer); }
}

export async function bestEffortPreference<T>(work: Promise<T>, fallback: T, milliseconds = 1_000): Promise<T> {
  try { return await transportDeadline(work, milliseconds); }
  catch { return fallback; }
}
