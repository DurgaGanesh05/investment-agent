/**
 * Task 9 regression tests.
 *
 * Covers:
 *   Part 1 — selectFmpListing() crash-safety on null/missing/unexpected type fields,
 *             non-array candidates, duplicate symbols, and malformed candidate objects.
 *   Part 2 — toPublicCompanyResolution() verification-status accuracy for NVDA-like
 *             provider-only-verified resolutions.
 *   Part 3 — NVIDIA directory fixture — resolves by name and ticker without FMP calls.
 *   Part 4 — metrics.growth / financialDataStatus documented behaviour.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { env } from "../src/config/env.js";
import { AppError } from "../src/utils/appError.js";
import {
  selectIndianApiListing,
  searchIndianApiListings,
} from "../src/services/providers/indianApiDiscoveryProvider.js";
import {
  resolveCompany,
  toPublicCompanyResolution,
} from "../src/services/companyResolution/companyResolutionService.js";
import { calculateFinancialMetrics } from "../src/services/financialMetricsService.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const withMockedIndianApiFetch = async (handler, fn) => {
  const originalFetch = globalThis.fetch;
  const originalKey = env.indianApiApiKey;
  env.indianApiApiKey = "indianapi_test_task9_key";
  globalThis.fetch = async (url) => {
    const parsed = new URL(String(url));
    const endpoint = parsed.pathname.replace(/^\/+/, "");
    const query =
      parsed.searchParams.get("query") ??
      parsed.searchParams.get("name") ??
      "";
    return handler({ endpoint, query, url: parsed });
  };
  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
    env.indianApiApiKey = originalKey;
  }
};

const jsonResponse = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });

// Minimal synthetic financial data sufficient for metric and completeness tests
const syntheticFinancialData = ({
  ticker = "NVDA",
  name = "NVIDIA Corporation",
  providerVerified = true,
  completenessStatus = "COMPLETE",
} = {}) => ({
  company: { name, ticker, exchange: "NASDAQ", currency: "USD" },
  market: { price: 149.3, marketCap: 3598130000000 },
  financials: {
    revenue: 215938000000,
    netIncome: 120067000000,
    eps: 4.93,
    totalAssets: 206803000000,
    totalLiabilities: 49510000000,
    cashAndEquivalents: 10605000000,
    annualPeriods: [
      {
        fiscalDate: "2026-01-25",
        periodType: "Annual",
        revenue: 215938000000,
        netIncome: 120067000000,
        eps: 4.93,
        totalAssets: 206803000000,
        totalLiabilities: 49510000000,
        cashAndEquivalents: 10605000000,
      },
    ],
  },
  periods: { fiscalDate: "2026-01-25", periodType: "Annual" },
  metadata: {
    source: "Custom Test Provider",
    retrievedAt: "2026-11-27T00:00:00.000Z",
    providerIdentity: {
      verified: providerVerified,
      ticker,
      companyName: name,
      provider: "Custom Test Provider",
    },
    completeness: { status: completenessStatus, complete: true, missingFields: [] },
  },
});

// ---------------------------------------------------------------------------
// Part 1 — selectIndianApiListing() & searchIndianApiListings() crash safety
// ---------------------------------------------------------------------------

test("Task9 Part1.1: selectIndianApiListing() with multiple name-matched candidates throws AMBIGUOUS_COMPANY without crashing", () => {
  const candidates = [
    { commonName: "Tata Motors Limited", exchangeCodeNsi: "TATAMOTORS", exchangeCodeBse: "500570", active: null },
    { commonName: "Tata Motors Limited", exchangeCodeNsi: "TATAMTRDVR", exchangeCodeBse: "570001", active: null },
  ];
  assert.throws(
    () => selectIndianApiListing(candidates, "Tata Motors Limited", "name"),
    (err) => err instanceof AppError && err.code === "AMBIGUOUS_COMPANY" && err.candidates.length === 2,
    "Must throw AMBIGUOUS_COMPANY when multiple name-matched candidates exist — not crash"
  );
});

test("Task9 Part1.2: selectIndianApiListing() with single matching candidate returns it", () => {
  const candidates = [
    { commonName: "Reliance Industries Limited", exchangeCodeNsi: "RELIANCE", exchangeCodeBse: "500325" },
  ];
  const result = selectIndianApiListing(candidates, "Reliance Industries", "name");
  assert.ok(result, "Should return the single matching candidate");
  assert.equal(result.exchangeCodeNsi, "RELIANCE");
});

test("Task9 Part1.3: selectIndianApiListing() with non-array candidates throws MALFORMED_PROVIDER_RESPONSE (no crash)", () => {
  for (const bad of [undefined, null, {}, "not-an-array"]) {
    assert.throws(
      () => selectIndianApiListing(bad, "Reliance", "name"),
      (err) => err instanceof AppError && err.code === "MALFORMED_PROVIDER_RESPONSE" && err.statusCode === 502
    );
  }
});

test("Task9 Part1.4: selectIndianApiListing() with malformed candidate objects skips them", () => {
  const candidates = [
    null,
    undefined,
    "string",
    42,
    { commonName: "Reliance Industries Limited", exchangeCodeNsi: "RELIANCE", exchangeCodeBse: "500325" },
  ];
  const result = selectIndianApiListing(candidates, "RELIANCE.NS", "symbol");
  assert.ok(result, "Must return the one valid candidate");
  assert.equal(result.ticker, "RELIANCE.NS");
});

test("Task9 Part1.5: selectIndianApiListing() with duplicate symbol candidates throws AMBIGUOUS_COMPANY", () => {
  const candidates = [
    { commonName: "Reliance Industries Limited", exchangeCodeNsi: "RELIANCE", exchangeCodeBse: "500325" },
    { commonName: "Reliance Industries Limited", exchangeCodeNsi: "RELIANCE", exchangeCodeBse: "500325" },
  ];
  assert.throws(
    () => selectIndianApiListing(candidates, "RELIANCE.NS", "symbol"),
    (err) => err instanceof AppError && err.code === "AMBIGUOUS_COMPANY"
  );
});

test("Task9 Part1.6: selectIndianApiListing() with empty candidates array returns null", () => {
  assert.equal(selectIndianApiListing([], "RELIANCE.NS", "symbol"), null);
  assert.equal(selectIndianApiListing([], "Reliance", "name"), null);
});

test("Task9 Part1.7: searchIndianApiListings() filters malformed entries and handles optional fields safely", async () => {
  await withMockedIndianApiFetch(
    async () =>
      jsonResponse([
        { commonName: "Reliance Industries Limited", exchangeCodeNsi: "RELIANCE", exchangeCodeBse: "500325" },
        { commonName: "Tata Consultancy Services Limited", exchangeCodeNsi: "TCS", exchangeCodeBse: null },
        { commonName: "", exchangeCodeNsi: "EMPTY", exchangeCodeBse: null },
        { commonName: null, exchangeCodeNsi: "NONAME", exchangeCodeBse: null },
      ]),
    async () => {
      const results = await searchIndianApiListings("Reliance");
      assert.equal(results.length, 2);
      assert.ok(results.every((r) => r.commonName));
    }
  );
});

test("Task9 Part1.8: searchIndianApiListings() returns matching provider candidates", async () => {
  await withMockedIndianApiFetch(
    async () =>
      jsonResponse([
        { commonName: "Infosys Limited", exchangeCodeNsi: "INFY", exchangeCodeBse: "500209" },
        { commonName: "Infosys Technologies", exchangeCodeNsi: "INFY2", exchangeCodeBse: null },
      ]),
    async () => {
      const results = await searchIndianApiListings("Infosys");
      assert.equal(results.length, 2);
      const codes = results.map((r) => r.exchangeCodeNsi);
      assert.ok(codes.includes("INFY"));
      assert.ok(codes.includes("INFY2"));
    }
  );
});

// ---------------------------------------------------------------------------
// Part 2 — toPublicCompanyResolution() verification-status semantics
// ---------------------------------------------------------------------------

test("Task9 Part2.1: NVDA-like resolution — providerVerified from resolution is exposed correctly", () => {
  // Simulate the NVDA provider-search resolution (no financialData passed).
  const resolution = {
    status: "UNVERIFIED_DIRECT_TICKER",
    verified: false,
    providerVerified: true,  // set by verifyFmpListing() at resolution time
    resolutionMethod: "provider-search",
    canonicalName: "NVIDIA Corporation",
    ticker: "NVDA",
    listingId: null,
    exchange: "NASDAQ",
    exchangeMic: null,
    currency: "USD",
    shareClass: null,
    securityType: "common_stock",
    matchType: "provider-search",
    matchKeyKind: "ticker",
    matchKey: "NVDA",
    matchProvenance: ["/industry_search"],
    provenance: ["/industry_search"],
    directoryVersion: "phase-2-fixture-2026-11-27",
    verifiedAt: null,
  };

  // Without financialData — providerVerified must still be true from resolution
  const pub = toPublicCompanyResolution(resolution, null);
  assert.equal(pub.verified, false, "directoryVerified flag must be false");
  assert.equal(pub.directoryVerified, false);
  assert.equal(pub.providerVerified, true,
    "providerVerified must be true from resolution.providerVerified even without financialData");
  assert.equal(pub.verificationStatus, "PROVIDER_VERIFIED",
    "verificationStatus must be PROVIDER_VERIFIED when providerVerified is true");
  assert.equal(pub.financialDataStatus, "UNAVAILABLE",
    "financialDataStatus must be UNAVAILABLE when no financialData is passed");
});

test("Task9 Part2.2: NVDA with financialData — financialDataStatus reflects completeness", () => {
  const resolution = {
    status: "UNVERIFIED_DIRECT_TICKER",
    verified: false,
    providerVerified: true,
    resolutionMethod: "provider-search",
    canonicalName: "NVIDIA Corporation",
    ticker: "NVDA",
    listingId: null,
    exchange: "NASDAQ",
    exchangeMic: null,
    currency: "USD",
    shareClass: null,
    securityType: "common_stock",
    matchType: "provider-search",
    matchKeyKind: "ticker",
    matchKey: "NVDA",
    matchProvenance: [],
    provenance: [],
    directoryVersion: "phase-2-fixture-2026-11-27",
    verifiedAt: null,
  };

  const fd = syntheticFinancialData();
  const pub = toPublicCompanyResolution(resolution, fd);

  assert.equal(pub.providerVerified, true,
    "providerVerified must be true — both resolution AND financialData provider agree");
  assert.equal(pub.verificationStatus, "PROVIDER_VERIFIED");
  assert.equal(pub.financialDataStatus, "COMPLETE",
    "financialDataStatus must reflect completeness.status from financialData");
});

test("Task9 Part2.3: Directory-verified resolution (Apple) — DIRECTORY_VERIFIED status", () => {
  const resolution = {
    status: "ACTIVE",
    verified: true,
    providerVerified: undefined, // not set for directory hits — not needed
    resolutionMethod: "directory",
    canonicalName: "Apple Inc.",
    ticker: "AAPL",
    listingId: "listing:aapl:xnas",
    exchange: "NASDAQ",
    exchangeMic: "XNAS",
    currency: "USD",
    shareClass: "Common Stock",
    securityType: "common_stock",
    matchType: "canonical-name",
    matchKeyKind: "token",
    matchKey: "apple",
    matchProvenance: [],
    provenance: [],
    directoryVersion: "phase-2-fixture-2026-11-27",
    verifiedAt: "2026-10-27T00:00:00.000Z",
  };

  const pub = toPublicCompanyResolution(resolution, null);
  assert.equal(pub.directoryVerified, true);
  assert.equal(pub.verificationStatus, "DIRECTORY_VERIFIED");
  assert.equal(pub.financialDataStatus, "UNAVAILABLE");
});

test("Task9 Part2.4: Unverified fallback resolution — UNVERIFIED status with providerVerified:false", () => {
  const resolution = {
    status: "UNVERIFIED_DIRECT_TICKER",
    verified: false,
    providerVerified: undefined, // 402-fallback path: providerVerified not set
    resolutionMethod: "direct-ticker-compatibility",
    canonicalName: null,
    ticker: "ZZZZ",
    listingId: null,
    exchange: null,
    exchangeMic: null,
    currency: null,
    shareClass: null,
    securityType: null,
    matchType: "direct-ticker",
    matchKeyKind: "ticker",
    matchKey: "ZZZZ",
    matchProvenance: [],
    provenance: [],
    directoryVersion: "phase-2-fixture-2026-11-27",
    verifiedAt: null,
  };

  const pub = toPublicCompanyResolution(resolution, null);
  assert.equal(pub.directoryVerified, false);
  assert.equal(pub.providerVerified, false);
  assert.equal(pub.verificationStatus, "UNVERIFIED");
  assert.equal(pub.financialDataStatus, "UNAVAILABLE");
});

// ---------------------------------------------------------------------------
// Part 3 — Unsupported US companies in IndianAPI-only V1
// ---------------------------------------------------------------------------

test("Task9 Part3.1-3.5: Unsupported US company inputs ('NVIDIA', 'NVDA', 'nvda', 'Nvidia', 'NVIDIA Corporation') fail with 422 UNSUPPORTED_MARKET", async () => {
  await withMockedIndianApiFetch(
    async () => jsonResponse([]),
    async () => {
      for (const input of ["NVIDIA", "NVDA", "nvda", "Nvidia", "NVIDIA Corporation"]) {
        await assert.rejects(
          () => resolveCompany(input),
          (err) =>
            err instanceof AppError &&
            err.statusCode === 422 &&
            err.code === "UNSUPPORTED_MARKET" &&
            err.recognizedTicker === "NVDA"
        );
      }
    }
  );
});

test("Task9 Part3.6: toPublicCompanyResolution for directory-verified Indian listing → DIRECTORY_VERIFIED", () => {
  const resolution = {
    status: "ACTIVE",
    verified: true,
    providerVerified: true,
    canonicalName: "Reliance Industries Limited",
    ticker: "RELIANCE.NS",
    exchange: "NSE",
    currency: "INR",
    securityType: "common_stock",
    directoryVersion: "v1-indianapi-only",
  };
  const fd = syntheticFinancialData({ ticker: "RELIANCE.NS", name: "Reliance Industries Limited" });
  const pub = toPublicCompanyResolution(resolution, fd);

  assert.equal(pub.directoryVerified, true);
  assert.equal(pub.verificationStatus, "DIRECTORY_VERIFIED");
  assert.equal(pub.financialDataStatus, "COMPLETE");
  assert.equal(pub.ticker, "RELIANCE.NS");
});

// ---------------------------------------------------------------------------
// Part 4 — metrics.growth / financialDataStatus documented behaviour
// ---------------------------------------------------------------------------

test("Task9 Part4.1: calculateFinancialMetrics — growth lives in metrics.annual, not metrics.growth", () => {
  const fd = syntheticFinancialData();
  const metrics = calculateFinancialMetrics(fd);

  // Legacy flat spread: top-level has the five current-period ratio keys but
  // no 'growth' key. This is intentional legacy-contract behaviour.
  assert.equal(metrics.growth, undefined,
    "metrics.growth must be undefined — growth data is in metrics.annual[*].revenueGrowth etc.");

  // The actual growth data is in the annual array
  assert.ok(Array.isArray(metrics.annual), "metrics.annual must be an array");
  assert.ok(metrics.annual.length > 0, "metrics.annual must have at least one entry for a dataset with annualPeriods");

  // Verify the 'current' sub-object mirrors the flat fields (retired metrics excluded)
  assert.equal(Object.hasOwn(metrics.current, "cashToLiabilityRatio"), false);
  assert.equal(Object.hasOwn(metrics.current, "operatingCashFlowMargin"), false);
  assert.equal(Object.hasOwn(metrics.current, "operatingCashFlowToNetIncome"), false);
  assert.equal(Object.hasOwn(metrics.current, "freeCashFlowToNetIncome"), false);
  assert.deepEqual(metrics.current, {
    netProfitMargin: metrics.netProfitMargin,
    grossProfitMargin: metrics.grossProfitMargin,
    operatingProfitMargin: metrics.operatingProfitMargin,
    returnOnAssets: metrics.returnOnAssets,
    roeEndingEquity: metrics.roeEndingEquity,
    liabilityToAssetRatio: metrics.liabilityToAssetRatio,
    debtToEquityRatio: metrics.debtToEquityRatio,
    currentRatio: metrics.currentRatio,
    workingCapital: metrics.workingCapital,
    peRatio: metrics.peRatio,
  });
});

test("Task9 Part4.2: financialDataStatus UNAVAILABLE when toPublicCompanyResolution called without financialData", () => {
  // Documents the call-site gap: researchController calls toPublicCompanyResolution
  // with only resolution (no financialData), so financialDataStatus is always
  // 'UNAVAILABLE' in the HTTP response even when data was successfully retrieved.
  // The correct fix (pass financialData to toPublicCompanyResolution in the
  // controller) requires a controller-layer change — deferred to a future task
  // to avoid changing the HTTP API response contract here.
  const resolution = {
    status: "ACTIVE",
    verified: true,
    providerVerified: undefined,
    resolutionMethod: "directory",
    canonicalName: "Apple Inc.",
    ticker: "AAPL",
    listingId: "listing:aapl:xnas",
    exchange: "NASDAQ",
    exchangeMic: "XNAS",
    currency: "USD",
    shareClass: "Common Stock",
    securityType: "common_stock",
    matchType: "canonical-name",
    matchKeyKind: "token",
    matchKey: "apple",
    matchProvenance: [],
    provenance: [],
    directoryVersion: "phase-2-fixture-2026-11-27",
    verifiedAt: "2026-10-27T00:00:00.000Z",
  };

  // Call without financialData (mimics current controller behaviour)
  const pubWithout = toPublicCompanyResolution(resolution);
  assert.equal(pubWithout.financialDataStatus, "UNAVAILABLE",
    "Without financialData argument, financialDataStatus must be UNAVAILABLE");

  // Call WITH financialData (correct future behaviour)
  const fd = syntheticFinancialData({ ticker: "AAPL", name: "Apple Inc." });
  const pubWith = toPublicCompanyResolution(resolution, fd);
  assert.equal(pubWith.financialDataStatus, "COMPLETE",
    "With financialData argument, financialDataStatus must reflect actual completeness");
});
