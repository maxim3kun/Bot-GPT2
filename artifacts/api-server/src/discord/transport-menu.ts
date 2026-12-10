import type { Message } from "discord.js";
import { normalizeTransitText, type TransitMode } from "./transport-query.js";
import { logger } from "../lib/logger.js";
import { parseTransportCommand } from "./transport-command-query.js";
import { transportPreferences, type TransportPreferencesStore } from "./transport-preferences.js";
import { bestEffortPreference, browser, voiceSessions } from "./transport-menu-context.js";
import { handleTransportFavorites } from "./transport-menu-favorites.js";
import { handleTransportSearch } from "./transport-menu-session.js";

export { parseTransportCommand } from "./transport-command-query.js";
export { transportDeadline } from "./transport-menu-context.js";
export type { TransportSearch, TransportVoiceOptions } from "./transport-menu-context.js";
export { handleTransportSearch } from "./transport-menu-session.js";

export async function handleTransportVoiceInput(message: Message, input: string): Promise<boolean> {
  const sessionKey = `${message.channelId}:${message.author.id}`;
  const session = voiceSessions.get(sessionKey);
  return session ? session(input) : false;
}

export function prewarmIrishBusRouteIndex(): void {
  void browser.prewarmRegionIndex("ie", "bus")
    .then(() => logger.info("Irish bus route index is ready"))
    .catch(error => logger.warn({ err: error }, "Irish bus route index prewarm failed"));
}

export async function handleTransportCommand(
  message: Message, args: string[], language: string, prefix = "!", mode: TransitMode | null = null,
  service = browser, lookupTimeoutMs = 45_000, preferencesStore: TransportPreferencesStore = transportPreferences,
): Promise<void> {
  const parsed = { ...parseTransportCommand(args), mode };
  if (parsed.territory) await bestEffortPreference(
    preferencesStore.setPreferredTerritory(message.author.id, parsed.territory), false);
  return handleTransportSearch(message, parsed, language, prefix, service, lookupTimeoutMs,
    undefined, preferencesStore);
}

export async function transportCityAutocomplete(query: string) {
  const value = query.trim();
  if (normalizeTransitText(value).length < 3) return [];
  const cities = await browser.cities(value, "fr", "bus");
  return cities.slice(0, 25).map(city => ({ name: city.label.slice(0, 100), value: city.name.slice(0, 100) }));
}

export async function handleTransportFavoritesCommand(
  message: Message, language: string, prefix = "!", service = browser,
  preferencesStore: TransportPreferencesStore = transportPreferences,
  modeFilter?: TransitMode | null,
): Promise<void> {
  return handleTransportFavorites(message, language, prefix, service, preferencesStore, modeFilter,
    handleTransportSearch);
}
