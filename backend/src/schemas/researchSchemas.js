import { z } from "zod";
import { AppError } from "../utils/appError.js";
import { isNarrativeRejectionCategory, isVerifiedFactRejectionReason, recordFinancialRejection } from "../utils/diagnostics.js";
import { isDirectionalProjectionContext, validateFinancialCandidates, validateEventStatusClaims } from "../utils/researchIntegrity.js";
import { hasUnsupportedGovernanceClaim, iterateNarrativeRejections, readModelNarrative, selectModelNarratives, validateFinancialNarratives } from "../utils/financialNarrativeValidator.js";

const nonEmptyString = z.string().trim().min(1);
const stringListSchema = z.array(nonEmptyString).min(1);

export const FundamentalAssessmentSchema = z
  .object({
    businessQuality: nonEmptyString,
    competitiveAdvantage: nonEmptyString,
    financialHealth: nonEmptyString
  })
  .strict();

export const ResearchNodeSchema = z
  .object({
    overview: nonEmptyString,
    industry: nonEmptyString,
    strengths: stringListSchema,
    risks: stringListSchema
  })
  .strict();

export const FundamentalNodeSchema = z
  .object({
    fundamentalAssessment: FundamentalAssessmentSchema,
    keyCatalysts: stringListSchema,
    keyConcerns: stringListSchema
  })
  .strict();

export const ThesisNodeSchema = z
  .object({
    investmentThesis: nonEmptyString,
    bullCase: nonEmptyString,
    bearCase: nonEmptyString
  })
  .strict();

export const RecommendationNodeSchema = z
  .object({
    recommendation: z.enum(["Invest", "Hold", "Avoid"]),
    confidence: z.number().int().min(0).max(100),
    reasoning: nonEmptyString
  })
  .strict();

// D4 one-call consolidation: the strict union of the four former per-node
// schemas. The single analysis Groq call produces exactly these 13 LLM
// fields (the union has no key collisions), which the workflow merges into
// GraphState under their existing names.
export const CombinedAnalysisSchema = z
  .object({
    ...ResearchNodeSchema.shape,
    ...FundamentalNodeSchema.shape,
    ...ThesisNodeSchema.shape,
    ...RecommendationNodeSchema.shape
  })
  .strict();

export const FinalResearchOutputSchema = z.object({
  company: nonEmptyString,
  ticker: z.string().trim().nullable().optional(),
  financialData: z.unknown().optional(),
  financialMetrics: z.unknown().optional(),
  overview: nonEmptyString,
  industry: nonEmptyString,
  fundamentalAssessment: FundamentalAssessmentSchema,
  strengths: stringListSchema,
  risks: stringListSchema,
  keyCatalysts: stringListSchema,
  keyConcerns: stringListSchema,
  investmentThesis: nonEmptyString,
  bullCase: nonEmptyString,
  bearCase: nonEmptyString,
  recommendation: z.enum(["Invest", "Hold", "Avoid"]),
  confidence: z.number().int().min(0).max(100),
  reasoning: nonEmptyString
});

const findNarrativeField = (fields, narratives, rejection) => {
  const { startIndex, endIndex } = rejection?.span ?? rejection?.candidate ?? {};
  if (!fields || !Number.isSafeInteger(startIndex) || !Number.isSafeInteger(endIndex) || startIndex >= endIndex) {
    return null;
  }

  // The matcher inspects a JSON array of strings. Count the escaped strings
  // and delimiters so that only a span wholly inside one value gets a path.
  let offset = 1;
  for (const [index, narrative] of narratives.entries()) {
    const length = JSON.stringify(narrative).length;
    if (startIndex >= offset + 1 && endIndex <= offset + length - 1) {
      return { path: fields[index].path, start: offset + 1, end: offset + length - 1 };
    }
    offset += length + 1;
  }
  return null;
};

const parseNodeOutput = (schema, data, nodeName) => {
  const reportBoundary = schema === CombinedAnalysisSchema || schema === FinalResearchOutputSchema;
  const result = schema.safeParse(data);
  if (!result.success) {
    const details = reportBoundary ? "invalid report structure" : result.error.issues
      .map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
      .join("; ");
    throw new AppError(
      `AI ${nodeName} failed output schema validation: ${details}`,
      502,
      "SCHEMA_VALIDATION_FAILED"
    );
  }

  return result.data;
};

const validateParsedNodeOutput = (schema, validatedData, nodeName, options) => {
  const reportBoundary = schema === CombinedAnalysisSchema || schema === FinalResearchOutputSchema;
  // These two schemas are mandatory production report boundaries. Generic
  // callers retain their existing semantics and need not provide report fields.
  let integrityData = validatedData;
  let narrativeFields;
  if (reportBoundary) {
    const narrativeResult = validateFinancialNarratives(validatedData, options);
    if (!narrativeResult.valid) {
      const malformed = ["MALFORMED_NARRATIVE", "SCHEMA_INVENTORY_MISMATCH"].includes(narrativeResult.category);
      if (malformed) {
        throw new AppError(`AI ${nodeName} failed narrative schema validation.`, 502, "SCHEMA_VALIDATION_FAILED");
      }
      throw recordFinancialRejection(
        new AppError(`AI ${nodeName} produced unsupported financial claims.`, 502, "UNSUPPORTED_FINANCIAL_CLAIM"),
        {
          validatorSource: "financial_narrative_validator",
          validationCategory: narrativeResult.category,
          fieldPath: narrativeResult.path
        }
      );
    }
    narrativeFields = selectModelNarratives(validatedData).fields;
    integrityData = narrativeFields.map(({ path }) => readModelNarrative(validatedData, path));
  }

  if (options.verifiedFacts && Array.isArray(options.verifiedFacts)) {
    const serializedText = JSON.stringify(integrityData);
    const integrityResult = validateFinancialCandidates(serializedText, options.verifiedFacts);

    if (!integrityResult.valid) {
      const rejection = integrityResult.unsupported[0];
      throw recordFinancialRejection(
        new AppError(`AI ${nodeName} produced unsupported financial claims.`, 502, "UNSUPPORTED_FINANCIAL_CLAIM"),
        {
          validatorSource: "verified_fact_matcher",
          fieldPath: findNarrativeField(narrativeFields, integrityData, rejection)?.path,
          rejectionReason: rejection?.reason
        }
      );
    }
  }

  if (reportBoundary || options.externalResearch) {
    const eventStatusResult = validateEventStatusClaims(integrityData, options.externalResearch);
    if (!eventStatusResult.valid) {
      throw new AppError(
        `AI ${nodeName} produced unsupported event-status claims.`,
        502,
        "UNSUPPORTED_EVENT_STATUS_CLAIM"
      );
    }
  }

  if (reportBoundary && hasUnsupportedGovernanceClaim(integrityData)) {
    throw new AppError(
      `AI ${nodeName} produced unsupported event or governance claims.`,
      502,
      "UNSUPPORTED_EVENT_STATUS_CLAIM"
    );
  }

  return validatedData;
};

export const validateNodeOutput = (schema, data, nodeName, options = {}) =>
  validateParsedNodeOutput(schema, parseNodeOutput(schema, data, nodeName), nodeName, options);

const MAX_REPAIR_SERIALIZED_CHARS = 12000;
const MAX_REPAIR_VERIFIED_FACTS = 1024;
const MAX_REPAIR_REJECTIONS = 32;
const MAX_REPAIR_TARGETS = 3;
const ineligibleRepair = (reason) => ({ eligible: false, reason, targets: [] });

const planFinancialRepair = (draft, verifiedFacts, options) => {
  const selection = selectModelNarratives(draft);
  if (!selection.valid) return ineligibleRepair("narrative_inventory_unavailable");
  if (!Array.isArray(verifiedFacts)) return ineligibleRepair("verified_facts_unavailable");
  if (verifiedFacts.length > MAX_REPAIR_VERIFIED_FACTS) return ineligibleRepair("verified_fact_limit");

  const { fields } = selection;
  const paths = new Set(fields.map(({ path }) => path));
  if (paths.size !== fields.length) return ineligibleRepair("narrative_inventory_unavailable");
  const narratives = fields.map(({ path }) => readModelNarrative(draft, path));
  const serialized = JSON.stringify(narratives);
  if (serialized.length > MAX_REPAIR_SERIALIZED_CHARS) return ineligibleRepair("input_limit");

  const rejections = [];
  for (const { path, category } of iterateNarrativeRejections(draft, fields, options)) {
    if (!paths.has(path) || !isNarrativeRejectionCategory(category) || category === "NARRATIVE_LIMIT_EXCEEDED") {
      return ineligibleRepair("unlocatable_rejection");
    }
    if (rejections.length === MAX_REPAIR_REJECTIONS) return ineligibleRepair("rejection_limit");
    rejections.push({ path, category, source: "financial_narrative_validator" });
  }

  const { unsupported } = validateFinancialCandidates(serialized, verifiedFacts);
  if (rejections.length + unsupported.length > MAX_REPAIR_REJECTIONS) return ineligibleRepair("rejection_limit");
  for (const rejection of unsupported) {
    const field = findNarrativeField(fields, narratives, rejection);
    if (!field || (Object.hasOwn(rejection, "span") && !rejection.span) || !isVerifiedFactRejectionReason(rejection.reason)) {
      return ineligibleRepair("unlocatable_rejection");
    }

    // The matcher's projection lookbehind can include a preceding JSON value.
    // A numeric or trend span is insufficient if its projection context is external.
    if (rejection.reason === "directional_projection_claim" || rejection.reason === "unsupported_historical_direction") {
      const anchor = rejection.candidate?.startIndex;
      if (!Number.isSafeInteger(anchor) || anchor < field.start || anchor >= field.end ||
          (isDirectionalProjectionContext(serialized, anchor) &&
           !isDirectionalProjectionContext(serialized.slice(field.start, field.end), anchor - field.start))) {
        return ineligibleRepair("unlocatable_rejection");
      }
    }
    rejections.push({ path: field.path, category: rejection.reason, source: "verified_fact_matcher" });
  }

  const targets = new Map();
  for (const { path, category, source } of rejections) {
    if (!targets.has(path)) {
      if (targets.size === MAX_REPAIR_TARGETS) return ineligibleRepair("target_limit");
      targets.set(path, { path, narrativeCategories: new Set(), matcherReasons: new Set() });
    }
    const target = targets.get(path);
    (source === "financial_narrative_validator" ? target.narrativeCategories : target.matcherReasons).add(category);
  }
  if (!targets.size) return ineligibleRepair("no_rejections");
  return {
    eligible: true,
    rejectionCount: rejections.length,
    targets: [...targets.values()].map(({ path, narrativeCategories, matcherReasons }) => ({
      path,
      narrativeCategories: [...narrativeCategories],
      matcherReasons: [...matcherReasons]
    }))
  };
};

// Used only inside the initial generation attempt. The draft stays separate
// from the error and is dropped before the existing full regeneration.
export const prepareInitialNodeOutput = (schema, data, nodeName, options = {}, assertActive) => {
  const draft = parseNodeOutput(schema, data, nodeName);
  try {
    validateParsedNodeOutput(schema, draft, nodeName, options);
    return { draft };
  } catch (error) {
    if (schema !== CombinedAnalysisSchema || !(error instanceof AppError) || error.code !== "UNSUPPORTED_FINANCIAL_CLAIM") {
      throw error;
    }

    let repairPlan;
    try {
      assertActive?.();
      repairPlan = planFinancialRepair(draft, options.verifiedFacts, options);
      assertActive?.();
    } catch {
      repairPlan = ineligibleRepair("planning_unavailable");
    }
    return repairPlan.eligible ? { draft, error, repairPlan } : { error, repairPlan };
  }
};

// Proposal-only entry point. Recompute authorization from the parsed snapshot so
// callers cannot supply stale indices or substitute a different draft's plan.
export const proposeFinancialRepairs = (draft, verifiedFacts) => {
  const refuse = () => ({ eligible: false, proposals: [] });
  if (!Array.isArray(verifiedFacts) || verifiedFacts.length > MAX_REPAIR_VERIFIED_FACTS ||
      !selectModelNarratives(draft).valid) return refuse();
  const parsed = CombinedAnalysisSchema.safeParse(draft);
  if (!parsed.success) return refuse();
  const plan = planFinancialRepair(parsed.data, verifiedFacts);
  if (!plan.eligible) return refuse();

  const proposals = [];
  for (const { path, narrativeCategories, matcherReasons } of plan.targets) {
    // Preserve an existing, self-contained qualitative sentence verbatim. Each
    // form has an explicit subject and fits this particular narrative purpose.
    let survivor;
    if (path === "bearCase") survivor = "Weaker demand could constrain operating performance.";
    else if (path === "fundamentalAssessment.businessQuality") survivor = "Service reliability can affect customer retention.";
    else if (/^risks\[\d+\]$/.test(path)) survivor = "Delivery interruptions are an operational risk.";
    else return refuse();

    const value = readModelNarrative(parsed.data, path);
    const before = survivor + " ";
    const after = " " + survivor;
    let assertion;
    if (value.startsWith(before)) assertion = value.slice(before.length);
    else if (value.endsWith(after)) assertion = value.slice(0, -after.length);
    else return refuse();

    // Match the entire second sentence. Never remove an embedded value,
    // qualifier, comparison, or fragment of a conditional statement.
    if (narrativeCategories.length !== 1) return refuse();
    const numeric = narrativeCategories[0] === "FINANCIAL_NUMBER" &&
      /^Revenue was \$[1-9]\d{0,11}\.$/.test(assertion) &&
      matcherReasons.every(reason => ["no_verified_facts_available", "unsupported_numeric_claim"].includes(reason));
    const valuation = narrativeCategories[0] === "UNSUPPORTED_VALUATION_CLASSIFICATION" &&
      assertion === "The stock is undervalued." && matcherReasons.length === 0;
    if (!numeric && !valuation) return refuse();
    proposals.push({ path, replacement: survivor });
  }
  return { eligible: true, proposals };
};
