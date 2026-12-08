export {
  type ExtractionResult,
  type ExtractOptions,
  extractPermissions,
  type SurfaceEvidence,
} from "./extract.js";
export { evaluateRiskFlags } from "./flags.js";
export {
  type AnalyzedItem,
  escapeHtml,
  type ReportContext,
  renderHtmlReport,
  renderJsonReport,
  renderTerminalReport,
  sanitizeText,
} from "./render.js";
