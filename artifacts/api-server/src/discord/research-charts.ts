// Façade graphiques de recherche : ré-exporte l'API publique des modules research-charts-* (voir README).
export type {
  ResearchChartDataContext,
  ResearchChartOutcome,
  ResearchChartSelectionOutcome,
} from "./research-charts-types.js";
export {
  removeResearchChartMeasureQuestion,
  researchChartAnswer,
  researchChartAvailableMeasureQuestion,
  researchChartMeasureCopy,
  researchChartNotice,
} from "./research-charts-copy.js";
export { researchLineAxisTickValues, researchLineLabelIndices } from "./research-charts-render.js";
export {
  buildUserProvidedChart,
  buildUserProvidedLinkChart,
  buildVerifiedResearchChart,
  parseUserChartPoints,
} from "./research-charts-build.js";
export type { UserChartOutcome, UserChartParseResult } from "./research-charts-build.js";
export {
  cancelResearchChartMeasureSelection,
  completeResearchChartMeasureSelection,
} from "./research-charts-selection.js";
