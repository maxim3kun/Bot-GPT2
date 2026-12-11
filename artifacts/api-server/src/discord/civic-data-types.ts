export type CivicLanguage = "en" | "fr" | "es" | "de" | "pt" | "it" | "ja" | "nl" | "ru" | "pl" | "tr";
export type CivicFetch = typeof fetch;

export class CivicSourceError extends Error {
  constructor(
    message: string,
    readonly reason: "unavailable" | "unsupported" | "credentials" = "unavailable",
  ) {
    super(message);
    this.name = "CivicSourceError";
  }
}

export interface HolidayCountry {
  countryCode: string;
  name: string;
}

export interface PublicHoliday {
  date: string;
  name: string;
  localName?: string;
  global: boolean;
  counties?: string[] | null;
  types?: string[];
  region?: string;
}

export interface HolidayCalendar {
  countryCode: string;
  year: number;
  holidays: PublicHoliday[];
  source: "Nager.Date" | "GOV.UK";
  sourceUrl: string;
  fetchedAt: number;
}

export interface AssemblyVote {
  uid: string;
  number: string;
  legislature: string;
  date: string;
  kind: string;
  title: string;
  result: string;
  forCount?: number;
  againstCount?: number;
  abstentionCount?: number;
}

export interface AssemblyVoteSearch {
  votes: AssemblyVote[];
  sourceUrl: string;
  fetchedAt: number;
  stale: boolean;
}

export interface LegifranceCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  persistRefreshToken?: (refreshToken: string) => Promise<void>;
}

export interface LegifranceArticle {
  codeTitle: string;
  articleNumber: string;
  text: string;
  state: string;
  versionStart?: string;
  versionEnd?: string;
  officialUrl: string;
}

export interface LegifranceSearchResult {
  title: string;
  state?: string;
  date?: string;
  excerpt?: string;
  officialUrl?: string;
}

export interface TimedValue<T> {
  value: T;
  fetchedAt: number;
}
