// Façade: the web search lives in the web-search-*.ts modules; this file
// re-exports the exact public API so existing importers are unchanged.
export type {
  WebSearchFailureDiagnostic,
  WebSearchOptions,
  WebSearchResult,
  WebSearchTable,
} from "./web-search-shared.js";
export { extractHtmlDataTables } from "./web-search-html.js";
export { searchWeb } from "./web-search-service.js";
export {
  formatLatestNewsAnswer,
  formatSearchContext,
  formatSearchSources,
} from "./web-search-format.js";
