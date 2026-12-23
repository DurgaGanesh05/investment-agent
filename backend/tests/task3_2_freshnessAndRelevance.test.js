/**
 * Phase 3 — Task 3.2: Freshness/Staleness Rules and Tightened Relevance Filtering
 */

import test from "node:test";
import assert from "node:assert/strict";

import { env } from "../src/config/env.js";
import {
  evaluateEvidenceFreshness,
  matchesCompanyIdentity,
  filterCompanyRelevantResults,
  prioritizeExternalResearchResults,
  tavilyResearchProvider
} from "../src/services/providers/tavilyResearchProvider.js";
import { validateExternalResearch } from "../src/schemas/externalResearchSchemas.js";
import { buildAnalysisPrompt } from "../src/prompts/researchPrompts.js";
import { postResearch } from "../src/controllers/researchController.js";
import { clearFinancialCache } from "../src/services/financialDataService.js";
import { setGroqClient, resetGroqClient } from "../src/services/groqService.js";

const FIXED_RETRIEVED_AT = "2026-11-26T12:00:00.000Z";

const withPinnedDate = async (isoTimestamp, fn) => {
  const RealDate = globalThis.Date;
  const fixedMs = RealDate.parse(isoTimestamp);
  class PinnedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) {
        super(fixedMs);
      } else {
        super(...args);
      }
    }
    static now() {
      return fixedMs;
    }
  }
  globalThis.Date = PinnedDate;
  try {
    return await fn();
  } finally {
    globalThis.Date = RealDate;
  }
};

test("1 & 2 & 3 & 4. Freshness boundaries for news (90d) and finance/official (365d)", () => {
  // 1. Fresh news within 90 days (30 days old)
  const freshNews = evaluateEvidenceFreshness("2026-10-27T12:00:00Z", FIXED_RETRIEVED_AT, { maxAgeDays: 90 });
  assert.equal(freshNews.ageInDays, 30);
  assert.equal(freshNews.isStale, false);

  // 2. News boundary: 90 days fresh, 91 days stale
  const newsAt90 = evaluateEvidenceFreshness("2026-08-28T12:00:00Z", FIXED_RETRIEVED_AT, { maxAgeDays: 90 });
  assert.equal(newsAt90.ageInDays, 90);
  assert.equal(newsAt90.isStale, false);

  const newsAt91 = evaluateEvidenceFreshness("2026-08-27T12:00:00Z", FIXED_RETRIEVED_AT, { maxAgeDays: 90 });
  assert.equal(newsAt91.ageInDays, 91);
  assert.equal(newsAt91.isStale, true);

  // 3. Finance/official boundary: 365 days fresh, 366 days stale
  const financeAt365 = evaluateEvidenceFreshness("2025-11-26T12:00:00Z", FIXED_RETRIEVED_AT, { maxAgeDays: 365 });
  assert.equal(financeAt365.ageInDays, 365);
  assert.equal(financeAt365.isStale, false);

  const financeAt366 = evaluateEvidenceFreshness("2025-11-25T12:00:00Z", FIXED_RETRIEVED_AT, { maxAgeDays: 365 });
  assert.equal(financeAt366.ageInDays, 366);
  assert.equal(financeAt366.isStale, true);

  // 4. 120-day news is stale while 200-day finance/official is not stale
  const news120 = evaluateEvidenceFreshness("2026-07-29T12:00:00Z", FIXED_RETRIEVED_AT, { maxAgeDays: 90 });
  const finance200 = evaluateEvidenceFreshness("2026-05-10T12:00:00Z", FIXED_RETRIEVED_AT, { maxAgeDays: 365 });
  assert.equal(news120.ageInDays, 120);
  assert.equal(news120.isStale, true);
  assert.equal(finance200.ageInDays, 200);
  assert.equal(finance200.isStale, false);
});

test("5 & 6 & 7 & 8 & 9. Missing, invalid, future (>24h and <=24h), and invalid retrievedAt handling", () => {
  // 5. Missing publication date
  const missingPub = evaluateEvidenceFreshness(null, FIXED_RETRIEVED_AT, { maxAgeDays: 90 });
  assert.deepEqual(missingPub, { publishedDate: null, ageInDays: null, isStale: null });

  // 6. Invalid publication date
  const invalidPub = evaluateEvidenceFreshness("not-a-date", FIXED_RETRIEVED_AT, { maxAgeDays: 90 });
  assert.deepEqual(invalidPub, { publishedDate: null, ageInDays: null, isStale: null });

  // 7. Future publication date beyond 24-hour allowance (25 hours ahead)
  const futureBeyond24h = evaluateEvidenceFreshness("2026-11-27T13:00:00Z", FIXED_RETRIEVED_AT, { maxAgeDays: 90 });
  assert.deepEqual(futureBeyond24h, { publishedDate: null, ageInDays: null, isStale: null });

  // 8. Future publication date within 24-hour clock-skew allowance (6 hours ahead)
  const futureWithin24h = evaluateEvidenceFreshness("2026-11-26T18:00:00Z", FIXED_RETRIEVED_AT, { maxAgeDays: 90 });
  assert.equal(futureWithin24h.publishedDate, "2026-11-26T18:00:00.000Z");
  assert.equal(futureWithin24h.ageInDays, 0);
  assert.equal(futureWithin24h.isStale, false);

  // 9. Missing or invalid retrieval timestamp
  const missingRet = evaluateEvidenceFreshness("2026-11-01T00:00:00Z", null, { maxAgeDays: 90 });
  assert.equal(missingRet.publishedDate, "2026-11-01T00:00:00.000Z");
  assert.equal(missingRet.ageInDays, null);
  assert.equal(missingRet.isStale, null);

  const invalidRet = evaluateEvidenceFreshness("2026-11-01T00:00:00Z", "bad-timestamp", { maxAgeDays: 90 });
  assert.equal(invalidRet.ageInDays, null);
  assert.equal(invalidRet.isStale, null);
});

test("10 & 17 & 18 & 19 & 20 & 21. Stale results retained & deprioritized, filtering before 8-cap, and freshness metadata reaches prompt and POST /research", async () => {
  const originalFetch = globalThis.fetch;
  const originalIndianApiKey = env.indianApiApiKey;
  const originalTavilyKey = env.tavilyApiKey;
  const originalGroqKey = env.groqApiKey;
  env.indianApiApiKey = "test-indianapi-key";
  env.tavilyApiKey = "test-tavily-key";
  env.groqApiKey = "test-groq-key";
  clearFinancialCache();

  const validReportPayload = {
    overview: "Apple designs consumer hardware and software ecosystems globally.",
    industry: "Consumer Technology",
    strengths: ["Brand loyalty", "Integrated silicon", "Services revenue"],
    risks: ["Regulatory scrutiny", "Supply chain concentration", "Hardware cycles"],
    fundamentalAssessment: {
      businessQuality: "Durable ecosystem with high customer retention.",
      competitiveAdvantage: "Vertical integration across hardware and OS.",
      financialHealth: "Solid liquidity and profitability."
    },
    keyCatalysts: ["Services growth", "On-device AI", "Enterprise adoption"],
    keyConcerns: ["Antitrust actions", "Tariff exposure", "Upgrade elongation"],
    investmentThesis: "Ecosystem lock-in supports durable long-term cash generation.",
    bullCase: "Services expansion drives sustained earnings growth.",
    bearCase: "Regulatory remedies compress margins.",
    recommendation: "Hold",
    confidence: 75,
    reasoning: "Strong fundamentals balanced against valuation."
  };

  setGroqClient({
    chat: {
      completions: {
        create: async () => ({
          choices: [{ message: { content: JSON.stringify(validReportPayload) } }]
        })
      }
    }
  });

  let tavilyCall = 0;
  globalThis.fetch = async (url) => {
    const target = String(url);
    if (target.includes("api.tavily.com")) {
      tavilyCall += 1;
      if (tavilyCall === 1) {
        // News search: 1 stale (120 days), 1 fresh (10 days), 1 low-score noise (0.15)
        return new Response(
          JSON.stringify({
            results: [
              {
                title: "Reliance Industries Limited Summer Coverage",
                url: "https://news.example.com/reliance-stale",
                content: "Reliance Industries Limited expanded retail footprint.",
                score: 0.78,
                published_date: "2026-07-29T12:00:00Z" // 120 days -> stale for news
              },
              {
                title: "Reliance Industries Limited Recent Launch",
                url: "https://news.example.com/reliance-fresh",
                content: "Reliance Industries Limited announced new capacity.",
                score: 0.76,
                published_date: "2026-11-16T12:00:00Z" // 10 days -> fresh
              },
              {
                title: "Reliance Industries Limited Weak Noise",
                url: "https://spam.example.com/reliance-low",
                content: "Reliance Industries Limited incidental mention.",
                score: 0.15, // below 0.35 for news 'other' -> filtered out
                published_date: "2026-11-20T12:00:00Z"
              }
            ],
            response_time: 0.1,
            request_id: "req-t32-news"
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      // Finance search: 1 200-day official SEC filing (not stale under 365d finance policy)
      return new Response(
        JSON.stringify({
          results: [
            {
              title: "Reliance Industries Limited Form 10-Q Filing",
              url: "https://www.sec.gov/Archives/edgar/data/320193/10q.htm",
              content: "Reliance Industries Limited quarterly SEC filing.",
              score: 0.70,
              published_date: "2026-05-10T12:00:00Z" // 200 days -> NOT stale for finance/SEC
            }
          ],
          response_time: 0.1,
          request_id: "req-t32-fin"
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (target.includes("/industry_search")) {
      return new Response(
        JSON.stringify([{ commonName: "Reliance Industries Limited", exchangeCodeNsi: "RELIANCE", exchangeCodeBse: "500325" }]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (target.includes("/stock")) {
      return new Response(
        JSON.stringify({
          companyName: "Reliance Industries Limited",
          industry: "Oil & Gas Operations",
          companyProfile: { exchangeCodeNse: "RELIANCE", exchangeCodeBse: "500325" },
          currentPrice: { NSE: "1341.60" },
          stockDetailsReusableData: { close: "1334.85", marketCap: "1814713.45" },
          financials: [
            {
              FiscalYear: "2026",
              EndDate: "2026-03-31",
              Type: "Annual",
              stockFinancialMap: {
                INC: [
                  { key: "TotalRevenue", value: "1075675.00" },
                  { key: "NetIncome", value: "80775.00" },
                  { key: "DilutedEPSExcludingExtraOrdItems", value: "59.69" }
                ],
                BAL: [
                  { key: "TotalAssets", value: "2178140.00" },
                  { key: "TotalLiabilities", value: "1075140.00" }
                ]
              }
            }
          ]
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    throw new Error(`Unexpected fetch URL: ${target}`);
  };

  try {
    await withPinnedDate(FIXED_RETRIEVED_AT, async () => {
      let jsonBody = null;
      await postResearch(
        { body: { company: "Reliance Industries" } },
        {
          status() {
            return this;
          },
          json(payload) {
            jsonBody = payload;
            return this;
          }
        },
        (err) => {
          throw err;
        }
      );

      // Low-score news (0.15) filtered out, stale news (120d) retained & deprioritized after fresh news (10d) and SEC (200d)
      const results = jsonBody.externalResearch.results;
      assert.equal(results.length, 3);
      assert.equal(results[0].sourceType, "regulatory_sec");
      assert.equal(results[0].ageInDays, 200);
      assert.equal(results[0].isStale, false);

      assert.equal(results[1].url, "https://news.example.com/reliance-fresh");
      assert.equal(results[1].ageInDays, 10);
      assert.equal(results[1].isStale, false);

      assert.equal(results[2].url, "https://news.example.com/reliance-stale");
      assert.equal(results[2].ageInDays, 120);
      assert.equal(results[2].isStale, true);

      // Prompt formatting includes freshness fields and historical-context rule
      const prompt = buildAnalysisPrompt({
        company: "Apple Inc.",
        externalResearch: {
          company: { name: "Apple Inc.", ticker: "AAPL" },
          results: results.map((r) => ({ ...r, content: "Apple Inc. context.", relevanceScore: 0.7 })),
          metadata: {
            provider: "tavily",
            query: "Apple",
            retrievedAt: FIXED_RETRIEVED_AT,
            responseTimeMs: 100,
            requestId: "req-1"
          }
        },
        financialData: jsonBody.financialData,
        financialMetrics: jsonBody.financialMetrics
      });
      assert.ok(prompt.includes('"ageInDays": 120'));
      assert.ok(prompt.includes('"isStale": true'));
      assert.ok(prompt.includes("isStale: true is historical context only"));
    });
  } finally {
    globalThis.fetch = originalFetch;
    env.indianApiApiKey = originalIndianApiKey;
    env.tavilyApiKey = originalTavilyKey;
    env.groqApiKey = originalGroqKey;
    resetGroqClient();
    clearFinancialCache();
  }
});

test("11 & 12 & 13. Ambiguous 2-char tickers (AI, ON) require explicit cues or company name while GM stays intact", () => {
  // 11. Ordinary acronym/word occurrences do NOT match
  assert.equal(
    matchesCompanyIdentity(
      { title: "Generative AI tools transform baking", content: "Using AI in kitchens." },
      { company: "C3.ai, Inc.", ticker: "AI" }
    ),
    false
  );
  assert.equal(
    matchesCompanyIdentity(
      { title: "Lights ON for evening parade", content: "City switches ON power." },
      { company: "ON Semiconductor", ticker: "ON" }
    ),
    false
  );

  // 12. Explicit ticker cues and company-name matches still work
  assert.equal(
    matchesCompanyIdentity(
      { title: "$AI reports quarterly subscription growth", content: "Enterprise software update." },
      { company: "C3.ai, Inc.", ticker: "AI" }
    ),
    true
  );
  assert.equal(
    matchesCompanyIdentity(
      { title: "NYSE: AI announces defense contract", content: "Contract details." },
      { company: "C3.ai, Inc.", ticker: "AI" }
    ),
    true
  );
  assert.equal(
    matchesCompanyIdentity(
      { title: "C3.ai expands enterprise deployments", content: "Platform growth." },
      { company: "C3.ai, Inc.", ticker: "AI" }
    ),
    true
  );

  // 13. Non-ambiguous 2-char ticker GM remains intact
  assert.equal(
    matchesCompanyIdentity(
      { title: "GM reports strong truck sales", content: "Quarterly update." },
      { company: "General Motors", ticker: "GM" }
    ),
    true
  );
});

test("14 & 15 & 16. Score-comparability policy: low/missing scores on official sources are retained without boost, while low/missing non-official news scores are rejected", () => {
  const issuerDomains = ["investor.apple.com"];
  const items = [
    {
      title: "Apple Inc. Investor Filing",
      url: "https://investor.apple.com/filing",
      sourceType: "official_issuer",
      content: "Apple Inc. annual report.",
      relevanceScore: null // missing score on official source
    },
    {
      title: "Apple Inc. SEC 10-K",
      url: "https://www.sec.gov/Archives/edgar/data/320193/10k.htm",
      sourceType: "regulatory_sec",
      content: "Apple Inc. 10-K.",
      relevanceScore: 0.2 // low cross-query score on official source
    },
    {
      title: "Apple Inc. Low News Note",
      url: "https://news.example.com/low",
      sourceType: "other",
      content: "Apple Inc. brief mention.",
      relevanceScore: 0.2,
      _searchTopic: "news"
    },
    {
      title: "Apple Inc. Missing Score News",
      url: "https://news.example.com/missing-score",
      sourceType: "other",
      content: "Apple Inc. brief mention.",
      _searchTopic: "news"
    }
  ];

  const filtered = filterCompanyRelevantResults(items, {
    company: "Apple Inc.",
    ticker: "AAPL",
    minRelevanceScore: 0.35,
    officialIssuerDomains: issuerDomains
  });

  // Strongly matched official sources retained; low/missing-score news rejected
  assert.equal(filtered.length, 2);
  assert.equal(filtered[0].sourceType, "official_issuer");
  assert.equal(filtered[1].sourceType, "regulatory_sec");

  // Missing/low score on official source does NOT receive official boost or high score
  const prioritized = prioritizeExternalResearchResults(
    [
      {
        title: "Apple Inc. Investor Filing",
        url: "https://investor.apple.com/filing",
        content: "Apple Inc. annual report.",
        relevanceScore: null
      },
      {
        title: "Apple Inc. Relevant News",
        url: "https://news.example.com/high",
        content: "Apple Inc. product launch.",
        relevanceScore: 0.65
      }
    ],
    { company: "Apple Inc.", ticker: "AAPL", officialIssuerDomains: issuerDomains }
  );
  assert.equal(prioritized[0].url, "https://news.example.com/high");
});

test("17 & 18. Schema validation accepts freshness fields and preserves backward compatibility without them", () => {
  const withFreshness = validateExternalResearch({
    company: { name: "Apple Inc.", ticker: "AAPL" },
    results: [
      {
        title: "Apple Inc. 10-K",
        url: "https://www.sec.gov/Archives/edgar/data/320193/10k.htm",
        domain: "www.sec.gov",
        sourceType: "regulatory_sec",
        content: "Apple Inc. annual filing.",
        relevanceScore: 0.85,
        publishedDate: "2026-11-10T12:00:00.000Z",
        ageInDays: 16,
        isStale: false
      }
    ],
    metadata: {
      provider: "tavily",
      query: "Apple",
      retrievedAt: FIXED_RETRIEVED_AT,
      responseTimeMs: 100,
      requestId: "req-schema-1"
    }
  });
  assert.equal(withFreshness.results[0].ageInDays, 16);
  assert.equal(withFreshness.results[0].isStale, false);

  // Backward compatible without ageInDays / isStale
  const legacyFixture = validateExternalResearch({
    company: { name: "Apple Inc.", ticker: "AAPL" },
    results: [
      {
        title: "Apple Inc. Update",
        url: "https://news.example.com/apple",
        domain: "news.example.com",
        content: "Apple Inc. update.",
        relevanceScore: 0.75,
        publishedDate: null
      }
    ],
    metadata: {
      provider: "tavily",
      query: "Apple",
      retrievedAt: FIXED_RETRIEVED_AT,
      responseTimeMs: 100,
      requestId: "req-schema-2"
    }
  });
  assert.equal(legacyFixture.results[0].ageInDays, undefined);
});
