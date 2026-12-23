import { z } from "zod";
import { AppError } from "../utils/appError.js";

const nonEmptyTrimmedString = z.string().trim().min(1);
const provenanceUrl = z.string().trim().url();
const normalizeIssuerIdentifier = (value) => value.normalize("NFKC").trim().toUpperCase();
const issuerIdentifier = (pattern, message) => z.string()
  .transform(normalizeIssuerIdentifier)
  .refine((value) => pattern.test(value), { message });
const cikIdentifier = issuerIdentifier(/^\d{10}$/, "CIK must contain exactly 10 digits.");
const leiIdentifier = issuerIdentifier(/^[A-Z0-9]{20}$/, "LEI must contain exactly 20 alphanumeric characters.");
const figiIdentifier = issuerIdentifier(/^[A-Z0-9]{12}$/, "FIGI must contain exactly 12 alphanumeric characters.");

export const CompanyAliasSchema = z.object({
  name: nonEmptyTrimmedString,
  provenance: z.array(provenanceUrl).min(1)
}).strict();

export const CompanyListingSchema = z.object({
  listingId: nonEmptyTrimmedString,
  ticker: z.string().trim().regex(/^[A-Z0-9]{1,10}(?:-[A-Z0-9]{1,10})?(?:\.[A-Z0-9]{1,5})?$/),
  exchange: nonEmptyTrimmedString,
  exchangeMic: z.string().trim().regex(/^[A-Z0-9]{4}$/),
  currency: z.string().trim().regex(/^[A-Z]{3}$/),
  shareClass: nonEmptyTrimmedString.nullable(),
  // Phase 3 must add the remaining instrument taxonomy (preferred, warrant,
  // ETF, and other security types) before broader directory ingestion.
  securityType: z.enum(["common_stock", "depositary_share"]),
  active: z.boolean(),
  primary: z.boolean(),
  aliases: z.array(CompanyAliasSchema),
  provenance: z.array(provenanceUrl).min(1)
}).strict();

export const CompanyDirectoryRecordSchema = z.object({
  companyId: nonEmptyTrimmedString,
  canonicalName: nonEmptyTrimmedString,
  aliases: z.array(CompanyAliasSchema),
  identifiers: z.object({
    cik: cikIdentifier.optional(),
    lei: leiIdentifier.optional(),
    figi: figiIdentifier.optional()
  }).strict().refine(
    (identifiers) => Object.values(identifiers).some(Boolean),
    { message: "At least one issuer identifier is required." }
  ),
  active: z.boolean(),
  listings: z.array(CompanyListingSchema).min(1),
  provenance: z.array(provenanceUrl).min(1),
  verifiedAt: z.string().datetime()
}).strict();

export const CompanyDirectorySchema = z.object({
  directoryVersion: nonEmptyTrimmedString,
  records: z.array(CompanyDirectoryRecordSchema)
}).strict();

const directoryValidationError = (message) =>
  new AppError(`Invalid company directory: ${message}`, 500, "INVALID_COMPANY_DIRECTORY");

const normalizedIdentifier = (value) => value.normalize("NFKC").trim().toLowerCase();

const assertUnique = (values, label) => {
  const seen = new Set();
  for (const value of values) {
    const normalized = normalizedIdentifier(value);
    if (seen.has(normalized)) {
      throw directoryValidationError(`duplicate ${label} "${value}".`);
    }
    seen.add(normalized);
  }
};

const validateDirectoryRelationships = (directory) => {
  const companyIds = new Set();
  const listingIds = new Set();
  const activeListingIdentifiers = new Set();
  const issuerIdentifiers = new Map([
    ["CIK", new Map()],
    ["LEI", new Map()],
    ["FIGI", new Map()]
  ]);

  for (const record of directory.records) {
    if (companyIds.has(record.companyId)) {
      throw directoryValidationError(`duplicate companyId "${record.companyId}".`);
    }
    companyIds.add(record.companyId);

    for (const [identifierType, identifierValue] of Object.entries(record.identifiers)) {
      if (!identifierValue) continue;

      const normalizedValue = normalizeIssuerIdentifier(identifierValue);
      const identifierIndex = issuerIdentifiers.get(identifierType.toUpperCase());
      const previousCompanyId = identifierIndex.get(normalizedValue);
      if (previousCompanyId && previousCompanyId !== record.companyId) {
        throw directoryValidationError(
          `duplicate ${identifierType.toUpperCase()} "${identifierValue}" conflicts between companyId "${previousCompanyId}" and companyId "${record.companyId}".`
        );
      }
      identifierIndex.set(normalizedValue, record.companyId);
    }

    assertUnique(record.aliases.map((alias) => alias.name), `alias for companyId "${record.companyId}"`);

    const recordAliasNames = new Set(record.aliases.map((alias) => normalizedIdentifier(alias.name)));
    let activePrimaryCount = 0;

    for (const listing of record.listings) {
      if (listingIds.has(listing.listingId)) {
        throw directoryValidationError(`duplicate listingId "${listing.listingId}".`);
      }
      listingIds.add(listing.listingId);

      assertUnique(
        listing.aliases.map((alias) => alias.name),
        `listing alias for listingId "${listing.listingId}"`
      );

      for (const alias of listing.aliases) {
        const normalizedAlias = normalizedIdentifier(alias.name);
        if (recordAliasNames.has(normalizedAlias)) {
          throw directoryValidationError(
            `alias "${alias.name}" is duplicated between company and listing scope for companyId "${record.companyId}".`
          );
        }
        recordAliasNames.add(normalizedAlias);
      }

      if (record.active && listing.active && listing.primary) {
        activePrimaryCount += 1;
      }

      if (listing.active) {
        const identifier = `${listing.exchangeMic}:${listing.ticker}`;
        if (activeListingIdentifiers.has(identifier)) {
          throw directoryValidationError(`duplicate active listing identifier "${identifier}".`);
        }
        activeListingIdentifiers.add(identifier);
      }
    }

    if (record.active && activePrimaryCount !== 1) {
      throw directoryValidationError(
        `active companyId "${record.companyId}" must have exactly one active primary listing.`
      );
    }
  }
};

export const validateCompanyDirectory = (directory) => {
  let parsed;
  try {
    parsed = CompanyDirectorySchema.parse(directory);
  } catch (error) {
    const details = error?.issues
      ?.map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
      .join("; ");
    throw directoryValidationError(details || "schema validation failed.");
  }

  validateDirectoryRelationships(parsed);
  return parsed;
};
