import { z } from "zod";

const nullableNonEmptyString = z.string().trim().min(1).nullable();
const nullableFiniteNumber = z.number().finite().nullable();
const nullableIsoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .nullable();
const nullableIsoDateTime = z.string().datetime().nullable();
const nullableHttpUrl = z.string().trim().url().nullable();
const nullableCurrencyCode = z
  .string()
  .trim()
  .regex(/^[A-Z]{3}$/)
  .nullable();

export const FieldUnitSchema = z.enum(["CURRENCY", "CURRENCY_PER_SHARE", "SHARES"]);
export const FieldScaleSchema = z.enum(["FULL", "THOUSANDS", "MILLIONS", "UNKNOWN"]);
export const ScaleVerificationSchema = z.enum(["VERIFIED", "POLICY_VERIFIED", "UNVERIFIED", "MISMATCH"]);
export const CurrencySourceSchema = z.enum([
  "STATEMENT_REPORTED",
  "QUOTE_REPORTED",
  "PROFILE_FALLBACK",
  "EXCHANGE_POLICY",
  "EXPLICIT",
  "MISSING"
]);

export const FieldUnitMetadataSchema = z
  .object({
    unit: FieldUnitSchema,
    currency: nullableCurrencyCode,
    scale: FieldScaleSchema,
    scaleVerification: ScaleVerificationSchema,
    scaleSource: z.string().trim().min(1).nullable(),
    currencySource: CurrencySourceSchema
  })
  .strict()
  .superRefine((meta, ctx) => {
    if (meta.scaleVerification === "VERIFIED" || meta.scaleVerification === "POLICY_VERIFIED") {
      if (meta.scale === "UNKNOWN") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["scale"],
          message: "VERIFIED/POLICY_VERIFIED scaleVerification requires a known scale (not UNKNOWN)."
        });
      }
      if (!meta.scaleSource || !meta.scaleSource.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["scaleSource"],
          message: "VERIFIED/POLICY_VERIFIED scaleVerification requires a non-empty scaleSource."
        });
      }
    }

    if (meta.unit === "SHARES") {
      if (meta.currency !== null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["currency"],
          message: "SHARES metadata must have currency: null."
        });
      }
      if (meta.currencySource !== "MISSING") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["currencySource"],
          message: "SHARES metadata must have currencySource: MISSING."
        });
      }
    } else {
      if (meta.currency !== null && meta.currencySource === "MISSING") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["currencySource"],
          message: "Non-SHARES metadata with a valid currency must not have currencySource: MISSING."
        });
      }
      if (meta.currency === null && meta.currencySource !== "MISSING") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["currencySource"],
          message: "Non-SHARES metadata with currency: null must have currencySource: MISSING."
        });
      }
    }
  });

const fieldMetadataRecordSchema = z.record(z.string(), FieldUnitMetadataSchema).optional();

export const IncomeStatementSchema = z
  .object({
    fiscalDate: nullableIsoDate,
    filingDate: nullableIsoDate,
    acceptedDate: nullableIsoDateTime.optional(),
    periodType: z.enum(["Annual", "Quarterly", "YTD", "Unknown"]),
    // Reporting period boundaries (required for YTD/Quarterly disambiguation)
    reportingPeriodStart: nullableIsoDate,
    reportingPeriodEnd: nullableIsoDate,
    // Financial year of the reporting period (e.g., 2026 for FY26)
    financialYear: z.number().int().min(1980).max(2100).nullable(),
    // Consolidation status: true = consolidated, false = standalone, null = unknown
    consolidated: z.boolean().nullable(),
    sourceUrl: nullableHttpUrl.optional(),
    currency: nullableCurrencyCode,
    revenue: nullableFiniteNumber,
    grossProfit: nullableFiniteNumber,
    operatingIncome: nullableFiniteNumber,
    ebit: nullableFiniteNumber.optional(),
    ebitda: nullableFiniteNumber.optional(),
    depreciationAndAmortization: nullableFiniteNumber.optional(),
    interestExpense: nullableFiniteNumber.optional(),
    interestIncomeBank: nullableFiniteNumber.optional(),
    nonInterestIncomeBank: nullableFiniteNumber.optional(),
    totalInterestExpense: nullableFiniteNumber.optional(),
    netInterestIncome: nullableFiniteNumber.optional(),
    netInterestIncAfterLoanLossProv: nullableFiniteNumber.optional(),
    loanLossProvision: nullableFiniteNumber.optional(),
    nonInterestExpenseBank: nullableFiniteNumber.optional(),
    netIncome: nullableFiniteNumber,
    eps: nullableFiniteNumber,
    dilutedShares: nullableFiniteNumber,
    fieldMetadata: fieldMetadataRecordSchema
  })
  .strict();

export const BalanceSheetSchema = z
  .object({
    fiscalDate: nullableIsoDate,
    filingDate: nullableIsoDate,
    acceptedDate: nullableIsoDateTime.optional(),
    periodType: z.enum(["Annual", "Quarterly", "YTD", "Unknown"]),
    // Reporting period boundaries
    reportingPeriodStart: nullableIsoDate,
    reportingPeriodEnd: nullableIsoDate,
    // Financial year of the reporting period
    financialYear: z.number().int().min(1980).max(2100).nullable(),
    // Consolidation status
    consolidated: z.boolean().nullable(),
    sourceUrl: nullableHttpUrl.optional(),
    currency: nullableCurrencyCode,
    totalAssets: nullableFiniteNumber,
    totalCurrentAssets: nullableFiniteNumber.optional(),
    totalLiabilities: nullableFiniteNumber,
    totalCurrentLiabilities: nullableFiniteNumber.optional(),
    totalShareholderEquity: nullableFiniteNumber,
    cashAndEquivalents: nullableFiniteNumber,
    totalDebt: nullableFiniteNumber,
    balConflict: z.boolean().optional(),
    balConflictReason: z.string().min(1).optional(),
    fieldMetadata: fieldMetadataRecordSchema
  })
  .strict();

export const CashFlowStatementSchema = z
  .object({
    fiscalDate: nullableIsoDate,
    filingDate: nullableIsoDate,
    acceptedDate: nullableIsoDateTime.optional(),
    periodType: z.enum(["Annual", "Quarterly", "YTD", "Unknown"]),
    // Reporting period boundaries
    reportingPeriodStart: nullableIsoDate,
    reportingPeriodEnd: nullableIsoDate,
    // Financial year of the reporting period
    financialYear: z.number().int().min(1980).max(2100).nullable(),
    // Consolidation status
    consolidated: z.boolean().nullable(),
    sourceUrl: nullableHttpUrl.optional(),
    currency: nullableCurrencyCode,
    operatingCashFlow: nullableFiniteNumber,
    capitalExpenditures: nullableFiniteNumber,
    freeCashFlow: nullableFiniteNumber,
    fieldMetadata: fieldMetadataRecordSchema
  })
  .strict();

export const FinancialStatementsSchema = z
  .object({
    incomeStatements: z.array(IncomeStatementSchema),
    balanceSheets: z.array(BalanceSheetSchema),
    cashFlowStatements: z.array(CashFlowStatementSchema)
  })
  .strict();

export const FinancialPeriodsSchema = z
  .object({
    latestFiscalDate: nullableIsoDate,
    selectedFiscalDate: nullableIsoDate.optional(),
    latestFilingDate: nullableIsoDate,
    periodType: z.enum(["Annual", "Quarterly", "YTD", "Unknown"]),
    availableAnnualPeriods: z.number().int().min(0)
  })
  .strict();

export const IssuerTypeSchema = z.enum(["BANK", "CORPORATE", "UNKNOWN"]);

export const NormalizedCompanyIdentitySchema = z
  .object({
    name: z.string().trim().min(1).nullable(),
    ticker: nullableNonEmptyString,
    providerSymbol: nullableNonEmptyString,
    exchange: nullableNonEmptyString,
    exchangeMic: z.string().trim().regex(/^[A-Z0-9]{4}$/).nullable(),
    country: nullableNonEmptyString,
    currency: nullableCurrencyCode,
    securityType: nullableNonEmptyString,
    shareClass: nullableNonEmptyString,
    isin: nullableNonEmptyString,
    industry: nullableNonEmptyString.optional(),
    sector: nullableNonEmptyString.optional(),
    industrySource: nullableNonEmptyString.optional(),
    sectorSource: nullableNonEmptyString.optional(),
    issuerType: IssuerTypeSchema.optional(),
    issuerTypeBasis: nullableNonEmptyString.optional()
  })
  .strict();

export const NormalizedMarketDataSchema = z
  .object({
    price: nullableFiniteNumber,
    previousClose: nullableFiniteNumber,
    marketCap: nullableFiniteNumber,
    sharesOutstanding: nullableFiniteNumber,
    sharesOutstandingAsOf: nullableIsoDate.optional(),
    currency: nullableCurrencyCode,
    priceTimestamp: nullableIsoDateTime,
    isDelayed: z.boolean().nullable(),
    fieldMetadata: fieldMetadataRecordSchema
  })
  .strict();

export const ProviderIdentitySchema = z
  .object({
    verified: z.boolean(),
    provider: z.string().trim().min(1),
    providerSymbol: nullableNonEmptyString,
    companyName: nullableNonEmptyString
  })
  .strict();

export const CompletenessSchema = z
  .object({
    status: z.enum(["COMPLETE", "PARTIAL", "INCOMPLETE"]),
    complete: z.boolean(),
    requiredForAnalysis: z.boolean(),
    consolidationCompatibility: z.enum(["VERIFIED_COMPATIBLE", "UNVERIFIED_UNKNOWN", "INCOMPATIBLE"]).optional(),
    alignmentVerificationStatus: z.enum(["VERIFIED", "UNVERIFIED", "INCOMPATIBLE"]).optional(),
    reportingBasis: z.enum(["CONSOLIDATED", "STANDALONE", "UNKNOWN"]).optional(),
    selectionReason: z
      .enum(["CONSOLIDATED_PAIR_PREFERRED", "STANDALONE_FALLBACK", "UNKNOWN_BASIS_UNVERIFIED"])
      .optional(),
    selectedFiscalDate: nullableIsoDate.optional(),
    missingRequiredFields: z.array(z.string().min(1)),
    missingOptionalFields: z.array(z.string().min(1)),
    calculationGaps: z.array(z.string().min(1))
  })
  .strict();

export const FinancialMetadataSchema = z
  .object({
    provider: z.string().trim().min(1),
    providerSymbol: z.string().trim().min(1),
    retrievedAt: z.string().datetime(),
    providerIdentity: ProviderIdentitySchema,
    completeness: CompletenessSchema
  })
  .strict();

export const NormalizedFinancialDataSchema = z
  .object({
    company: NormalizedCompanyIdentitySchema,
    market: NormalizedMarketDataSchema,
    statements: FinancialStatementsSchema,
    periods: FinancialPeriodsSchema,
    metadata: FinancialMetadataSchema
  })
  .strict();

export const validateNormalizedFinancialData = (data) => {
  return NormalizedFinancialDataSchema.parse(data);
};

// The research projection flattens paired statements and retains a separate
// balance timeline. Validate supplied values without filling missing fields.
const projectedFields = z.object({
  ...IncomeStatementSchema.shape,
  ...BalanceSheetSchema.shape,
  ...CashFlowStatementSchema.shape,
  balConflictReason: BalanceSheetSchema.shape.balConflictReason.nullable()
}).partial();
const projectedDate = z.iso.date().nullable().optional();
const projectedStatement = IncomeStatementSchema.pick({
  acceptedDate: true,
  financialYear: true, consolidated: true, sourceUrl: true
}).partial().extend({
  fiscalDate: z.iso.date(),
  filingDate: projectedDate,
  reportingPeriodStart: projectedDate,
  reportingPeriodEnd: projectedDate,
  periodType: z.literal("Annual").optional(),
  usable: z.boolean().optional()
}).nullable().optional();
const projectedAnnual = projectedFields.extend({
  fiscalDate: z.iso.date(),
  periodType: z.literal("Annual"),
  reportingBasis: CompletenessSchema.shape.reportingBasis,
  alignmentVerificationStatus: CompletenessSchema.shape.alignmentVerificationStatus,
  selectionReason: CompletenessSchema.shape.selectionReason,
  incomeStatement: projectedStatement,
  balanceSheet: projectedStatement,
  cashFlowStatement: projectedStatement
}).refine(row => [row.incomeStatement, row.balanceSheet, row.cashFlowStatement]
  .every(statement => !statement || statement.fiscalDate === row.fiscalDate));

export const ResearchFinancialProjectionSchema = z.object({
  company: NormalizedCompanyIdentitySchema.partial().strip(),
  market: NormalizedMarketDataSchema.partial().strip().optional(),
  financials: projectedFields.extend({
    annualPeriods: z.array(projectedAnnual).optional(),
    balanceSheetAnnualPeriods: z.array(projectedAnnual).optional()
  }),
  periods: FinancialPeriodsSchema.pick({ periodType: true, latestFilingDate: true }).partial().strip().extend({
    fiscalDate: projectedDate,
    latestAvailableFiscalDate: projectedDate
  }).optional(),
  metadata: FinancialMetadataSchema.pick({ retrievedAt: true }).partial().strip().extend({
    source: FinancialMetadataSchema.shape.provider.optional(),
    providerIdentity: ProviderIdentitySchema.partial().strip().extend({ ticker: nullableNonEmptyString.optional() }).optional(),
    completeness: CompletenessSchema.partial().strip().extend({
      normalizedStatus: CompletenessSchema.shape.status.optional(),
      missingFields: CompletenessSchema.shape.missingRequiredFields.optional(),
      coreAnalysisAvailable: z.boolean().optional(),
      historicalGrowthAvailable: z.boolean().optional()
    }).optional()
  })
});
