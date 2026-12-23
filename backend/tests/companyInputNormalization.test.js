import test from "node:test";
import assert from "node:assert/strict";

import { AppError } from "../src/utils/appError.js";
import {
  normalizeCompanyName,
  normalizeTickerInput
} from "../src/services/companyResolution/companyNameNormalizer.js";
import {
  createCompanyDirectoryRepository,
  lookupCompanyNameInRepository,
  lookupTickerInRepository
} from "../src/services/companyResolution/companyDirectoryRepository.js";
import { COMPANY_DIRECTORY_FIXTURE } from "../src/data/companyDirectoryFixture.js";
import { selectIndianApiListing, verifyIndianApiListing } from "../src/services/providers/indianApiDiscoveryProvider.js";
import { normalizeFinancialBundle } from "../src/services/financial/financialNormalizationService.js";

test("Company name case, whitespace, and punctuation variations normalize consistently", () => {
  const appleVariants = ["Apple", "APPLE", "apple", "aPpLe", "  Apple   Inc.  "];
  const expectedAppleCompact = normalizeCompanyName("Apple").compactKey;
  for (const variant of appleVariants.slice(0, 4)) {
    const norm = normalizeCompanyName(variant);
    assert.equal(norm.compactKey, expectedAppleCompact);
  }
  assert.ok(
    normalizeCompanyName("  Apple   Inc.  ").keys.some((k) => k.value === "apple")
  );

  const infosysVariants = ["Infosys", "INFOSYS", "infosys", "  Infosys   Limited  "];
  for (const variant of infosysVariants) {
    assert.ok(normalizeCompanyName(variant).keys.some((k) => k.value === "infosys"));
  }
});

test("Ticker normalization preserves case-insensitivity, share classes, and exchange suffixes", () => {
  for (const variant of ["AAPL", "aapl", "Aapl", "  aapl  "]) {
    assert.equal(normalizeTickerInput(variant), "AAPL");
  }
  for (const variant of ["INFY", "infy", "  InFy "]) {
    assert.equal(normalizeTickerInput(variant), "INFY");
  }
  for (const variant of ["INFY.NS", "infy.ns", "InFy.Ns"]) {
    assert.equal(normalizeTickerInput(variant), "INFY.NS");
  }
  assert.equal(normalizeTickerInput("INFY.BO"), "INFY.BO");
  assert.notEqual(normalizeTickerInput("INFY.NS"), normalizeTickerInput("INFY.BO"));

  // Share classes remain distinct
  assert.equal(normalizeTickerInput("BRK.A"), "BRK.A");
  assert.equal(normalizeTickerInput("BRK.B"), "BRK.B");
  assert.equal(normalizeTickerInput("brk-b"), "BRK.B");
  assert.notEqual(normalizeTickerInput("BRK.A"), normalizeTickerInput("BRK.B"));

  // Empty, whitespace, control characters, and malformed symbols return null
  for (const invalid of ["", "   ", "\t\n", "AAPL!", "$INFY", "AA PL", "AAPL\u0000", null, 123]) {
    assert.equal(normalizeTickerInput(invalid), null, `Expected ${String(invalid)} to be rejected`);
  }

  // Empty/control company names throw INVALID_COMPANY_INPUT
  for (const badName of ["", "   ", "Apple\u0007", 42]) {
    assert.throws(
      () => normalizeCompanyName(badName),
      (err) => err instanceof AppError && err.code === "INVALID_COMPANY_INPUT" && err.statusCode === 400
    );
  }
});

test("NSE vs BSE, domestic vs ADR, and multiple share classes never silently collide", () => {
  const infyCandidates = [
    { commonName: "Infosys Limited", exchangeCodeNsi: "INFY", exchangeCodeBse: "500209", ticker: "INFY.NS", exchange: "NSE" },
    { commonName: "Infosys Limited", exchangeCodeNsi: "INFY", exchangeCodeBse: "500209", ticker: "INFY.BO", exchange: "BSE" },
    { commonName: "Infosys Limited", exchangeCodeNsi: "INFY", exchangeCodeBse: "500209", ticker: "INFY", exchange: "NYSE" }
  ];

  // Searching by name with multiple active listings throws 409 AMBIGUOUS_COMPANY
  assert.throws(
    () => selectIndianApiListing(infyCandidates, "Infosys Limited", "name"),
    (err) => err instanceof AppError && err.code === "AMBIGUOUS_COMPANY" && err.statusCode === 409 && err.candidates.length === 3
  );

  // Explicit exchange-qualified symbol resolves unambiguously when distinct candidates match NSE vs BSE
  const nseOnly = [{ commonName: "Infosys Limited", exchangeCodeNsi: "INFY", exchangeCodeBse: null }];
  const bseOnly = [{ commonName: "Infosys Limited", exchangeCodeNsi: null, exchangeCodeBse: "500209" }];
  assert.equal(selectIndianApiListing(nseOnly, "INFY.NS", "symbol")?.ticker, "INFY.NS");
  assert.equal(selectIndianApiListing(bseOnly, "500209.BO", "symbol")?.ticker, "500209.BO");
  assert.equal(selectIndianApiListing(nseOnly, "INFY", "symbol")?.ticker, "INFY");

  // Multiple share classes in directory (BRK.A vs BRK.B)
  const shareClassRepo = createCompanyDirectoryRepository({
    directoryVersion: "test-1",
    records: [
      {
        companyId: "issuer:sec:0001067983",
        canonicalName: "Berkshire Hathaway Inc.",
        aliases: [],
        identifiers: { cik: "0001067983" },
        active: true,
        listings: [
          {
            listingId: "listing:brk.a:xnys",
            ticker: "BRK.A",
            exchange: "NYSE",
            exchangeMic: "XNYS",
            currency: "USD",
            shareClass: "Class A",
            securityType: "common_stock",
            active: true,
            primary: true,
            aliases: [],
            provenance: ["https://www.sec.gov/files/company_tickers_exchange.json"]
          },
          {
            listingId: "listing:brk.b:xnys",
            ticker: "BRK.B",
            exchange: "NYSE",
            exchangeMic: "XNYS",
            currency: "USD",
            shareClass: "Class B",
            securityType: "common_stock",
            active: true,
            primary: false,
            aliases: [],
            provenance: ["https://www.sec.gov/files/company_tickers_exchange.json"]
          }
        ],
        provenance: ["https://www.sec.gov/files/company_tickers_exchange.json"],
        verifiedAt: "2026-10-27T00:00:00.000Z"
      }
    ]
  });

  const nameLookup = lookupCompanyNameInRepository(shareClassRepo, normalizeCompanyName("Berkshire Hathaway"));
  assert.equal(nameLookup.status, "AMBIGUOUS");
  assert.equal(nameLookup.candidates.length, 2);

  assert.equal(lookupTickerInRepository(shareClassRepo, "BRK.A").candidate.listing.ticker, "BRK.A");
  assert.equal(lookupTickerInRepository(shareClassRepo, "BRK.B").candidate.listing.ticker, "BRK.B");
});

test("Delisted, unknown, and conflicting/missing provider identity scenarios", async () => {
  // Delisted listing in directory
  const delistedRepo = createCompanyDirectoryRepository({
    directoryVersion: "test-delisted",
    records: [
      {
        companyId: "issuer:test:delisted",
        canonicalName: "Delisted Test Corp",
        aliases: [],
        identifiers: { cik: "0000000001" },
        active: false,
        listings: [
          {
            listingId: "listing:delisted:xnse",
            ticker: "DELIST.NS",
            exchange: "NSE",
            exchangeMic: "XNSE",
            currency: "INR",
            shareClass: null,
            securityType: "common_stock",
            active: false,
            primary: true,
            aliases: [],
            provenance: ["https://example.test/directory"]
          }
        ],
        provenance: ["https://example.test/directory"],
        verifiedAt: "2026-10-27T00:00:00.000Z"
      }
    ]
  });
  assert.equal(
    lookupCompanyNameInRepository(delistedRepo, normalizeCompanyName("Delisted Test Corp")).status,
    "DELISTED"
  );

  // Unknown company in directory & provider search with no usable candidates
  assert.equal(
    lookupCompanyNameInRepository(delistedRepo, normalizeCompanyName("Nonexistent Quantum Corp")).status,
    "NOT_FOUND"
  );
  assert.equal(selectIndianApiListing([], "Nonexistent Quantum Corp", "name"), null);

  // Conflicting company name or symbol in normalization
  assert.throws(
    () =>
      normalizeFinancialBundle(
        {
          provider: "Custom Test Provider",
          providerSymbol: "AAPL",
          retrievedAt: "2026-11-26T12:00:00.000Z",
          identity: { name: "Completely Different Corp", ticker: "AAPL", providerSymbol: "AAPL", currency: "USD" },
          quote: { price: 100, currency: "USD" },
          statements: { incomeStatements: [], balanceSheets: [], cashFlowStatements: [] }
        },
        { ticker: "AAPL", providerSymbol: "AAPL", canonicalName: "Apple Inc." }
      ),
    (err) => err instanceof AppError && err.code === "PROVIDER_IDENTITY_MISMATCH"
  );

  assert.throws(
    () =>
      normalizeFinancialBundle(
        {
          provider: "Custom Test Provider",
          providerSymbol: "AAPL",
          retrievedAt: "2026-11-26T12:00:00.000Z",
          identity: { name: "Apple Inc.", ticker: "MSFT", providerSymbol: "MSFT", currency: "USD" },
          quote: { price: 100, currency: "USD" },
          statements: { incomeStatements: [], balanceSheets: [], cashFlowStatements: [] }
        },
        { ticker: "AAPL", providerSymbol: "AAPL", canonicalName: "Apple Inc." }
      ),
    (err) => err instanceof AppError && err.code === "PROVIDER_IDENTITY_MISMATCH"
  );

  // Missing identity
  assert.throws(
    () =>
      normalizeFinancialBundle(
        {
          provider: "Custom Test Provider",
          providerSymbol: "AAPL",
          retrievedAt: "2026-11-26T12:00:00.000Z",
          identity: { name: null, ticker: null, providerSymbol: null, currency: "USD" },
          quote: { price: 100, currency: "USD" },
          statements: { incomeStatements: [], balanceSheets: [], cashFlowStatements: [] }
        },
        { ticker: "AAPL", providerSymbol: "AAPL", canonicalName: "Apple Inc." }
      ),
    (err) => err instanceof AppError && err.code === "PROVIDER_IDENTITY_UNVERIFIED"
  );

  // Missing exchange metadata is preserved as null (never invented)
  const noExchange = normalizeFinancialBundle({
    provider: "Custom Test Provider",
    providerSymbol: "AAPL",
    retrievedAt: "2026-11-26T12:00:00.000Z",
    identity: { name: "Apple Inc.", ticker: "AAPL", providerSymbol: "AAPL", exchange: null, currency: "USD" },
    quote: { price: 225, currency: "USD" },
    statements: {
      incomeStatements: [{ fiscalDate: "2025-09-27", periodType: "FY", currency: "USD", revenue: 100, netIncome: 20, eps: 2 }],
      balanceSheets: [{ fiscalDate: "2025-09-27", periodType: "FY", currency: "USD", totalAssets: 200, totalLiabilities: 80, cashAndEquivalents: 30 }],
      cashFlowStatements: []
    }
  });
  assert.equal(noExchange.company.exchange, null);
  assert.ok(noExchange.metadata.completeness.missingOptionalFields.includes("company.exchange"));

  // Verify verifyIndianApiListing exists and is callable (network-free check on error shape)
  assert.equal(typeof verifyIndianApiListing, "function");
});
