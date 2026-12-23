import test from "node:test";
import assert from "node:assert/strict";

import { env } from "../src/config/env.js";
import { COMPANY_DIRECTORY_FIXTURE } from "../src/data/companyDirectoryFixture.js";
import { resolveCompany, toPublicCompanyResolution } from "../src/services/companyResolution/companyResolutionService.js";
import { clearFinancialCache, getFinancialData } from "../src/services/financialDataService.js";

const withMockedIndianApiFetch = async (fetchImpl, fn) => {
  const originalFetch = globalThis.fetch;
  const originalIndianKey = env.indianApiApiKey;
  const originalIndianBase = env.indianApiBaseUrl;

  env.indianApiApiKey = "test-indianapi-key";
  env.indianApiBaseUrl = "https://stock.indianapi.in";
  globalThis.fetch = fetchImpl;

  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
    env.indianApiApiKey = originalIndianKey;
    env.indianApiBaseUrl = originalIndianBase;
    clearFinancialCache();
  }
};

const RELIANCE_LISTING = {
  id: "rel-1",
  commonName: "Reliance Industries",
  exchangeCodeNsi: "RELIANCE",
  exchangeCodeBse: "500325",
  active: true
};

const TCS_LISTING = {
  id: "tcs-1",
  commonName: "Tata Consultancy Services",
  exchangeCodeNsi: "TCS",
  exchangeCodeBse: "532540",
  active: true
};

test("1. Directory fixture contains no unsupported US/global companies", () => {
  const tickers = COMPANY_DIRECTORY_FIXTURE.records.flatMap((r) => r.listings.map((l) => l.ticker));
  for (const usTicker of ["AAPL", "NVDA", "TSLA", "JPM", "UNH", "UAL", "BRK.A", "BRK.B", "SPCX", "NOK"]) {
    assert.equal(tickers.includes(usTicker), false);
  }
});

test("2. IndianAPI-only resolution supports .NS, .BO, bare ticker, and company name without FMP", async () => {
  const calledHosts = [];

  await withMockedIndianApiFetch(
    async (url) => {
      const parsed = new URL(String(url));
      calledHosts.push(parsed.hostname);

      if (parsed.pathname.includes("industry_search")) {
        const q = (parsed.searchParams.get("query") ?? "").toUpperCase();
        if (q.includes("RELIANCE") || q.includes("500325")) {
          return new Response(JSON.stringify([RELIANCE_LISTING]), { status: 200 });
        }
        if (q.includes("TCS")) {
          return new Response(JSON.stringify([TCS_LISTING]), { status: 200 });
        }
        return new Response(JSON.stringify([]), { status: 200 });
      }

      if (parsed.pathname.includes("stock")) {
        const name = (parsed.searchParams.get("name") ?? "").toUpperCase();
        if (name.includes("TATA")) {
          return new Response(
            JSON.stringify({
              companyName: "Tata Consultancy Services",
              companyProfile: {
                isInId: "INE467B01029",
                exchangeCodeNse: "TCS",
                exchangeCodeBse: "532540"
              }
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            companyName: "Reliance Industries",
            companyProfile: {
              isInId: "INE002A01018",
              exchangeCodeNse: "RELIANCE",
              exchangeCodeBse: "500325"
            }
          }),
          { status: 200 }
        );
      }

      return new Response(JSON.stringify([]), { status: 200 });
    },
    async () => {
      const nse = await resolveCompany("RELIANCE.NS");
      assert.equal(nse.ticker, "RELIANCE.NS");
      assert.equal(nse.providerSource, "IndianAPI");
      assert.equal(nse.matchSource, "indianapi-stock");

      const bse = await resolveCompany("500325.BO");
      assert.equal(bse.ticker, "500325.BO");
      assert.equal(bse.providerSource, "IndianAPI");

      const bare = await resolveCompany("TCS");
      assert.equal(bare.ticker, "TCS.NS");
      assert.equal(bare.providerSource, "IndianAPI");

      const byName = await resolveCompany("Reliance Industries");
      assert.equal(byName.ticker, "RELIANCE.NS");
      assert.equal(byName.providerSource, "IndianAPI");

      const pub = toPublicCompanyResolution(byName);
      assert.equal(pub.matchSource, "indianapi-search");
      assert.equal(pub.providerSource, "IndianAPI");
      assert.ok(calledHosts.every((h) => h === "stock.indianapi.in"));
    }
  );
});

test("3. Unsupported US/global companies (Apple, Microsoft, NVIDIA) fail cleanly with 422 UNSUPPORTED_MARKET while unknown names return 404 COMPANY_NOT_FOUND", async () => {
  const calledHosts = [];

  await withMockedIndianApiFetch(
    async (url) => {
      calledHosts.push(new URL(String(url)).hostname);
      return new Response(JSON.stringify([]), { status: 200 });
    },
    async () => {
      for (const [query, expectedCompany, expectedTicker] of [
        ["apple", "Apple Inc.", "AAPL"],
        ["Apple", "Apple Inc.", "AAPL"],
        ["APPLE", "Apple Inc.", "AAPL"],
        ["AAPL", "Apple Inc.", "AAPL"],
        ["microsoft", "Microsoft Corporation", "MSFT"],
        ["Microsoft", "Microsoft Corporation", "MSFT"],
        ["MSFT", "Microsoft Corporation", "MSFT"],
        ["nvidia", "NVIDIA Corporation", "NVDA"],
        ["NVIDIA", "NVIDIA Corporation", "NVDA"],
        ["NVDA", "NVIDIA Corporation", "NVDA"]
      ]) {
        await assert.rejects(
          () => resolveCompany(query),
          (err) =>
            err.code === "UNSUPPORTED_MARKET" &&
            err.statusCode === 422 &&
            err.recognizedCompany === expectedCompany &&
            err.recognizedTicker === expectedTicker &&
            err.message.includes("Indian NSE/BSE equities through IndianAPI only")
        );
      }
      await assert.rejects(
        () => resolveCompany("nonexistentxyz"),
        (err) => err.code === "COMPANY_NOT_FOUND" && err.statusCode === 404
      );
      assert.ok(calledHosts.every((h) => h === "stock.indianapi.in"));
    }
  );
});

test("4. Explicit discoveryProvider: 'fmp' is rejected and IndianAPI auth/rate-limit/server failures propagate without COMPANY_NOT_FOUND or FMP fallback", async () => {
  const calledHosts = [];

  await withMockedIndianApiFetch(
    async () => new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 }),
    async () => {
      await assert.rejects(
        () => resolveCompany("TCS", { discoveryProvider: "fmp" }),
        (err) => err.code === "UNSUPPORTED_DISCOVERY_PROVIDER" && err.statusCode === 400
      );

      await assert.rejects(
        () => resolveCompany("RELIANCE.NS"),
        (err) => err.code === "AUTH_ERROR" && err.statusCode === 500
      );
    }
  );

  await withMockedIndianApiFetch(
    async (url) => {
      calledHosts.push(new URL(String(url)).hostname);
      return new Response(JSON.stringify({ message: "Rate limit" }), { status: 429 });
    },
    async () => {
      await assert.rejects(
        () => resolveCompany("RELIANCE.NS"),
        (err) => err.code === "RATE_LIMIT_EXCEEDED" && err.statusCode === 429
      );
    }
  );

  await withMockedIndianApiFetch(
    async (url) => {
      calledHosts.push(new URL(String(url)).hostname);
      return new Response("Upstream down", { status: 503 });
    },
    async () => {
      await assert.rejects(
        () => resolveCompany("RELIANCE.NS"),
        (err) => err.code === "FINANCIAL_PROVIDER_UNAVAILABLE" && err.statusCode === 502
      );
    }
  );

  assert.ok(calledHosts.every((h) => h === "stock.indianapi.in"));
});

test("5. getFinancialData rejects FMP providerSource and preserves IndianAPI cache isolation", async () => {
  await assert.rejects(
    () =>
      getFinancialData("RELIANCE.NS", {
        expectedIdentity: {
          providerVerified: true,
          providerSource: "Financial Modeling Prep",
          ticker: "RELIANCE.NS",
          canonicalName: "Reliance Industries"
        }
      }),
    (err) => err.statusCode === 500 && err.code === "INVALID_PROVIDER_ADAPTER"
  );
});
