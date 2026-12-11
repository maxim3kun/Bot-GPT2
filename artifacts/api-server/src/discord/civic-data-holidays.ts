import { fetchJson, normalizePlace } from "./civic-data-shared.js";
import {
  CivicSourceError,
  type CivicFetch,
  type CivicLanguage,
  type HolidayCalendar,
  type HolidayCountry,
  type PublicHoliday,
  type TimedValue,
} from "./civic-data-types.js";

export const NAGER_BASE_URL = "https://date.nager.at/api/v3";

export const UK_BANK_HOLIDAYS_URL = "https://www.gov.uk/bank-holidays.json";

const HOLIDAY_COUNTRIES_TTL_MS = 7 * 24 * 60 * 60 * 1_000;
const HOLIDAY_CALENDAR_TTL_MS = 12 * 60 * 60 * 1_000;

let countryListCache: TimedValue<HolidayCountry[]> | undefined;
const holidayCalendarCache = new Map<string, TimedValue<HolidayCalendar>>();

export async function getHolidayCountries(
  fetcher: CivicFetch = fetch,
  now = Date.now(),
): Promise<HolidayCountry[]> {
  if (countryListCache && now - countryListCache.fetchedAt < HOLIDAY_COUNTRIES_TTL_MS) {
    return countryListCache.value;
  }
  const countries = await fetchJson<unknown>(`${NAGER_BASE_URL}/AvailableCountries`, fetcher);
  if (!Array.isArray(countries)) {
    throw new CivicSourceError("The public holiday country catalogue has an unexpected format.");
  }
  const validated = countries.flatMap((entry): HolidayCountry[] => {
    if (!entry || typeof entry !== "object") return [];
    const row = entry as Record<string, unknown>;
    if (typeof row.countryCode !== "string" || !/^[A-Z]{2}$/.test(row.countryCode) ||
      typeof row.name !== "string" || !row.name.trim()) return [];
    return [{ countryCode: row.countryCode, name: row.name.trim() }];
  });
  if (!validated.length) {
    throw new CivicSourceError("The public holiday country catalogue contained no usable countries.");
  }
  countryListCache = { value: validated, fetchedAt: now };
  return validated;
}

const COUNTRY_ALIASES: Record<string, string> = {
  "angleterre": "GB",
  "royaume uni": "GB",
  "royaume uni de grande bretagne et d irlande du nord": "GB",
  "england": "GB",
  "uk": "GB",
  "great britain": "GB",
  "etats unis": "US",
  "etats unis d amerique": "US",
  "usa": "US",
  "coree du sud": "KR",
  "coree": "KR",
  "pays bas": "NL",
  "tchequie": "CZ",
  "republique tcheque": "CZ",
  "russie": "RU",
  "bresil": "BR",
  "vietnam": "VN",
  "birmanie": "MM",
  "taiwan": "TW",
};

export async function resolveHolidayCountry(
  input: string,
  language: CivicLanguage,
  fetcher: CivicFetch = fetch,
): Promise<HolidayCountry[]> {
  const term = normalizePlace(input);
  if (!term) return [];
  const countries = await getHolidayCountries(fetcher);
  const aliasCode = COUNTRY_ALIASES[term];
  const locale = language === "en" ? "en-GB" : language;
  let displayNames: Intl.DisplayNames | undefined;
  try {
    displayNames = new Intl.DisplayNames([locale], { type: "region" });
  } catch {
    displayNames = new Intl.DisplayNames(["en"], { type: "region" });
  }
  return countries.filter((country) => {
    const names = [country.name, country.countryCode, displayNames?.of(country.countryCode) ?? ""];
    return country.countryCode === aliasCode || names.some((name) => normalizePlace(name) === term);
  });
}

function validateHolidayRows(value: unknown, countryCode: string, year: number): PublicHoliday[] {
  if (!Array.isArray(value)) throw new CivicSourceError("The public holiday provider returned an unexpected format.");
  return value.flatMap((entry): PublicHoliday[] => {
    if (!entry || typeof entry !== "object") return [];
    const row = entry as Record<string, unknown>;
    const date = typeof row.date === "string" ? row.date : "";
    const entryCode = typeof row.countryCode === "string" ? row.countryCode : countryCode;
    const name = typeof row.name === "string" ? row.name.trim() : "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number(date.slice(0, 4)) !== year ||
      entryCode !== countryCode || !name) return [];
    return [{
      date,
      name,
      ...(typeof row.localName === "string" && row.localName.trim() ? { localName: row.localName.trim() } : {}),
      global: row.global === true,
      ...(Array.isArray(row.counties) ? { counties: row.counties.filter((code): code is string => typeof code === "string") } : {}),
      ...(Array.isArray(row.types) ? { types: row.types.filter((type): type is string => typeof type === "string") } : {}),
    }];
  });
}

interface GovUkRegion {
  division?: string;
  events?: Array<{ title?: string; date?: string; notes?: string; bunting?: boolean }>;
}

async function getUkBankHolidays(year: number, fetcher: CivicFetch, now: number): Promise<HolidayCalendar> {
  const data = await fetchJson<unknown>(UK_BANK_HOLIDAYS_URL, fetcher);
  if (!data || typeof data !== "object") throw new CivicSourceError("GOV.UK returned an unexpected bank-holiday format.");
  const regions = data as Record<string, GovUkRegion>;
  const titles: Record<string, string> = {
    "england-and-wales": "England and Wales",
    scotland: "Scotland",
    "northern-ireland": "Northern Ireland",
  };
  const holidays: PublicHoliday[] = [];
  for (const key of Object.keys(titles)) {
    const events = regions[key]?.events;
    if (!Array.isArray(events)) continue;
    for (const event of events) {
      if (typeof event.date !== "string" || Number(event.date.slice(0, 4)) !== year ||
        typeof event.title !== "string" || !event.title.trim()) continue;
      holidays.push({
        date: event.date,
        name: event.title.trim(),
        localName: event.title.trim(),
        global: false,
        region: titles[key],
      });
    }
  }
  if (!holidays.length) {
    throw new CivicSourceError(`GOV.UK has no published bank-holiday dates for ${year}.`, "unsupported");
  }
  return {
    countryCode: "GB",
    year,
    holidays: holidays.sort((a, b) => a.date.localeCompare(b.date) || (a.region ?? "").localeCompare(b.region ?? "")),
    source: "GOV.UK",
    sourceUrl: UK_BANK_HOLIDAYS_URL,
    fetchedAt: now,
  };
}

export async function getPublicHolidayCalendar(
  countryCode: string,
  year: number,
  fetcher: CivicFetch = fetch,
  now = Date.now(),
): Promise<HolidayCalendar> {
  if (!/^[A-Z]{2}$/.test(countryCode) || !Number.isInteger(year) || year < 1900 || year > 2100) {
    throw new CivicSourceError("A valid two-letter country code and year from 1900 to 2100 are required.", "unsupported");
  }
  const key = `${countryCode}:${year}`;
  const existing = holidayCalendarCache.get(key);
  if (existing && now - existing.fetchedAt < HOLIDAY_CALENDAR_TTL_MS) return existing.value;

  const countries = await getHolidayCountries(fetcher, now);
  if (!countries.some((country) => country.countryCode === countryCode)) {
    throw new CivicSourceError(`No verified public-holiday dataset is listed for ${countryCode}.`, "unsupported");
  }
  const calendar = countryCode === "GB"
    ? await getUkBankHolidays(year, fetcher, now)
    : await (async () => {
      const sourceUrl = `${NAGER_BASE_URL}/PublicHolidays/${year}/${countryCode}`;
      const rows = await fetchJson<unknown>(sourceUrl, fetcher);
      const holidays = validateHolidayRows(rows, countryCode, year);
      if (!holidays.length) {
        throw new CivicSourceError(`No public-holiday records were returned for ${countryCode} in ${year}.`, "unsupported");
      }
      return {
        countryCode,
        year,
        holidays: holidays.sort((a, b) => a.date.localeCompare(b.date)),
        source: "Nager.Date" as const,
        sourceUrl,
        fetchedAt: now,
      };
    })();
  holidayCalendarCache.set(key, { value: calendar, fetchedAt: now });
  return calendar;
}

export function resetHolidayCaches(): void {
  countryListCache = undefined;
  holidayCalendarCache.clear();
}
