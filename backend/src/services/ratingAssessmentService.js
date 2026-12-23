import { assessFinancialDataCompleteness } from "./financialDataService.js";
import { ExternalResearchSchema } from "../schemas/externalResearchSchemas.js";

export function assessRating({ financialData, valuationAssessment, externalResearch } = {}) {
  const completeness = assessFinancialDataCompleteness(financialData);
  const identity = financialData?.metadata?.providerIdentity;
  const company = financialData?.company;
  const verified = identity?.verified === true && identity.provider === "IndianAPI" &&
    financialData.metadata.source === "IndianAPI" && Boolean(identity.ticker) && identity.ticker === company?.ticker;
  const issuerType = ["BANK", "CORPORATE"].includes(company?.issuerType) ? company.issuerType : "UNKNOWN";
  const research = ExternalResearchSchema.safeParse(externalResearch);
  const sources = research.success && verified && research.data.company.ticker === identity.ticker
    ? research.data.results : [];
  const freshCount = sources.filter(item => item.publishedDate && item.isStale === false).length;
  const staleCount = sources.filter(item => item.isStale === true).length;
  const financialStatus = verified ? completeness.status : "UNAVAILABLE";
  const incompatibleFinancialData = verified && (completeness.alignmentVerificationStatus === "INCOMPATIBLE" ||
    completeness.missingFields.includes("currency.compatibility"));
  const hasValuationObservation = verified && !incompatibleFinancialData &&
    Array.isArray(valuationAssessment?.methods) && valuationAssessment.methods.some(method =>
      method?.method === "PE_RELATIVE" && method.status === "PARTIAL" && method.resultRef === "financialMetrics.current.peRatio");

  return {
    status: "INSUFFICIENT_EVIDENCE",
    rating: null,
    methodology: "V1_E_EVIDENCE_ELIGIBILITY",
    issuerType,
    reasons: [
      ...(!verified ? ["VERIFIED_PRIMARY_IDENTITY_REQUIRED"] : []),
      ...(issuerType === "UNKNOWN" ? ["SECTOR_APPLICABILITY_UNVERIFIED"] : []),
      ...(financialStatus === "INCOMPLETE" ? ["CORE_FINANCIAL_DATA_INCOMPLETE"] : []),
      ...(incompatibleFinancialData ? ["FINANCIAL_INPUTS_INCOMPATIBLE"] : []),
      ...(issuerType === "BANK" ? ["ELIGIBLE_BANK_VALUATION_UNAVAILABLE"] : ["ELIGIBLE_VALUATION_UNAVAILABLE"]),
      "COMPARABLE_VALUATION_BENCHMARK_UNAVAILABLE",
      "NO_VALIDATED_DIRECTIONAL_RATING_METHOD"
    ],
    coverage: {
      financial: {
        status: financialStatus,
        missingFields: completeness.missingFields,
        alignmentStatus: verified ? completeness.alignmentVerificationStatus : "UNVERIFIED"
      },
      externalEvidence: {
        status: sources.length ? "ATTRIBUTED_ONLY" : "UNAVAILABLE",
        sourceCount: sources.length,
        freshCount,
        staleCount,
        unknownFreshnessCount: sources.length - freshCount - staleCount,
        partialAcquisition: sources.length ? research.data.metadata.partialFailure === true : null
      },
      valuation: { status: hasValuationObservation ? "OBSERVATION_ONLY" : "UNAVAILABLE", benchmarkAvailable: false }
    }
  };
}
