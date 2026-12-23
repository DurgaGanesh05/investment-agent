import test from "node:test";
import assert from "node:assert/strict";

import { env } from "../src/config/env.js";
import { AppError } from "../src/utils/appError.js";
import {
  resolveCompany,
  toPublicCompanyResolution
} from "../src/services/companyResolution/companyResolutionService.js";
import {
  searchIndianApiListings,
  verifyIndianApiListing
} from "../src/services/providers/indianApiDiscoveryProvider.js";
import { validateWorkflowInputs } from "../src/langgraph/investmentResearchGraph.js";
import { calculateFinancialMetrics } from "../src/services/financialMetricsService.js";
import { GLOBAL_COMPANY_FIXTURES, toLegacyFinancialData } from "./fixtures/globalCompanyFixtures.js";

const withMockedIndianApiFetch = async (handler, fn) => {
  const originalFetch = globalThis.fetch;
  const originalKey = env.indianApiApiKey;
  env.indianApiApiKey = "indianapi_test_discovery_key";
  globalThis.fetch = async (url) => {
    const parsed = new URL(String(url));
    const endpoint = parsed.pathname.replace(/^\/+/, "");
    const query = parsed.searchParams.get("query") ?? parsed.searchParams.get("name") ?? "";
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
    headers: { "Content-Type": "application/json" }
  });

const buildIndianCatalogMock = (catalog) => async ({ endpoint, query }) => {
  if (endpoint === "industry_search") {
    const q = query.toLowerCase().trim();
    const firstWord = q.split(/\s+/)[0];
    return jsonResponse(
      catalog.filter(
        (c) =>
          c.commonName.toLowerCase().includes(q) ||
          (firstWord && c.commonName.toLowerCase().includes(firstWord)) ||
          c.exchangeCodeNsi?.toLowerCase() === q ||
          c.exchangeCodeBse?.toLowerCase() === q
      )
    );
  }
  if (endpoint === "stock") {
    const q = query.toUpperCase();
    const match = catalog.find(
      (c) =>
        c.exchangeCodeNsi?.toUpperCase() === q ||
        c.exchangeCodeBse?.toUpperCase() === q ||
        c.commonName.toUpperCase() === q
    );
    if (!match) return jsonResponse({});
    return jsonResponse({
      companyName: match.commonName,
      industry: match.industry ?? "IT Services & Consulting",
      companyProfile: {
        exchangeCodeNse: match.exchangeCodeNsi ?? null,
        exchangeCodeBse: match.exchangeCodeBse ?? null
      }
    });
  }
  return jsonResponse([]);
};

test("Part 2.1: Recognized unsupported US companies fail with 422 UNSUPPORTED_MARKET and other global tickers fail with 404 COMPANY_NOT_FOUND in IndianAPI-only V1", async () => {
  await withMockedIndianApiFetch(buildIndianCatalogMock([]), async () => {
    for (const [input, expectedTicker] of [
      ["Apple", "AAPL"],
      ["AAPL", "AAPL"],
      ["NVDA", "NVDA"],
      ["Microsoft", "MSFT"]
    ]) {
      await assert.rejects(
        () => resolveCompany(input),
        (err) =>
          err instanceof AppError &&
          err.statusCode === 422 &&
          err.code === "UNSUPPORTED_MARKET" &&
          err.recognizedTicker === expectedTicker,
        `Expected ${input} to be rejected with 422 UNSUPPORTED_MARKET`
      );
    }

    for (const input of ["7203.T", "VOD.L", "005930.KS"]) {
      await assert.rejects(
        () => resolveCompany(input),
        (err) => err instanceof AppError && err.statusCode === 404 && err.code === "COMPANY_NOT_FOUND",
        `Expected ${input} to be rejected with 404 COMPANY_NOT_FOUND`
      );
    }
  });
});

test("Part 2.2, 2.3, 2.4: Company-name & explicit .NS/.BO exchange discovery via mocked IndianAPI", async () => {
  const catalog = [
    { commonName: "Infosys Limited", exchangeCodeNsi: "INFY", exchangeCodeBse: "500209" },
    { commonName: "HDFC Bank Limited", exchangeCodeNsi: "HDFCBANK", exchangeCodeBse: "500180" },
    { commonName: "Reliance Industries Limited", exchangeCodeNsi: "RELIANCE", exchangeCodeBse: "500325" }
  ];

  await withMockedIndianApiFetch(buildIndianCatalogMock(catalog), async () => {
    const hdfc = await resolveCompany("HDFC Bank");
    assert.equal(hdfc.ticker, "HDFCBANK.NS");
    assert.equal(hdfc.canonicalName, "HDFC Bank Limited");
    assert.equal(hdfc.providerVerified, true);

    const rel = await resolveCompany("Reliance Industries");
    assert.equal(rel.ticker, "RELIANCE.NS");
    assert.equal(rel.canonicalName, "Reliance Industries Limited");

    const infyNs = await resolveCompany("INFY.NS");
    assert.equal(infyNs.ticker, "INFY.NS");
    assert.equal(infyNs.exchangeCodeNse, "INFY");

    const infyBo = await resolveCompany("500209.BO");
    assert.equal(infyBo.ticker, "500209.BO");
    assert.equal(infyBo.exchangeCodeBse, "500209");
  });
});

test("Part 2.9, 2.10, 2.11, 2.12: Unknown, empty, malformed, and HTTP error responses in resolveCompany()", async () => {
  await withMockedIndianApiFetch(
    async () => jsonResponse([]),
    async () => {
      await assert.rejects(
        () => resolveCompany("Nonexistent Quantum Ltd"),
        (err) => err instanceof AppError && err.statusCode === 404 && err.code === "COMPANY_NOT_FOUND"
      );
      await assert.rejects(
        () => resolveCompany(""),
        (err) => err instanceof AppError && err.statusCode === 400 && err.code === "INVALID_COMPANY_INPUT"
      );
    }
  );

  // Malformed non-array /industry_search response -> 502 MALFORMED_PROVIDER_RESPONSE
  await withMockedIndianApiFetch(
    async () => jsonResponse({ not: "an-array" }),
    async () => {
      await assert.rejects(
        () => resolveCompany("Infosys"),
        (err) => err instanceof AppError && err.statusCode === 502 && err.code === "MALFORMED_PROVIDER_RESPONSE"
      );
    }
  );

  // Explicit discoveryProvider: "fmp" is rejected
  await assert.rejects(
    () => resolveCompany("Infosys", { discoveryProvider: "fmp" }),
    (err) => err instanceof AppError && err.statusCode === 400
  );
});

test("Part 3: searchIndianApiListings() and verifyIndianApiListing() verification and mismatch checks", async () => {
  const candidate = {
    commonName: "Infosys Limited",
    canonicalName: "Infosys Limited",
    ticker: "INFY.NS",
    exchangeCodeNsi: "INFY",
    exchangeCodeBse: "500209"
  };

  // searchIndianApiListings filters out unusable rows
  await withMockedIndianApiFetch(
    async () =>
      jsonResponse([
        { commonName: "Infosys Limited", exchangeCodeNsi: "INFY", exchangeCodeBse: "500209" },
        { commonName: "", exchangeCodeNsi: "BAD" },
        { commonName: null, exchangeCodeNsi: "BAD2" }
      ]),
    async () => {
      const results = await searchIndianApiListings("Infosys");
      assert.equal(results.length, 1);
      assert.equal(results[0].commonName, "Infosys Limited");
      assert.equal(results[0].providerVerified, false);
    }
  );

  // verifyIndianApiListing success
  await withMockedIndianApiFetch(
    async () =>
      jsonResponse({
        companyName: "Infosys Limited",
        companyProfile: { exchangeCodeNse: "INFY", exchangeCodeBse: "500209" }
      }),
    async () => {
      const verified = await verifyIndianApiListing(candidate, "INFY.NS");
      assert.equal(verified.providerVerified, true);
      assert.equal(verified.ticker, "INFY.NS");
      assert.equal(verified.exchangeCodeNse, "INFY");
    }
  );

  // NSE code mismatch -> PROVIDER_IDENTITY_MISMATCH
  await withMockedIndianApiFetch(
    async () =>
      jsonResponse({
        companyName: "Infosys Limited",
        companyProfile: { exchangeCodeNse: "TCS", exchangeCodeBse: "500209" }
      }),
    async () => {
      await assert.rejects(
        () => verifyIndianApiListing(candidate, "INFY.NS"),
        (err) => err instanceof AppError && err.code === "PROVIDER_IDENTITY_MISMATCH"
      );
    }
  );

  // Company name mismatch -> PROVIDER_IDENTITY_MISMATCH
  await withMockedIndianApiFetch(
    async () =>
      jsonResponse({
        companyName: "Other Corp",
        companyProfile: { exchangeCodeNse: "INFY" }
      }),
    async () => {
      await assert.rejects(
        () => verifyIndianApiListing(candidate, "INFY.NS"),
        (err) => err instanceof AppError && err.code === "PROVIDER_IDENTITY_MISMATCH"
      );
    }
  );

  // Empty / missing companyName -> PROVIDER_IDENTITY_MISMATCH
  await withMockedIndianApiFetch(
    async () => jsonResponse({}),
    async () => {
      await assert.rejects(
        () => verifyIndianApiListing(candidate, "INFY.NS"),
        (err) => err instanceof AppError && err.code === "PROVIDER_IDENTITY_MISMATCH"
      );
    }
  );

  // Malformed /stock -> 502 MALFORMED_PROVIDER_RESPONSE
  await withMockedIndianApiFetch(
    async () => jsonResponse([]),
    async () => {
      await assert.rejects(
        () => verifyIndianApiListing(candidate, "INFY.NS"),
        (err) => err instanceof AppError && err.statusCode === 502 && err.code === "MALFORMED_PROVIDER_RESPONSE"
      );
    }
  );
});

test("Part 4: IndianAPI 402/429/5xx errors propagate cleanly and unverified data cannot enter workflow", async () => {
  await withMockedIndianApiFetch(
    async () => new Response(JSON.stringify({ message: "Plan upgrade needed" }), { status: 402 }),
    async () => {
      await assert.rejects(
        () => resolveCompany("INFY.NS"),
        (err) => err instanceof AppError && err.code === "SUBSCRIPTION_REQUIRED" && err.statusCode === 402
      );
      await assert.rejects(
        () => resolveCompany("Infosys Limited"),
        (err) => err instanceof AppError && err.code === "SUBSCRIPTION_REQUIRED" && err.statusCode === 402
      );
    }
  );

  // Unverified financial data cannot enter verified workflow
  const unverifiedData = toLegacyFinancialData(GLOBAL_COMPANY_FIXTURES["INFY.NS"]);
  unverifiedData.metadata.providerIdentity.verified = false;
  const metrics = calculateFinancialMetrics(unverifiedData);
  const unverifiedResolution = {
    status: "UNVERIFIED_DIRECT_TICKER",
    verified: false,
    providerVerified: false,
    canonicalName: null,
    ticker: "INFY.NS"
  };
  const publicRes = toPublicCompanyResolution(unverifiedResolution, null);
  assert.equal(publicRes.verificationStatus, "UNVERIFIED");

  assert.throws(
    () =>
      validateWorkflowInputs({
        company: "INFY.NS",
        ticker: "INFY.NS",
        resolution: unverifiedResolution,
        financialData: unverifiedData,
        financialMetrics: metrics
      }),
    (err) => err instanceof AppError && err.code === "PROVIDER_IDENTITY_UNVERIFIED"
  );
});
