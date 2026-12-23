import test from "node:test";
import assert from "node:assert/strict";

import { env } from "../src/config/env.js";
import { AppError } from "../src/utils/appError.js";
import { setGroqClient, resetGroqClient, setGroqTpmLimiter } from "../src/services/groqService.js";
import { createGroqTpmLimiter } from "../src/services/groqTpmLimiter.js";
import { runInvestmentResearchWorkflow } from "../src/langgraph/investmentResearchGraph.js";
import { calculateFinancialMetrics } from "../src/services/financialMetricsService.js";
import { buildVerifiedFacts, validateFinancialCandidates } from "../src/utils/researchIntegrity.js";
import { GLOBAL_COMPANY_FIXTURES, toLegacyFinancialData } from "./fixtures/globalCompanyFixtures.js";

const buildQualitativeReport = (overrides = {}) => ({
  overview: "Established enterprise generating recurring revenue across diversified global segments.",
  industry: "Technology",
  strengths: [
    "Durable ecosystem and high customer switching costs.",
    "Strong brand equity supporting pricing power.",
    "Consistent operational execution across core markets."
  ],
  risks: [
    "Regulatory scrutiny in major jurisdictions.",
    "Intense competition in core product lines.",
    "Macroeconomic sensitivity affecting enterprise spending."
  ],
  fundamentalAssessment: {
    businessQuality: "High-margin business model with strong customer retention.",
    competitiveAdvantage: "Deep platform moat and distribution scale.",
    financialHealth: "Solid liquidity and manageable balance-sheet obligations based on verified data."
  },
  keyCatalysts: [
    "Continued adoption of higher-margin services.",
    "Operational efficiency initiatives.",
    "Expansion in emerging enterprise markets."
  ],
  keyConcerns: [
    "Margin pressure from rising input costs.",
    "Slower replacement cycles in mature regions.",
    "Foreign exchange headwinds."
  ],
  investmentThesis: "Compelling long-term compounder supported by durable competitive advantages and disciplined capital allocation.",
  bullCase: "Accelerated services adoption and operating leverage expand profitability over time.",
  bearCase: "Competitive pressure and regulatory headwinds compress margins and slow growth.",
  recommendation: "Invest",
  confidence: 82,
  reasoning: "Strong business quality and healthy balance sheet outweigh manageable competitive risks.",
  ...overrides
});

const withMockedGroq = async (payloadFactory, fn) => {
  const originalKey = env.groqApiKey;
  env.groqApiKey = "gsk_mock_test_key_000";
  setGroqTpmLimiter(createGroqTpmLimiter({ tpmLimit: 1_000_000 }));
  setGroqClient({
    chat: {
      completions: {
        create: async () => ({
          choices: [{ message: { content: JSON.stringify(payloadFactory()) } }]
        })
      }
    }
  });
  try {
    return await fn();
  } finally {
    resetGroqClient();
    env.groqApiKey = originalKey;
  }
};

const activeResolution = (fixture) => ({
  status: "ACTIVE",
  verified: true,
  directoryVerified: true,
  providerVerified: true,
  canonicalName: fixture.companyName,
  ticker: fixture.providerSymbol,
  exchange: fixture.exchange,
  currency: fixture.currency
});

test("Deterministic workflow reports for strong profitable, declining revenue, negative earnings, high liabilities, and weak cash generation", async () => {
  // 1. Strong profitable company (AAPL)
  const aaplData = toLegacyFinancialData(GLOBAL_COMPANY_FIXTURES.AAPL);
  const aaplMetrics = calculateFinancialMetrics(aaplData);
  const aaplReport = await withMockedGroq(() => buildQualitativeReport(), () =>
    runInvestmentResearchWorkflow({
      company: "Apple Inc.",
      ticker: "AAPL",
      resolution: activeResolution(GLOBAL_COMPANY_FIXTURES.AAPL),
      financialData: aaplData,
      financialMetrics: aaplMetrics
    })
  );
  assert.equal(Object.hasOwn(aaplReport, "recommendation"), false);
  assert.equal(Object.hasOwn(aaplReport, "confidence"), false);

  // 2. Profitable company with declining revenue
  const decliningData = toLegacyFinancialData(GLOBAL_COMPANY_FIXTURES.MSFT);
  decliningData.financials.annualPeriods[0].revenue = 200000000000;
  decliningData.financials.revenue = 200000000000;
  const decliningMetrics = calculateFinancialMetrics(decliningData);
  assert.equal(Object.hasOwn(decliningMetrics.annual[0], "revenueGrowth"), false);
  const decliningReport = await withMockedGroq(
    () => buildQualitativeReport({ recommendation: "Hold", confidence: 60, reasoning: "Profitable operations offset by top-line contraction." }),
    () =>
      runInvestmentResearchWorkflow({
        company: "Microsoft Corporation",
        ticker: "MSFT",
        resolution: activeResolution(GLOBAL_COMPANY_FIXTURES.MSFT),
        financialData: decliningData,
        financialMetrics: decliningMetrics
      })
  );
  assert.ok(decliningReport.overview);

  // 3. Negative earnings (peRatio === null)
  const negEarnData = toLegacyFinancialData(GLOBAL_COMPANY_FIXTURES.AMZN);
  negEarnData.financials.netIncome = -5000000000;
  negEarnData.financials.eps = -0.5;
  negEarnData.financials.annualPeriods[0].netIncome = -5000000000;
  negEarnData.financials.annualPeriods[0].eps = -0.5;
  const negEarnMetrics = calculateFinancialMetrics(negEarnData);
  assert.equal(negEarnMetrics.current.peRatio, null);
  const negEarnReport = await withMockedGroq(
    () => buildQualitativeReport({ recommendation: "Hold", confidence: 48, reasoning: "Negative earnings require caution until profitability returns." }),
    () =>
      runInvestmentResearchWorkflow({
        company: "Amazon.com, Inc.",
        ticker: "AMZN",
        resolution: activeResolution(GLOBAL_COMPANY_FIXTURES.AMZN),
        financialData: negEarnData,
        financialMetrics: negEarnMetrics
      })
  );
  assert.equal(negEarnReport.financialMetrics.current.peRatio, null);

  // 4. High liabilities (liabilityToAssetRatio > 0.85)
  const highLiabData = toLegacyFinancialData(GLOBAL_COMPANY_FIXTURES["HDFCBANK.NS"]);
  const highLiabMetrics = calculateFinancialMetrics(highLiabData);
  assert.ok(highLiabMetrics.current.liabilityToAssetRatio > 0.85);
  const highLiabReport = await withMockedGroq(
    () => buildQualitativeReport({ recommendation: "Hold", confidence: 65 }),
    () =>
      runInvestmentResearchWorkflow({
        company: "HDFC Bank Limited",
        ticker: "HDFCBANK.NS",
        resolution: activeResolution(GLOBAL_COMPANY_FIXTURES["HDFCBANK.NS"]),
        financialData: highLiabData,
        financialMetrics: highLiabMetrics
      })
  );
  assert.equal(highLiabReport.ticker, "HDFCBANK.NS");

  // 5. Weak cash generation (retired cashToLiabilityRatio is not emitted)
  const weakCashData = toLegacyFinancialData(GLOBAL_COMPANY_FIXTURES["VOD.L"]);
  const weakCashMetrics = calculateFinancialMetrics(weakCashData);
  assert.equal(Object.hasOwn(weakCashMetrics.current, "cashToLiabilityRatio"), false);
  const weakCashReport = await withMockedGroq(
    () => buildQualitativeReport({ recommendation: "Avoid", confidence: 35, reasoning: "Weak cash coverage relative to liabilities." }),
    () =>
      runInvestmentResearchWorkflow({
        company: "Vodafone Group Plc",
        ticker: "VOD.L",
        resolution: activeResolution(GLOBAL_COMPANY_FIXTURES["VOD.L"]),
        financialData: weakCashData,
        financialMetrics: weakCashMetrics
      })
  );
  assert.ok(weakCashReport.overview);
});

test("Stale metrics, unverified identities, and unsupported companies are rejected", async () => {
  const aaplData = toLegacyFinancialData(GLOBAL_COMPANY_FIXTURES.AAPL);
  const aaplMetrics = calculateFinancialMetrics(aaplData);

  // Partial statements are allowed, but metrics derived from the former complete
  // snapshot must not be accepted for the changed financial data.
  const incompleteData = structuredClone(aaplData);
  incompleteData.financials.annualPeriods[0].netIncome = null;
  await assert.rejects(
    () =>
      runInvestmentResearchWorkflow({
        company: "Apple Inc.",
        ticker: "AAPL",
        resolution: activeResolution(GLOBAL_COMPANY_FIXTURES.AAPL),
        financialData: incompleteData,
        financialMetrics: aaplMetrics
      }),
    (err) => err instanceof AppError && err.code === "FINANCIAL_METRICS_INVALID"
  );

  // 8. Unverified company identity -> PROVIDER_IDENTITY_UNVERIFIED
  await assert.rejects(
    () =>
      runInvestmentResearchWorkflow({
        company: "Apple Inc.",
        ticker: "AAPL",
        resolution: { ...activeResolution(GLOBAL_COMPANY_FIXTURES.AAPL), providerVerified: false },
        financialData: aaplData,
        financialMetrics: aaplMetrics
      }),
    (err) => err instanceof AppError && err.code === "PROVIDER_IDENTITY_UNVERIFIED"
  );

  // 9. Unsupported / unresolved company -> COMPANY_RESOLUTION_REQUIRED
  await assert.rejects(
    () =>
      runInvestmentResearchWorkflow({
        company: "Unknown Corp",
        ticker: "UNKN",
        resolution: { status: "UNRESOLVED", verified: false },
        financialData: aaplData,
        financialMetrics: aaplMetrics
      }),
    (err) => err instanceof AppError && err.code === "COMPANY_RESOLUTION_REQUIRED"
  );
});

test("Integrity validator blocks invented figures, future numeric targets, and out-of-bounds confidence", async () => {
  const aaplData = toLegacyFinancialData(GLOBAL_COMPANY_FIXTURES.AAPL);
  const aaplMetrics = calculateFinancialMetrics(aaplData);
  const facts = buildVerifiedFacts(aaplData, aaplMetrics);

  // 10. Fabricated future numeric target ("rising to $500B") is rejected by integrity check
  const futureTarget = validateFinancialCandidates(
    "Revenue is projected to keep rising to $500B next year.",
    facts
  );
  assert.equal(futureTarget.valid, false);
  assert.equal(futureTarget.unsupported[0].reason, "directional_projection_claim");

  // Fabricated figure in Groq output triggers retry and fails with UNSUPPORTED_FINANCIAL_CLAIM
  await assert.rejects(
    () =>
      withMockedGroq(
        () => buildQualitativeReport({ bullCase: "Guaranteed 45% returns as revenue hits $999 billion." }),
        () =>
          runInvestmentResearchWorkflow({
            company: "Apple Inc.",
            ticker: "AAPL",
            resolution: activeResolution(GLOBAL_COMPANY_FIXTURES.AAPL),
            financialData: aaplData,
            financialMetrics: aaplMetrics
          })
      ),
    (err) => err instanceof AppError && err.code === "UNSUPPORTED_FINANCIAL_CLAIM" && err.statusCode === 502
  );

  // Out-of-bounds confidence (>100) fails schema validation
  await assert.rejects(
    () =>
      withMockedGroq(
        () => buildQualitativeReport({ confidence: 120 }),
        () =>
          runInvestmentResearchWorkflow({
            company: "Apple Inc.",
            ticker: "AAPL",
            resolution: activeResolution(GLOBAL_COMPANY_FIXTURES.AAPL),
            financialData: aaplData,
            financialMetrics: aaplMetrics
          })
      ),
    (err) => err instanceof AppError && err.code === "SCHEMA_VALIDATION_FAILED" && err.statusCode === 502
  );
});
