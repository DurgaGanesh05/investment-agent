import { z } from "zod";

const nonEmptyTrimmedString = z.string().trim().min(1);

export const ExternalResearchCompanySchema = z
  .object({
    name: nonEmptyTrimmedString,
    ticker: nonEmptyTrimmedString
  })
  .strict();

export const ExternalResearchSourceTypeSchema = z.enum([
  "official_issuer",
  "official_exchange_nse",
  "official_exchange_bse",
  "regulatory_sec",
  "other"
]);

export const ExternalResearchAnnouncementStatusSchema = z.enum([
  "CONFIRMED",
  "PROPOSED",
  "PENDING_APPROVAL",
  "REPORTED_UNCONFIRMED",
  "SPECULATIVE",
  "UNKNOWN"
]);

export const ExternalResearchResultItemSchema = z
  .object({
    title: nonEmptyTrimmedString,
    url: z.string().trim().url(),
    domain: nonEmptyTrimmedString,
    sourceType: ExternalResearchSourceTypeSchema.optional(),
    announcementStatus: ExternalResearchAnnouncementStatusSchema.optional(),
    content: nonEmptyTrimmedString,
    relevanceScore: z.number().finite().min(0).max(1),
    publishedDate: z.string().datetime().nullable().optional(),
    ageInDays: z.number().int().min(0).nullable().optional(),
    isStale: z.boolean().nullable().optional(),
    // Internal provider-computed deadline; excluded from prompts and API output.
    _freshnessDeadline: z.number().finite().nonnegative().optional()
  })
  .strict()
  .refine(
    (result) => {
      try {
        return result.domain === new URL(result.url).hostname;
      } catch {
        return false;
      }
    },
    { message: "Domain must match the URL hostname.", path: ["domain"] }
  );

export const ExternalResearchMetadataSchema = z
  .object({
    provider: nonEmptyTrimmedString,
    query: z.union([nonEmptyTrimmedString, z.array(nonEmptyTrimmedString).min(1)]),
    retrievedAt: z.string().datetime(),
    responseTimeMs: z.number().finite().min(0),
    requestId: nonEmptyTrimmedString,
    partialFailure: z.boolean().optional()
  })
  .strict();

export const ExternalResearchSchema = z
  .object({
    company: ExternalResearchCompanySchema,
    results: z.array(ExternalResearchResultItemSchema).min(1),
    metadata: ExternalResearchMetadataSchema
  })
  .strict();

export const validateExternalResearch = (data) => {
  return ExternalResearchSchema.parse(data);
};
