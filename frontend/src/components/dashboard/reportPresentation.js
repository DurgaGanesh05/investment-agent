import { basisLabel } from "./financial/financialPresentation.js";

export function reportPresentation(report) {
  const { financialData, resolution, recommendation, confidence } = report;
  const { completeness, source } = financialData.metadata;
  const partial = completeness.status === "PARTIAL" || resolution.financialDataStatus === "PARTIAL";
  const exchange = resolution.providerVerified && resolution.ticker === report.ticker &&
    ["NSE", "BSE"].includes(resolution.exchange) ? resolution.exchange : null;
  const period = financialData.periods?.fiscalDate;
  const basis = completeness.reportingBasis;
  return {
    exchange,
    partial,
    source: typeof source === "string" ? source : null,
    period: typeof period === "string" ? period : null,
    basis: typeof basis === "string" ? basisLabel(basis) : null,
    rating: recommendation ?? "Unrated",
    confidence: confidence === null ? "Unavailable" : `${confidence}%`,
    insufficient: recommendation === null && report.ratingAssessment?.status === "INSUFFICIENT_EVIDENCE"
  };
}

export function activeSection(targets, atEnd, focused) {
  // Several short final sections can share the same maximum scroll position.
  if (atEnd) {
    if (targets.includes(focused) && focused.getBoundingClientRect().top >= 0) return focused.id;
    return targets.at(-1).id;
  }
  return targets.findLast(el => el.getBoundingClientRect().top <= 170)?.id ?? targets[0].id;
}
