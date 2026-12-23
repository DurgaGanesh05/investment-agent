import test from "node:test";
import assert from "node:assert/strict";

import { env } from "../src/config/env.js";
import { resolveCompany, toPublicCompanyResolution } from "../src/services/companyResolution/companyResolutionService.js";
import { clearFinancialCache, getFinancialData } from "../src/services/financialDataService.js";

const buildRelianceSearch = () => [
  {
    id: "S0003018",
    commonName: "Reliance Industries",
    stockType: "Equity",
    exchangeCodeBse: "500325",
    exchangeCodeNsi: "RELIANCE",
    bseRic: "RELI.BO",
    nseRic: "RELI.NS"
  },
  {
    id: "S0003264",
    commonName: "Reliance Power",
    stockType: "Equity",
    exchangeCodeBse: "532939",
    exchangeCodeNsi: "RPOWER",
    bseRic: "RPOL.BO",
    nseRic: "RPOL.NS"
  }
];

const buildHdfcSearch = () => [
  {
    id: "INE040A01034",
    commonName: "HDFC Bank",
    stockType: "Stock",
    exchangeCodeBse: "500180",
    exchangeCodeNsi: "HDFCBANK",
    bseRic: "500180.BO",
    nseRic: "HDFCBANK.NS"
  },
  {
    id: "INF179KC1973",
    commonName: "HDFC BSE SENSEX ETF",
    stockType: "Stock",
    exchangeCodeBse: "539517",
    exchangeCodeNsi: "HDFCSENSEX",
    bseRic: "539517.BO",
    nseRic: "HDFCSENSEX.NS"
  }
];

const buildRelianceStock = () => ({
  companyName: "Reliance Industries",
  companyProfile: {
    isInId: "INE002A01018",
    exchangeCodeBse: "500325",
    exchangeCodeNse: "RELIANCE"
  },
  currentPrice: { BSE: "1341.00", NSE: "1341.60" },
  stockDetailsReusableData: { close: "1334.85", marketCap: "1814713.45" },
  financials: [
    {
      FiscalYear: "2026",
      EndDate: "2026-03-31",
      Type: "Annual",
      StatementDate: "2021-03-31",
      stockFinancialMap: {
        INC: [
          { key: "TotalRevenue", value: "1075675.00" },
          { key: "NetIncome", value: "80775.00" },
          { key: "DilutedEPSExcludingExtraOrdItems", value: "59.69" }
        ],
        BAL: [
          { key: "TotalAssets", value: "2178140.00" },
          { key: "TotalLiabilities", value: "1200000.00" },
          { key: "CashandShortTermInvestments", value: "180000.00" }
        ],
        CAS: []
      }
    }
  ]
});

const withMockedEnvAndFetch = async (mockFetch, fn) => {
  const originalFetch = globalThis.fetch;
  const originalIndianKey = env.indianApiApiKey;
  const originalIndianBase = env.indianApiBaseUrl;

  env.indianApiApiKey = "mock-indian-key";
  env.indianApiBaseUrl = "https://stock.indianapi.in";
  globalThis.fetch = mockFetch;

  try {
    await fn();
  } finally {
    globalThis.fetch = originalFetch;
    env.indianApiApiKey = originalIndianKey;
    env.indianApiBaseUrl = originalIndianBase;
  }
};

test("1 & 2. Explicit .NS and .BO ticker inputs resolve through IndianAPI and retain requested exchange", async () => {
  const calledHosts = [];
  await withMockedEnvAndFetch(
    async (url) => {
      const parsed = new URL(String(url));
      calledHosts.push(parsed.hostname);
      if (parsed.pathname === "/industry_search") {
        return new Response(JSON.stringify(buildRelianceSearch()), { status: 200 });
      }
      if (parsed.pathname === "/stock") {
        return new Response(JSON.stringify(buildRelianceStock()), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    },
    async () => {
      const nse = await resolveCompany("RELIANCE.NS");
      assert.equal(nse.ticker, "RELIANCE.NS");
      assert.equal(nse.providerSource, "IndianAPI");
      assert.equal(nse.providerVerified, true);
      assert.equal(nse.isin, "INE002A01018");
      assert.equal(nse.exchange, "NSE");
      assert.equal(nse.currency, null);
      assert.equal(toPublicCompanyResolution(nse).matchSource, "indianapi-stock");

      const bse = await resolveCompany("500325.BO");
      assert.equal(bse.ticker, "500325.BO");
      assert.equal(bse.providerSource, "IndianAPI");
      assert.equal(bse.providerVerified, true);
      assert.ok(calledHosts.every((h) => h === "stock.indianapi.in"));
    }
  );
});

test("3 & 4 & 5. IndianAPI name resolution prefers NSE, falls back to BSE when NSE absent, and fails safely when neither exists", async () => {
  // 3. Both NSE and BSE available -> prefers .NS
  await withMockedEnvAndFetch(
    async (url) => {
      const parsed = new URL(String(url));
      if (parsed.pathname === "/industry_search") {
        return new Response(JSON.stringify(buildHdfcSearch()), { status: 200 });
      }
      if (parsed.pathname === "/stock") {
        return new Response(
          JSON.stringify({
            companyName: "HDFC Bank",
            companyProfile: { isInId: "INE040A01034", exchangeCodeNse: "HDFCBANK", exchangeCodeBse: "500180" }
          }),
          { status: 200 }
        );
      }
      return new Response("[]", { status: 200 });
    },
    async () => {
      const res = await resolveCompany("HDFC Bank", { discoveryProvider: "indianapi" });
      assert.equal(res.ticker, "HDFCBANK.NS");
      assert.equal(res.providerSource, "IndianAPI");
      assert.equal(res.providerVerified, true);
      assert.equal(res.isin, "INE040A01034");
    }
  );

  // 4. Only BSE verified -> uses <CODE>.BO
  await withMockedEnvAndFetch(
    async (url) => {
      const parsed = new URL(String(url));
      if (parsed.pathname === "/industry_search") {
        return new Response(
          JSON.stringify([{ id: "X1", commonName: "BSE Only Corp", exchangeCodeBse: "599999", exchangeCodeNsi: null }]),
          { status: 200 }
        );
      }
      if (parsed.pathname === "/stock") {
        return new Response(
          JSON.stringify({
            companyName: "BSE Only Corp",
            companyProfile: { exchangeCodeBse: "599999", exchangeCodeNse: null }
          }),
          { status: 200 }
        );
      }
      return new Response("[]", { status: 200 });
    },
    async () => {
      const res = await resolveCompany("BSE Only Corp", { discoveryProvider: "indianapi" });
      assert.equal(res.ticker, "599999.BO");
      assert.equal(res.providerSource, "IndianAPI");
    }
  );

  // 5. Neither NSE nor BSE verified -> 502 PROVIDER_IDENTITY_UNVERIFIED
  await withMockedEnvAndFetch(
    async (url) => {
      const parsed = new URL(String(url));
      if (parsed.pathname === "/industry_search") {
        return new Response(
          JSON.stringify([{ id: "X2", commonName: "Unlisted Symbol Corp", exchangeCodeBse: null, exchangeCodeNsi: null }]),
          { status: 200 }
        );
      }
      if (parsed.pathname === "/stock") {
        return new Response(
          JSON.stringify({ companyName: "Unlisted Symbol Corp", companyProfile: {} }),
          { status: 200 }
        );
      }
      return new Response("[]", { status: 200 });
    },
    async () => {
      await assert.rejects(
        () => resolveCompany("Unlisted Symbol Corp", { discoveryProvider: "indianapi" }),
        (err) => err.statusCode === 502 && err.code === "PROVIDER_IDENTITY_UNVERIFIED"
      );
    }
  );
});

test("6 & 7. Bare Indian tickers resolve only on exact exchange-code match, while ambiguous names and arbitrary uppercase names do not", async () => {
  await withMockedEnvAndFetch(
    async (url) => {
      const parsed = new URL(String(url));
      const q = parsed.searchParams.get("query") || parsed.searchParams.get("name") || "";
      if (parsed.pathname === "/industry_search") {
        if (q.toUpperCase().includes("RELIANCE")) {
          return new Response(JSON.stringify(buildRelianceSearch()), { status: 200 });
        }
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (parsed.pathname === "/stock") {
        return new Response(JSON.stringify(buildRelianceStock()), { status: 200 });
      }
      return new Response("[]", { status: 200 });
    },
    async () => {
      // Exact bare NSE ticker RELIANCE
      const bare = await resolveCompany("RELIANCE", { discoveryProvider: "indianapi" });
      assert.equal(bare.ticker, "RELIANCE.NS");
      assert.equal(bare.providerSource, "IndianAPI");
      assert.equal(bare.providerVerified, true);

      // Arbitrary uppercase company name NOT in IndianAPI exchange codes -> 404 COMPANY_NOT_FOUND
      await assert.rejects(
        () => resolveCompany("TOYOTA", { discoveryProvider: "indianapi" }),
        (err) => err.statusCode === 404 && err.code === "COMPANY_NOT_FOUND"
      );

      // Short name "Reliance" -> 409 AMBIGUOUS_COMPANY
      await assert.rejects(
        () => resolveCompany("Reliance", { discoveryProvider: "indianapi" }),
        (err) => err.statusCode === 409 && err.code === "AMBIGUOUS_COMPANY"
      );
    }
  );
});

test("8. IndianAPI 402, 429, not-found, and identity errors never trigger FMP fallback", async () => {
  let fmpCalled = false;

  for (const status of [402, 429]) {
    await withMockedEnvAndFetch(
      async (url) => {
        if (String(url).includes("financialmodelingprep.com")) {
          fmpCalled = true;
        }
        return new Response(JSON.stringify({ message: "Blocked" }), { status });
      },
      async () => {
        await assert.rejects(
          () => resolveCompany("RELIANCE.NS"),
          (err) => err.statusCode === status
        );
      }
    );
  }

  // Not found on IndianAPI must throw COMPANY_NOT_FOUND without calling FMP
  await withMockedEnvAndFetch(
    async (url) => {
      if (String(url).includes("financialmodelingprep.com")) {
        fmpCalled = true;
      }
      return new Response(JSON.stringify([]), { status: 200 });
    },
    async () => {
      await assert.rejects(
        () => resolveCompany("UNKNOWN.BO"),
        (err) => err.statusCode === 404 && err.code === "COMPANY_NOT_FOUND"
      );
    }
  );

  // Identity mismatch on /stock must throw PROVIDER_IDENTITY_MISMATCH without calling FMP
  await withMockedEnvAndFetch(
    async (url) => {
      const urlStr = String(url);
      if (urlStr.includes("financialmodelingprep.com")) {
        fmpCalled = true;
      }
      if (urlStr.includes("/industry_search")) {
        return new Response(JSON.stringify(buildRelianceSearch()), { status: 200 });
      }
      return new Response(
        JSON.stringify({ companyName: "Wrong Corp", companyProfile: { exchangeCodeNse: "WRONG" } }),
        { status: 200 }
      );
    },
    async () => {
      await assert.rejects(
        () => resolveCompany("RELIANCE.NS"),
        (err) => err.statusCode === 502 && err.code === "PROVIDER_IDENTITY_MISMATCH"
      );
    }
  );

  assert.equal(fmpCalled, false);
});

test("9 & 10 & 11. Unsupported US companies fail with 422 UNSUPPORTED_MARKET, explicit FMP discovery is rejected, and unsupported discoveryProvider fails cleanly", async () => {
  await withMockedEnvAndFetch(
    async (url) => {
      const parsed = new URL(String(url));
      if (parsed.pathname === "/industry_search") {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${String(url)}`);
    },
    async () => {
      // 9. Recognized unsupported US company fails with 422 UNSUPPORTED_MARKET
      await assert.rejects(
        () => resolveCompany("Apple"),
        (err) => err.statusCode === 422 && err.code === "UNSUPPORTED_MARKET" && err.recognizedTicker === "AAPL"
      );

      // 10. Explicit FMP discovery is rejected
      await assert.rejects(
        () => resolveCompany("Reliance Industries", { discoveryProvider: "fmp" }),
        (err) => err.statusCode === 400 && err.code === "UNSUPPORTED_DISCOVERY_PROVIDER"
      );

      // 11. Unsupported discoveryProvider throws 400 UNSUPPORTED_DISCOVERY_PROVIDER
      await assert.rejects(
        () => resolveCompany("Reliance Industries", { discoveryProvider: "yahoo" }),
        (err) => err.statusCode === 400 && err.code === "UNSUPPORTED_DISCOVERY_PROVIDER"
      );
    }
  );
});

test("12. End-to-end IndianAPI-resolved company passed to getFinancialData() selects IndianAPI adapter and never calls FMP", async () => {
  clearFinancialCache();
  const calledHosts = [];

  await withMockedEnvAndFetch(
    async (url) => {
      const parsed = new URL(String(url));
      calledHosts.push(parsed.hostname);
      if (parsed.pathname === "/industry_search") {
        return new Response(JSON.stringify(buildRelianceSearch()), { status: 200 });
      }
      if (parsed.pathname === "/stock") {
        return new Response(JSON.stringify(buildRelianceStock()), { status: 200 });
      }
      throw new Error(`Unexpected host/path: ${url}`);
    },
    async () => {
      const resolution = await resolveCompany("Reliance Industries", { discoveryProvider: "indianapi" });
      const data = await getFinancialData(resolution.ticker, { expectedIdentity: resolution });

      assert.equal(resolution.ticker, "RELIANCE.NS");
      assert.equal(resolution.providerSource, "IndianAPI");
      assert.equal(data.metadata.source, "IndianAPI");
      assert.equal(data.market.price, 1341.6);
      assert.ok(calledHosts.every((h) => h === "stock.indianapi.in"));
      assert.equal(calledHosts.includes("financialmodelingprep.com"), false);
    }
  );
});

test("13. Step 2 bare-ticker and ambiguity contract: RELIANCE, reliance, Reliance Industries, RELIANCE.NS, 500325.BO, tata, adani, global, unknown, and provider errors", async () => {
  const TATA_SEARCH = [
    { id: "tcs", commonName: "Tata Consultancy Services", exchangeCodeNsi: "TCS", exchangeCodeBse: "532540", active: true },
    { id: "tatamotors", commonName: "Tata Motors", exchangeCodeNsi: "TATAMOTORS", exchangeCodeBse: "500570", active: true }
  ];
  const ADANI_SEARCH = [
    { id: "adanient", commonName: "Adani Enterprises", exchangeCodeNsi: "ADANIENT", exchangeCodeBse: "512599", active: true },
    { id: "adaniports", commonName: "Adani Ports and Special Economic Zone", exchangeCodeNsi: "ADANIPORTS", exchangeCodeBse: "532921", active: true }
  ];

  await withMockedEnvAndFetch(
    async (url) => {
      const parsed = new URL(String(url));
      const q = (parsed.searchParams.get("query") || parsed.searchParams.get("name") || "").toUpperCase();
      if (parsed.pathname === "/industry_search") {
        if (q.includes("RELIANCE") || q.includes("500325")) {
          return new Response(JSON.stringify(buildRelianceSearch()), { status: 200 });
        }
        if (q.includes("TATA")) {
          return new Response(JSON.stringify(TATA_SEARCH), { status: 200 });
        }
        if (q.includes("ADANI")) {
          return new Response(JSON.stringify(ADANI_SEARCH), { status: 200 });
        }
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (parsed.pathname === "/stock") {
        return new Response(JSON.stringify(buildRelianceStock()), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${String(url)}`);
    },
    async () => {
      // 1. Exact uppercase bare ticker RELIANCE -> resolves via exact NSE match
      const bare = await resolveCompany("RELIANCE");
      assert.equal(bare.ticker, "RELIANCE.NS");
      assert.equal(bare.providerVerified, true);

      // 2. Lowercase "reliance" -> 409 AMBIGUOUS_COMPANY when multiple candidates exist
      await assert.rejects(
        () => resolveCompany("reliance"),
        (err) => err.statusCode === 409 && err.code === "AMBIGUOUS_COMPANY"
      );

      // 3. Exact company name "Reliance Industries" -> resolves to RELIANCE.NS
      const exactName = await resolveCompany("Reliance Industries");
      assert.equal(exactName.ticker, "RELIANCE.NS");

      // 4. Exchange-qualified RELIANCE.NS -> resolves to RELIANCE.NS
      const nse = await resolveCompany("RELIANCE.NS");
      assert.equal(nse.ticker, "RELIANCE.NS");

      // 5. Exchange-qualified 500325.BO -> resolves to 500325.BO
      const bse = await resolveCompany("500325.BO");
      assert.equal(bse.ticker, "500325.BO");

      // 6. Genuine ambiguous names "tata" and "adani" -> 409 AMBIGUOUS_COMPANY
      for (const ambiguous of ["tata", "adani"]) {
        await assert.rejects(
          () => resolveCompany(ambiguous),
          (err) => err.statusCode === 409 && err.code === "AMBIGUOUS_COMPANY"
        );
      }

      // 7. Step 1 global companies -> 422 UNSUPPORTED_MARKET
      for (const [globalInput, expectedTicker] of [
        ["apple", "AAPL"],
        ["microsoft", "MSFT"],
        ["nvidia", "NVDA"]
      ]) {
        await assert.rejects(
          () => resolveCompany(globalInput),
          (err) => err.statusCode === 422 && err.code === "UNSUPPORTED_MARKET" && err.recognizedTicker === expectedTicker
        );
      }

      // 8. Unknown company -> 404 COMPANY_NOT_FOUND
      await assert.rejects(
        () => resolveCompany("nonexistentxyz"),
        (err) => err.statusCode === 404 && err.code === "COMPANY_NOT_FOUND"
      );
    }
  );

  // 9. IndianAPI provider errors retain original error behaviour
  await withMockedEnvAndFetch(
    async () => new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 }),
    async () => {
      await assert.rejects(
        () => resolveCompany("RELIANCE"),
        (err) => err.statusCode === 500 && err.code === "AUTH_ERROR"
      );
    }
  );
});

test("F-22 qualified HDFC inputs query base exchange code and verify the selected stock exactly once", async () => {
  const calls = [];
  await withMockedEnvAndFetch(async url => {
    const parsed = new URL(String(url));
    const query = parsed.searchParams.get("query") ?? parsed.searchParams.get("name");
    calls.push([parsed.pathname, query]);
    if (parsed.pathname === "/industry_search") return new Response(JSON.stringify(buildHdfcSearch()), { status: 200 });
    return new Response(JSON.stringify({ companyName: "HDFC Bank", companyProfile: { exchangeCodeNse: "HDFCBANK", exchangeCodeBse: "500180" } }), { status: 200 });
  }, async () => {
    const nse = await resolveCompany(" hdfcbank.ns ");
    assert.equal(nse.ticker, "HDFCBANK.NS");
    assert.equal(nse.exchange, "NSE");
    assert.deepEqual(calls.splice(0), [["/stock", "HDFCBANK"]]);
    const bse = await resolveCompany("500180.bo");
    assert.equal(bse.ticker, "500180.BO");
    assert.equal(bse.exchange, "BSE");
    assert.deepEqual(calls.splice(0), [["/industry_search", "500180"], ["/stock", "HDFC Bank"]]);
  });
});

test("F-22 ambiguous unqualified exchange symbols are rejected without stock verification", async () => {
  let stockCalls = 0;
  const candidates = [
    { commonName: "First Example", exchangeCodeNsi: "SAME", exchangeCodeBse: "111111" },
    { commonName: "Second Example", exchangeCodeNsi: "OTHER", exchangeCodeBse: "SAME" }
  ];
  await withMockedEnvAndFetch(async url => {
    const parsed = new URL(String(url));
    if (parsed.pathname === "/industry_search") return new Response(JSON.stringify(candidates), { status: 200 });
    stockCalls++;
    return new Response("{}", { status: 200 });
  }, async () => {
    for (const input of ["SAME", "same"]) {
      await assert.rejects(resolveCompany(input), error => error.code === "AMBIGUOUS_COMPANY" && error.candidates.length === 2);
    }
    assert.equal(stockCalls, 0);
  });
});

test("F-22I direct NSE lookup rejects malformed identity and mismatched or BSE-only codes without discovery", async () => {
  const badPayloads = [
    [], {}, { companyName: "", companyProfile: { exchangeCodeNse: "HDFCBANK" } },
    { companyName: "123", companyProfile: { exchangeCodeNse: "HDFCBANK" } },
    { companyName: "HDFC Bank", companyProfile: {} },
    { companyName: "HDFC Bank", companyProfile: { exchangeCodeNse: "WRONG" } },
    { companyName: "HDFC Bank", companyProfile: { exchangeCodeBse: "500180" } },
    { companyName: "Wrong Issuer", companyProfile: { exchangeCodeNse: "OTHER" } }
  ];
  for (const payload of badPayloads) {
    let count = 0;
    await withMockedEnvAndFetch(async url => {
      const parsed = new URL(String(url));
      assert.equal(parsed.pathname, "/stock");
      assert.equal(parsed.searchParams.get("name"), "HDFCBANK");
      count++;
      return new Response(JSON.stringify(payload), { status: 200 });
    }, async () => {
      await assert.rejects(resolveCompany("HDFCBANK.NS"), error =>
        error.code === "PROVIDER_IDENTITY_MISMATCH" || error.code === "MALFORMED_PROVIDER_RESPONSE");
      assert.equal(count, 1);
    });
  }
});

test("F-22I direct NSE rate limit propagates and cannot invoke discovery", async () => {
  let calls = 0;
  await withMockedEnvAndFetch(async url => {
    assert.equal(new URL(String(url)).pathname, "/stock");
    calls++;
    return new Response(JSON.stringify({ message: "rate limited" }), { status: 429 });
  }, async () => {
    await assert.rejects(resolveCompany("HDFCBANK.NS"), { code: "RATE_LIMIT_EXCEEDED", statusCode: 429 });
    assert.equal(calls, 1);
  });
});

test("F-22I direct NSE timeout keeps existing bounded retry and timeout classification", async () => {
  let calls = 0;
  await withMockedEnvAndFetch(async url => {
    assert.equal(new URL(String(url)).pathname, "/stock");
    calls++;
    const error = new Error("synthetic timeout"); error.name = "AbortError"; throw error;
  }, async () => {
    await assert.rejects(resolveCompany("HDFCBANK.NS"), { code: "FINANCIAL_PROVIDER_TIMEOUT", statusCode: 504 });
    assert.equal(calls, 3);
  });
});
