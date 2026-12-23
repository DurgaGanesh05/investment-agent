import test from "node:test";
import assert from "node:assert/strict";

import { env } from "../src/config/env.js";
import { AppError } from "../src/utils/appError.js";
import { resolveCompany } from "../src/services/companyResolution/companyResolutionService.js";
import { verifyIndianApiListing } from "../src/services/providers/indianApiDiscoveryProvider.js";

const withMockedIndianApiFetch = async (handler, fn) => {
  const originalFetch = globalThis.fetch;
  const originalKey = env.indianApiApiKey;
  env.indianApiApiKey = "indianapi_test_strict_key";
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

const buildCatalogMock = (catalog) => async ({ endpoint, query }) => {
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

test("Strict company-name matching: 'Reliance Industries' does not match 'Reliance Power' or 'Reliance Infrastructure'", async () => {
  const catalog = [
    { commonName: "Reliance Industries Limited", exchangeCodeNsi: "RELIANCE", exchangeCodeBse: "500325" },
    { commonName: "Reliance Power Limited", exchangeCodeNsi: "RPOWER", exchangeCodeBse: "532939" },
    { commonName: "Reliance Infrastructure Limited", exchangeCodeNsi: "RELINFRA", exchangeCodeBse: "500390" }
  ];

  await withMockedIndianApiFetch(buildCatalogMock(catalog), async () => {
    const reliance = await resolveCompany("Reliance Industries");
    assert.equal(reliance.ticker, "RELIANCE.NS");
    assert.equal(reliance.canonicalName, "Reliance Industries Limited");

    // Unrelated query with no matching name fails with 404 COMPANY_NOT_FOUND
    await assert.rejects(
      () => resolveCompany("Reliance Telecom"),
      (err) => err instanceof AppError && err.statusCode === 404 && err.code === "COMPANY_NOT_FOUND"
    );
  });
});

test("Strict company-name matching: Legal suffix equivalence (Limited / Ltd) matches cleanly", async () => {
  const catalog = [
    { commonName: "Infosys Limited", exchangeCodeNsi: "INFY", exchangeCodeBse: "500209" }
  ];

  await withMockedIndianApiFetch(buildCatalogMock(catalog), async () => {
    const byLtd = await resolveCompany("Infosys Ltd");
    assert.equal(byLtd.ticker, "INFY.NS");
    assert.equal(byLtd.canonicalName, "Infosys Limited");

    const byBase = await resolveCompany("Infosys");
    assert.equal(byBase.ticker, "INFY.NS");
  });
});

test("Strict company-name matching: Case and whitespace variations match cleanly", async () => {
  const catalog = [
    { commonName: "Tata Consultancy Services Limited", exchangeCodeNsi: "TCS", exchangeCodeBse: "532540" }
  ];

  await withMockedIndianApiFetch(buildCatalogMock(catalog), async () => {
    for (const variant of ["  tata   consultancy   services ", "TATA CONSULTANCY SERVICES LTD."]) {
      const resolved = await resolveCompany(variant);
      assert.equal(resolved.ticker, "TCS.NS");
    }
  });
});

test("Strict company-name matching: Punctuation differences match cleanly", async () => {
  const catalog = [
    { commonName: "Dr. Reddy Laboratories Limited", exchangeCodeNsi: "DRREDDY", exchangeCodeBse: "500124" }
  ];

  await withMockedIndianApiFetch(buildCatalogMock(catalog), async () => {
    const resolved = await resolveCompany("Dr Reddy Laboratories");
    assert.equal(resolved.ticker, "DRREDDY.NS");
  });
});

test("Strict company-name matching: Ambiguous Indian candidates throw 409 AMBIGUOUS_COMPANY while .NS and .BO resolve unambiguously", async () => {
  const ambiguousCatalog = [
    { commonName: "HDFC Bank Limited", exchangeCodeNsi: "HDFCBANK", exchangeCodeBse: "500180" },
    { commonName: "HDFC Life Insurance Company Limited", exchangeCodeNsi: "HDFCLIFE", exchangeCodeBse: "540777" }
  ];

  await withMockedIndianApiFetch(buildCatalogMock(ambiguousCatalog), async () => {
    await assert.rejects(
      () => resolveCompany("HDFC"),
      (err) => err instanceof AppError && err.code === "AMBIGUOUS_COMPANY" && err.statusCode === 409 && err.candidates.length === 2
    );

    const nse = await resolveCompany("HDFCBANK.NS");
    const bse = await resolveCompany("500180.BO");
    assert.equal(nse.ticker, "HDFCBANK.NS");
    assert.equal(nse.exchangeCodeNse, "HDFCBANK");
    assert.equal(bse.ticker, "500180.BO");
    assert.equal(bse.exchangeCodeBse, "500180");
  });
});

test("Strict company-name matching: verifyIndianApiListing enforces strict name & exchange identity", async () => {
  const candidate = {
    commonName: "Infosys Limited",
    canonicalName: "Infosys Limited",
    ticker: "INFY.NS",
    exchange: "NSE",
    exchangeCodeNsi: "INFY",
    exchangeCodeBse: "500209"
  };

  await withMockedIndianApiFetch(
    async () =>
      jsonResponse({
        companyName: "Infosys Limited",
        industry: "IT Services",
        companyProfile: { exchangeCodeNse: "INFY", exchangeCodeBse: "500209" }
      }),
    async () => {
      const verified = await verifyIndianApiListing(candidate, "INFY.NS");
      assert.equal(verified.providerVerified, true);
      assert.equal(verified.ticker, "INFY.NS");
      assert.equal(verified.exchangeCodeNse, "INFY");
    }
  );

  await withMockedIndianApiFetch(
    async () =>
      jsonResponse({
        companyName: "Unrelated Financial Services Limited",
        industry: "Finance",
        companyProfile: { exchangeCodeNse: "INFY" }
      }),
    async () => {
      await assert.rejects(
        () => verifyIndianApiListing(candidate, "INFY.NS"),
        (err) => err instanceof AppError && err.code === "PROVIDER_IDENTITY_MISMATCH"
      );
    }
  );
});

test("Strict company-name matching: Recognized unsupported US companies fail with 422 UNSUPPORTED_MARKET and unrecognized ones fail with 404 COMPANY_NOT_FOUND", async () => {
  await withMockedIndianApiFetch(buildCatalogMock([]), async () => {
    for (const [unsupported, expectedTicker] of [
      ["Apple", "AAPL"],
      ["Microsoft", "MSFT"],
      ["AAPL", "AAPL"]
    ]) {
      await assert.rejects(
        () => resolveCompany(unsupported),
        (err) =>
          err instanceof AppError &&
          err.statusCode === 422 &&
          err.code === "UNSUPPORTED_MARKET" &&
          err.recognizedTicker === expectedTicker
      );
    }
    await assert.rejects(
      () => resolveCompany("BRK.A"),
      (err) => err instanceof AppError && err.statusCode === 404 && err.code === "COMPANY_NOT_FOUND"
    );
  });
});
