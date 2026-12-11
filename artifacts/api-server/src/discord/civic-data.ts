import { ASSEMBLY_CATALOGUE_URL, resetAssemblyVoteCaches } from "./civic-data-assembly.js";
import { NAGER_BASE_URL, UK_BANK_HOLIDAYS_URL, resetHolidayCaches } from "./civic-data-holidays.js";
import { resetLegifranceCaches } from "./civic-data-legifrance.js";

export {
  CivicSourceError,
  type AssemblyVote,
  type AssemblyVoteSearch,
  type CivicFetch,
  type CivicLanguage,
  type HolidayCalendar,
  type HolidayCountry,
  type LegifranceArticle,
  type LegifranceCredentials,
  type LegifranceSearchResult,
  type PublicHoliday,
} from "./civic-data-types.js";
export {
  getHolidayCountries,
  getPublicHolidayCalendar,
  resolveHolidayCountry,
} from "./civic-data-holidays.js";
export { prewarmAssemblyVoteIndex, searchAssemblyVotes } from "./civic-data-assembly.js";
export { getLegifranceArticle, searchLegifrance } from "./civic-data-legifrance.js";

export function resetCivicDataCachesForTests(): void {
  resetHolidayCaches();
  resetAssemblyVoteCaches();
  resetLegifranceCaches();
}

export const CIVIC_SOURCES = {
  assemblyVotes: ASSEMBLY_CATALOGUE_URL,
  nagerCountries: `${NAGER_BASE_URL}/AvailableCountries`,
  ukBankHolidays: UK_BANK_HOLIDAYS_URL,
  legifranceApiGuide: "https://piste.gouv.fr/api-catalog-sandbox",
  legifrance: "https://www.legifrance.gouv.fr/",
} as const;
