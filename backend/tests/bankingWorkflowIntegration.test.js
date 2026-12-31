import "./fixtures/researchBurst.js";
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { Duplex } from "node:stream";
import { EventEmitter } from "node:events";

import app from "../src/app.js";
import { postResearch, createResearchHandler } from "../src/controllers/researchController.js";
import { env } from "../src/config/env.js";
import { clearFinancialCache, getFinancialData, getVerifiedIdentityIndexSize, rememberVerifiedIdentity } from "../src/services/financialDataService.js";
import { getResearchContext, getCachedResearchContext, clearResearchContextCache, getResearchContextCacheSize, RESEARCH_CONTEXT_TTL_MS } from "../src/services/researchContextService.js";
import { runInvestmentResearchWorkflow } from "../src/langgraph/investmentResearchGraph.js";
import { setGroqClient, resetGroqClient, setGroqTpmLimiter, validateGroqRequestBudget } from "../src/services/groqService.js";
import { buildAnalysisPrompt } from "../src/prompts/researchPrompts.js";
import { logger } from "../src/utils/logger.js";
import { resolveWithFinancialReuse } from "../src/services/companyResolution/verifiedResolutionReuse.js";
import { createGroqTpmLimiter } from "../src/services/groqTpmLimiter.js";
import { buildVerifiedFacts, validateFinancialCandidates } from "../src/utils/researchIntegrity.js";
import { createSupplementaryFinancialService } from "../src/services/supplementaryFinancialService.js";
import { hasCompleteFinancialData } from "../../frontend/src/utils/financialDataValidation.js";
import { validateResearchResult, isResearchResult } from "../../frontend/src/utils/researchResultValidation.js";

const CRORE = 10_000_000;

const dispatchExpress = (method, url, body = null, headers = {}, remoteAddress = "127.0.0.1") =>
  new Promise((resolve, reject) => {
    const payload = body !== null ? (typeof body === "string" ? body : JSON.stringify(body)) : null;

    const reqSocket = new Duplex({
      read() {},
      write(_chunk, _encoding, cb) { cb(); }
    });
    reqSocket.remoteAddress = remoteAddress;

    const req = new http.IncomingMessage(reqSocket);
    req.method = method;
    req.url = url;
    req.headers = {
      host: "localhost:3000",
      ...(payload !== null
        ? {
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(payload))
          }
        : {}),
      ...headers
    };

    const resSocket = new Duplex({
      read() {},
      write(_chunk, _encoding, cb) { cb(); }
    });

    const chunks = [];
    const res = new http.ServerResponse(req);
    res.assignSocket(resSocket);
    res.write = (chunk, encoding, cb) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), encoding));
      if (typeof cb === "function") cb();
      return true;
    };
    res.end = (chunk, encoding, cb) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), encoding));
      if (typeof cb === "function") cb();
      const rawBody = Buffer.concat(chunks).toString("utf8");
      let json = null;
      try {
        json = rawBody ? JSON.parse(rawBody) : null;
      } catch {
        json = null;
      }
      resolve({ status: res.statusCode, body: json, rawBody });
    };
    res.on("error", reject);

    app.handle(req, res, (err) => {
      if (err) reject(err);
    });

    process.nextTick(() => {
      if (payload !== null) req.push(payload);
      req.push(null);
    });
  });

const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });

const buildHdfcPayload = ({ industry = "Regional Banks", omitOptionalBanking = false } = {}) => {
  const inc = [
    { key: "InterestIncomeBank", value: "348615.15" },
    { key: "Non-InterestIncomeBank", value: "146847.66" },
    { key: "TotalInterestExpense", value: "185491.23" },
    { key: "NetInterestIncome", value: "163123.92" },
    { key: "NetInterestIncAfterLoanLossProv", value: "148698.25" },
    { key: "LoanLossProvision", value: "14425.67" },
    { key: "Non-InterestExpenseBank", value: "-193404.46" },
    { key: "NetIncome", value: "76025.97" },
    { key: "DilutedEPSExcludingExtraOrdItems", value: "49.28" }
  ].filter((entry) => !(omitOptionalBanking && (entry.key === "LoanLossProvision" || entry.key === "Non-InterestExpenseBank")));

  return {
    companyName: "HDFC Bank",
    industry,
    companyProfile: {
      isInId: "INE040A01034",
      exchangeCodeBse: "500180",
      exchangeCodeNse: "HDFCBANK"
    },
    currentPrice: { NSE: "862.10", BSE: "862.55" },
    stockDetailsReusableData: { close: "861.50", marketCap: "1327000.00" },
    financials: [
      {
        FiscalYear: "2026",
        EndDate: "2026-03-31",
        Type: "Annual",
        stockFinancialMap: {
          INC: inc,
          BAL: [
            { key: "TotalAssets", value: "4908040.84" },
            { key: "TotalLiabilities", value: "4321981.37" },
            { key: "TotalEquity", value: "586059.47" },
            { key: "TotalDebt", value: "588484.55" }
          ],
          CAS: []
        }
      }
    ]
  };
};

const buildReliancePayload = () => ({
  companyName: "Reliance Industries",
  industry: "Oil & Gas Operations",
  companyProfile: {
    isInId: "INE002A01018",
    exchangeCodeBse: "500325",
    exchangeCodeNse: "RELIANCE"
  },
  currentPrice: { NSE: "1341.60", BSE: "1341.00" },
  stockDetailsReusableData: { close: "1334.85", marketCap: "1814713.45" },
  financials: [
    {
      FiscalYear: "2026",
      EndDate: "2026-03-31",
      Type: "Annual",
      stockFinancialMap: {
        INC: [
          { key: "TotalRevenue", value: "1075675.00" },
          { key: "GrossProfit", value: "337540.00" },
          { key: "OperatingIncome", value: "121342.00" },
          { key: "NetIncome", value: "80775.00" },
          { key: "DilutedEPSExcludingExtraOrdItems", value: "59.69" }
        ],
        BAL: [
          { key: "TotalAssets", value: "2178140.00" },
          { key: "TotalLiabilities", value: "1200000.00" },
          { key: "TotalEquity", value: "978140.00" }
        ],
        CAS: []
      }
    }
  ]
});

const withMockedEnvironment = async ({ hdfcOptions = {}, groqUsage } = {}, fn) => {
  const originalFetch = globalThis.fetch;
  const originalIndianApiKey = env.indianApiApiKey;
  const originalGroqKey = env.groqApiKey;
  const originalTavilyKey = env.tavilyApiKey;

  env.indianApiApiKey = "test-indianapi-key";
  env.groqApiKey = "test-groq-key";
  env.tavilyApiKey = "";
  clearFinancialCache();

  const capturedPrompts = [];
  setGroqTpmLimiter(createGroqTpmLimiter({ tpmLimit: 1_000_000 }));
  setGroqClient({
    chat: {
      completions: {
        create: async ({ messages }) => {
          const userContent = (messages ?? []).map((m) => m?.content ?? "").join("\n");
          capturedPrompts.push(userContent);
          return {
            ...(groqUsage ? { usage: { total_tokens: groqUsage } } : {}),
            choices: [{
              message: {
                content: JSON.stringify({
                  overview: "Large private-sector bank with diversified retail and wholesale lending.",
                  industry: "Banking",
                  strengths: ["Strong deposit franchise", "Diversified fee income", "Consistent profitability"],
                  risks: ["Net interest margin compression", "Credit cycle normalization", "Regulatory capital rules"],
                  fundamentalAssessment: {
                    businessQuality: "High quality banking franchise supported by diversified income streams.",
                    competitiveAdvantage: "Scale advantages in branch network and digital banking distribution.",
                    financialHealth: "Sound balance sheet with strong equity base and verified banking operating income."
                  },
                  keyCatalysts: ["Steady credit growth", "Operating leverage"],
                  keyConcerns: ["Deposit competition", "Credit cost volatility"],
                  investmentThesis: "Established banking franchise with balanced net interest and fee income.",
                  bullCase: "Sustained loan growth and stable asset quality support earnings expansion.",
                  bearCase: "Rising funding costs or higher credit provisions compress profitability.",
                  recommendation: "Hold",
                  confidence: 70,
                  reasoning: "Qualitative banking fundamentals remain solid while valuation and consolidation history warrant discipline."
                })
              }
            }]
          };
        }
      }
    }
  });

  globalThis.fetch = async (url) => {
    const parsed = new URL(String(url));
    if (parsed.pathname === "/industry_search") {
      const q = (parsed.searchParams.get("query") ?? "").toUpperCase();
      if (q === "HDFC") return jsonResponse([
        { id: "hdfc-1", commonName: "HDFC Bank", exchangeCodeNsi: "HDFCBANK", exchangeCodeBse: "500180" },
        { id: "hdfc-fund", commonName: "HDFC BSE SENSEX ETF", exchangeCodeNsi: "HDFCSENSEX", exchangeCodeBse: "539517" }
      ]);
      if (q.includes("RELIANCE") || q === "500325") {
        return jsonResponse([{
          id: "reliance-1",
          commonName: "Reliance Industries",
          exchangeCodeNsi: "RELIANCE",
          exchangeCodeBse: "500325"
        }]);
      }
      if (q.includes("HDFC") || q === "500180") {
        return jsonResponse([{
          id: "hdfc-1",
          commonName: "HDFC Bank",
          exchangeCodeNsi: "HDFCBANK",
          exchangeCodeBse: "500180"
        }]);
      }
      if (q.includes("ICICI") || q === "532174") {
        return jsonResponse([{ id: "icici-1", commonName: "ICICI Bank", exchangeCodeNsi: "ICICIBANK", exchangeCodeBse: "532174" }]);
      }
      return jsonResponse([]);
    }
    if (parsed.pathname === "/stock") {
      const name = (parsed.searchParams.get("name") ?? "").toLowerCase();
      if (name.includes("reliance")) {
        return jsonResponse(buildReliancePayload());
      }
      if (name.includes("icici")) {
        const payload = buildHdfcPayload(hdfcOptions);
        payload.companyName = "ICICI Bank";
        payload.companyProfile = { isInId: "INE090A01021", exchangeCodeBse: "532174", exchangeCodeNse: "ICICIBANK" };
        return jsonResponse(payload);
      }
      return jsonResponse(buildHdfcPayload(hdfcOptions));
    }
    return jsonResponse([]);
  };

  try {
    return await fn({ capturedPrompts });
  } finally {
    globalThis.fetch = originalFetch;
    env.indianApiApiKey = originalIndianApiKey;
    env.groqApiKey = originalGroqKey;
    env.tavilyApiKey = originalTavilyKey;
    resetGroqClient();
    clearFinancialCache();
  }
};

test("A. BANK financial API: GET /financial-data/HDFCBANK.NS returns BANK data, preserves all 7 fields & nulls, and passes frontend validation", async () => {
  await withMockedEnvironment({}, async () => {
    const res = await dispatchExpress("GET", "/financial-data/HDFCBANK.NS");
    assert.equal(res.status, 200);
    assert.equal(res.body.status, "OK");
    assert.equal(res.body.data.company.issuerType, "BANK");
    assert.equal(res.body.data.company.industry, "Regional Banks");
    assert.equal(res.body.data.financials.interestIncomeBank, 348615.15 * CRORE);
    assert.equal(res.body.data.financials.nonInterestIncomeBank, 146847.66 * CRORE);
    assert.equal(res.body.data.financials.totalInterestExpense, 185491.23 * CRORE);
    assert.equal(res.body.data.financials.netInterestIncome, 163123.92 * CRORE);
    assert.equal(res.body.data.financials.netInterestIncAfterLoanLossProv, 148698.25 * CRORE);
    assert.equal(res.body.data.financials.loanLossProvision, 14425.67 * CRORE);
    assert.equal(res.body.data.financials.nonInterestExpenseBank, -193404.46 * CRORE);
    assert.equal(res.body.data.financials.revenue, null);
    assert.equal(res.body.data.financials.cashAndEquivalents, null);
    assert.equal(hasCompleteFinancialData(res.body.data, "HDFCBANK.NS"), true);
  });

  // Absent optional banking fields remain null, not zero
  await withMockedEnvironment({ hdfcOptions: { omitOptionalBanking: true } }, async () => {
    const res = await dispatchExpress("GET", "/financial-data/HDFCBANK.NS");
    assert.equal(res.status, 200);
    assert.equal(res.body.data.financials.loanLossProvision, null);
    assert.equal(res.body.data.financials.nonInterestExpenseBank, null);
    assert.equal(hasCompleteFinancialData(res.body.data, "HDFCBANK.NS"), true);
  });
});

test("B. BANK research workflow: getResearchContext + runInvestmentResearchWorkflow inject BANK rules and preserve banking metrics", async () => {
  await withMockedEnvironment({}, async ({ capturedPrompts }) => {
    const context = await getResearchContext("HDFCBANK.NS");
    const result = await runInvestmentResearchWorkflow({
      company: context.company,
      ticker: context.ticker,
      resolution: context.resolution,
      financialData: context.financialData,
      financialMetrics: context.financialMetrics,
      externalResearch: context.externalResearch
    });

    assert.equal(capturedPrompts.length, 1);
    assert.match(capturedPrompts[0], /BANKING ISSUER ANALYSIS RULES:/);

    assert.equal(result.financialData.company.issuerType, "BANK");
    assert.equal(result.financialMetrics.current.bankingOperatingIncome, Number(((163123.92 + 146847.66) * CRORE).toFixed(6)));
    assert.equal(result.financialMetrics.current.niiShare, Number((163123.92 / (163123.92 + 146847.66)).toFixed(4)));
    assert.equal(result.financialMetrics.current.nonInterestIncomeShare, Number((146847.66 / (163123.92 + 146847.66)).toFixed(4)));
    assert.equal(result.financialMetrics.current.grossProfitMargin, null);
    assert.equal(result.financialMetrics.current.debtToEquityRatio, null);
    assert.equal(result.financialMetrics.current.costToIncomeRatio, undefined);
    assert.equal(result.financialMetrics.current.ppop, undefined);
    assert.equal(hasCompleteFinancialData(result.financialData, "HDFCBANK.NS"), true);
  });
});

test("C. UNKNOWN issuer: financial API and research context reject UNKNOWN with FINANCIAL_DATA_INCOMPLETE", async () => {
  await withMockedEnvironment({ hdfcOptions: { industry: null } }, async () => {
    const res = await dispatchExpress("GET", "/financial-data/HDFCBANK.NS");
    assert.equal(res.status, 502);
    assert.equal(res.body.code, "FINANCIAL_DATA_INCOMPLETE");
    assert.ok(res.body.missingFields.includes("company.issuerType"));

    await assert.rejects(
      () => getResearchContext("HDFCBANK.NS"),
      (err) => err.statusCode === 502 && err.code === "FINANCIAL_DATA_INCOMPLETE"
    );
  });
});

test("D. CORPORATE regression: GET /financial-data/RELIANCE.NS and research workflow preserve corporate behavior", async () => {
  await withMockedEnvironment({}, async ({ capturedPrompts }) => {
    const res = await dispatchExpress("GET", "/financial-data/RELIANCE.NS");
    assert.equal(res.status, 200);
    assert.equal(res.body.data.company.issuerType, "CORPORATE");
    assert.equal(hasCompleteFinancialData(res.body.data, "RELIANCE.NS"), true);

    const context = await getResearchContext("RELIANCE.NS");
    const result = await runInvestmentResearchWorkflow({
      company: context.company,
      ticker: context.ticker,
      resolution: context.resolution,
      financialData: context.financialData,
      financialMetrics: context.financialMetrics,
      externalResearch: context.externalResearch
    });

    assert.equal(capturedPrompts.length, 1);
    assert.doesNotMatch(capturedPrompts[0], /BANKING ISSUER ANALYSIS RULES:/);
    assert.equal(result.financialData.company.issuerType, "CORPORATE");
    assert.equal(result.financialData.financials.revenue, 1075675 * CRORE);
    assert.equal(result.financialData.financials.cashAndEquivalents, null);
    assert.equal(Object.hasOwn(result.financialMetrics.current, "bankingOperatingIncome"), false);
  });
});

test("E. HTTP POST /research BANK (HDFCBANK.NS): returns 200 OK with BANK classification, banking metrics, and BANK prompt", async () => {
  await withMockedEnvironment({}, async ({ capturedPrompts }) => {
    const res = await dispatchExpress("POST", "/research", { company: "HDFCBANK.NS" });
    assert.equal(res.status, 200);
    assert.equal(res.body.ticker, "HDFCBANK.NS");
    assert.equal(res.body.resolution.financialDataStatus, "PARTIAL");
    assert.equal(res.body.financialData.metadata.completeness.complete, true);
    assert.equal(res.body.financialData.company.issuerType, "BANK");
    assert.equal(res.body.financialMetrics.current.bankingOperatingIncome, Number(((163123.92 + 146847.66) * CRORE).toFixed(6)));
    assert.equal(res.body.financialMetrics.current.niiShare, Number((163123.92 / (163123.92 + 146847.66)).toFixed(4)));
    assert.equal(res.body.financialMetrics.current.nonInterestIncomeShare, Number((146847.66 / (163123.92 + 146847.66)).toFixed(4)));
    assert.equal(res.body.financialMetrics.current.grossProfitMargin, null);
    assert.equal(hasCompleteFinancialData(res.body.financialData, "HDFCBANK.NS"), true);
    assert.equal(capturedPrompts.length, 1);
    assert.match(capturedPrompts[0], /BANKING ISSUER ANALYSIS RULES:/);
  });
});

test("F. HTTP POST /research CORPORATE & error metadata consistency: NVDA returns 422 UNSUPPORTED_MARKET, RELIANCE.NS succeeds, UNKNOWN fails with ticker and missingFields", async () => {
  await withMockedEnvironment({}, async ({ capturedPrompts }) => {
    // Recognized unsupported US company NVDA returns 422 UNSUPPORTED_MARKET
    const nvdaRes = await dispatchExpress("POST", "/research", { company: "NVDA" });
    assert.equal(nvdaRes.status, 422);
    assert.equal(nvdaRes.body.code, "UNSUPPORTED_MARKET");
    assert.equal(nvdaRes.body.recognizedTicker, "NVDA");
    assert.equal(capturedPrompts.length, 0);

    // IndianAPI RELIANCE.NS (CORPORATE with cashAndEquivalents: null) succeeds with status PARTIAL on both GET and POST /research
    const relianceFinancialRes = await dispatchExpress("GET", "/financial-data/RELIANCE.NS");
    assert.equal(relianceFinancialRes.status, 200);
    assert.equal(relianceFinancialRes.body.data.company.issuerType, "CORPORATE");
    assert.equal(relianceFinancialRes.body.data.metadata.completeness.complete, true);
    assert.equal(relianceFinancialRes.body.data.metadata.completeness.status, "PARTIAL");
    assert.equal(relianceFinancialRes.body.data.financials.cashAndEquivalents, null);
    assert.ok(relianceFinancialRes.body.data.metadata.completeness.missingOptionalFields.includes("statements.balanceSheets[0].cashAndEquivalents"));
    assert.equal(hasCompleteFinancialData(relianceFinancialRes.body.data, "RELIANCE.NS"), true);

    const relianceRes = await dispatchExpress("POST", "/research", { company: "RELIANCE.NS" });
    assert.equal(relianceRes.status, 200);
    assert.equal(relianceRes.body.resolution.financialDataStatus, "PARTIAL");
    assert.equal(relianceRes.body.financialData.company.issuerType, "CORPORATE");
    assert.equal(relianceRes.body.financialData.financials.cashAndEquivalents, null);
    assert.equal(Object.hasOwn(relianceRes.body.financialMetrics.current, "cashToLiabilityRatio"), false);
    assert.equal(Object.hasOwn(relianceRes.body.financialMetrics.annual[0], "cashGrowth"), false);
    assert.equal(Object.hasOwn(relianceRes.body.financialMetrics.annual[0], "cashToLiabilityRatioChange"), false);
    assert.equal(hasCompleteFinancialData(relianceRes.body.financialData, "RELIANCE.NS"), true);

    // Fabricated cash claims on RELIANCE.NS are rejected by research integrity
    const relianceFacts = buildVerifiedFacts(relianceRes.body.financialData, relianceRes.body.financialMetrics);
    const fabricatedCash = validateFinancialCandidates(
      "Reliance Industries holds cash of 985920 million and a cash-to-liability ratio of 7.7%.",
      relianceFacts
    );
    assert.equal(fabricatedCash.valid, false);
    assert.ok(fabricatedCash.unsupported.length >= 2);
  });

  // UNKNOWN issuer over HTTP POST /research includes ticker & missingFields
  await withMockedEnvironment({ hdfcOptions: { industry: null } }, async () => {
    const unknownRes = await dispatchExpress("POST", "/research", { company: "HDFCBANK.NS" });
    assert.equal(unknownRes.status, 502);
    assert.equal(unknownRes.body.code, "FINANCIAL_DATA_INCOMPLETE");
    assert.equal(unknownRes.body.ticker, "HDFCBANK.NS");
    assert.deepEqual(unknownRes.body.missingFields, [
      "company.issuerType",
      "financials.annualPeriods[0].revenue",
      "financials.annualPeriods[0].cashAndEquivalents"
    ]);
  });
});


test("capacity consumed during actual acquisition causes dispatch-time rejection without a Groq call", async () => {
  await withMockedEnvironment({}, async ({ capturedPrompts }) => {
    const limiter = createGroqTpmLimiter({ now: () => 0 });
    setGroqTpmLimiter(limiter);
    const fetchMock = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async (...args) => {
      calls++;
      if (calls === 1) limiter.reserveTokens({ tokens: 6000 });
      return fetchMock(...args);
    };
    const res = await dispatchExpress("POST", "/research", { company: "HDFCBANK.NS" });
    assert.equal(res.status, 429);
    assert.equal(res.body.code, "GROQ_TPM_CAPACITY_EXCEEDED");
    assert.ok(calls > 0);
    assert.equal(capturedPrompts.length, 0);
    assert.equal(limiter.getState().activeReservations, 1);
  });
});

test("capacity expiring during actual acquisition is available at dispatch", async () => {
  await withMockedEnvironment({}, async ({ capturedPrompts }) => {
    let now = 0;
    const limiter = createGroqTpmLimiter({ now: () => now });
    limiter.reserveTokens({ tokens: 6000 });
    setGroqTpmLimiter(limiter);
    const fetchMock = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async (...args) => { calls++; now = 60000; return fetchMock(...args); };
    const res = await dispatchExpress("POST", "/research", { company: "HDFCBANK.NS" });
    assert.equal(res.status, 200);
    assert.ok(calls > 0);
    assert.equal(capturedPrompts.length, 1);
    assert.equal(res.body.ratingAssessment.status, "INSUFFICIENT_EVIDENCE");
    assert.equal(limiter.getState().activeReservations, 1);
  });
});

test("corporate and bank research preserves validated metrics and passes frontend validation with explicit null ratings", async () => {
  await withMockedEnvironment({}, async () => {
    for (const [company, issuerType] of [["Reliance Industries", "CORPORATE"], ["HDFCBANK.NS", "BANK"]]) {
      const res = await dispatchExpress("POST", "/research", { company });
      assert.equal(res.status, 200);
      assert.equal(res.body.financialData.company.issuerType, issuerType);
      assert.equal(res.body.resolution.financialDataStatus, "PARTIAL");
      assert.equal(res.body.resolution.providerVerified, true);
      assert.equal(res.body.resolution.ticker, res.body.ticker);
      assert.equal(res.body.financialData.company.ticker, res.body.ticker);
      assert.ok(res.body.financialMetrics.annual.length > 0);
      assert.ok(res.body.financialMetrics.annual.every((p) => !Object.hasOwn(p, "peRatio")));
      assert.ok(res.body.financialMetrics.annual.every((p) => p.peRatio !== null && !Number.isFinite(p.peRatio)), "previous annual P/E predicate rejected this report");
      assert.ok(Object.hasOwn(res.body.financialMetrics.current, "peRatio"));
      assert.equal(Object.hasOwn(res.body.financialMetrics.current, "cashToLiabilityRatio"), false);
      assert.equal(Object.hasOwn(res.body.financialMetrics.annual[0], "cashGrowth"), false);
      assert.equal(res.body.recommendation, null);
      assert.equal(res.body.confidence, null);
      assert.equal(res.body.ratingAssessment.issuerType, issuerType);
      assert.equal(res.body.ratingAssessment.status, "INSUFFICIENT_EVIDENCE");
      assert.equal(res.body.ratingAssessment.coverage.financial.status, "PARTIAL");
      assert.deepEqual(validateResearchResult(res.body), { valid: true, rule: null });
      if (issuerType === "BANK") {
        assert.equal(res.body.financialMetrics.current.netProfitMargin, null);
        const invalidBank = { ...structuredClone(res.body), recommendation: "Hold", confidence: 70 };
        invalidBank.financialData.financials.annualPeriods[0].netInterestIncome = null;
        assert.deepEqual(validateResearchResult(invalidBank), { valid: false, rule: "FINANCIAL_DATA_SHAPE" });
      }
    }
  });
});

test("F-23 frontend validator still rejects malformed legacy report shapes", async () => {
  await withMockedEnvironment({}, async () => {
    const res = await dispatchExpress("POST", "/research", { company: "Reliance Industries" });
    assert.equal(res.status, 200);
    const cases = [
      [(r) => delete r.overview, "NARRATIVE_FIELDS"],
      [(r) => { r.overview = 3; }, "NARRATIVE_FIELDS"],
      [(r) => { r.strengths = []; }, "REQUIRED_ARRAYS"],
      [(r) => { r.risks = [null]; }, "REQUIRED_ARRAYS"],
      [(r) => { r.fundamentalAssessment.financialHealth = null; }, "FUNDAMENTAL_ASSESSMENT"],
      [(r) => { r.recommendation = "Buy"; }, "RECOMMENDATION"],
      [(r) => { r.confidence = 101; }, "CONFIDENCE"],
      [(r) => { r.resolution.ticker = "WRONG.NS"; }, "RESOLUTION_IDENTITY"],
      [(r) => { r.resolution.providerVerified = false; }, "RESOLUTION_IDENTITY"],
      [(r) => { r.financialData.metadata.providerIdentity.verified = false; }, "FINANCIAL_COMPLETENESS"],
      [(r) => { r.financialData.metadata.completeness.status = "INCOMPLETE"; }, "FINANCIAL_COMPLETENESS"],
      [(r) => { r.financialData.financials.annualPeriods[0].revenue = null; }, "FINANCIAL_DATA_SHAPE"],
      [(r) => delete r.financialMetrics.current.peRatio, "CURRENT_METRIC_SHAPE"],
      [(r) => { r.financialMetrics.current.netProfitMargin = "0.1"; }, "CURRENT_METRIC_SHAPE"],
      [(r) => { r.financialMetrics.annual = []; }, "ANNUAL_METRIC_SHAPE"],
      [(r) => delete r.financialMetrics.annual[0].fiscalDate, "ANNUAL_METRIC_SHAPE"],
      [(r) => delete r.financialMetrics.annual[0].returnOnAssets, "ANNUAL_METRIC_SHAPE"],
      [(r) => { r.financialMetrics.annual[0].liabilityToAssetRatio = "0.5"; }, "ANNUAL_METRIC_SHAPE"]
    ];
    const legacy = { ...res.body, recommendation: "Hold", confidence: 70 };
    for (const [mutate, rule] of cases) {
      const report = structuredClone(legacy); mutate(report);
      assert.deepEqual(validateResearchResult(report), { valid: false, rule });
      assert.equal(isResearchResult(report), false);
    }
    const nullable = structuredClone(legacy);
    nullable.financialMetrics.current.peRatio = null;
    nullable.financialMetrics.annual[0].netProfitMargin = null;
    assert.equal(isResearchResult(nullable), true);
    assert.deepEqual(validateResearchResult(null), { valid: false, rule: "REPORT_STRUCTURE" });
  });
});

test("a fully populated corporate report has complete financial coverage but no directional rating", async () => {
  const { indianApiFinancialAdapter } = await import("../src/services/providers/indianApiFinancialAdapter.js");
  const original = indianApiFinancialAdapter.fetchFinancialBundle;
  await withMockedEnvironment({}, async () => {
    indianApiFinancialAdapter.fetchFinancialBundle = async (...args) => {
      const bundle = await original(...args);
      Object.assign(bundle.identity, { exchange: "NSE", exchangeMic: "XNSE", country: "IN", currency: "INR", securityType: "Common Stock", shareClass: "Ordinary", isin: "INE002A01018" });
      Object.assign(bundle.quote, { previousClose: 1340, marketCap: 1000000, sharesOutstanding: 1000, priceTimestamp: "2026-05-01T00:00:00Z", currencySource: "QUOTE_REPORTED" });
      const common = { fiscalDate: "2026-03-31", filingDate: "2026-05-01", periodType: "Annual", reportingPeriodStart: "2025-04-01", reportingPeriodEnd: "2026-03-31", financialYear: 2026, consolidated: true, currency: "INR", currencySource: "STATEMENT_REPORTED" };
      Object.assign(bundle.statements.incomeStatements[0], common, { dilutedShares: 100 });
      Object.assign(bundle.statements.balanceSheets[0], common, { cashAndEquivalents: 500, totalDebt: 300 });
      delete bundle.statements.incomeStatements[0].fieldMetadata;
      delete bundle.statements.balanceSheets[0].fieldMetadata;
      bundle.statements.cashFlowStatements = [{ ...common, operatingCashFlow: 250, capitalExpenditures: -50, freeCashFlow: 200 }];
      return bundle;
    };
    try {
      const res = await dispatchExpress("POST", "/research", { company: "Reliance Industries" });
      assert.equal(res.status, 200);
      assert.equal(res.body.financialData.metadata.completeness.status, "COMPLETE", JSON.stringify(res.body.financialData.metadata.completeness));
      assert.equal(res.body.resolution.financialDataStatus, "COMPLETE");
      assert.equal(res.body.ratingAssessment.coverage.financial.status, "COMPLETE");
      assert.equal(res.body.ratingAssessment.status, "INSUFFICIENT_EVIDENCE");
      assert.equal(res.body.ratingAssessment.rating, null);
    } finally { indianApiFinancialAdapter.fetchFinancialBundle = original; }
  });
});

// Exercise the production provider orchestration without network access.
const withReusableResearch = async (fn, { oldFinance = false, groqUsage, tavilyResults } = {}) => withMockedEnvironment({ groqUsage }, async ({ capturedPrompts }) => {
  clearResearchContextCache();
  env.tavilyApiKey = "synthetic-tavily-key";
  const indianFetch = globalThis.fetch;
  const calls = { industry: 0, stock: 0, tavily: 0 };
  globalThis.fetch = async (url, options) => {
    const parsed = new URL(String(url));
    if (parsed.hostname === "api.tavily.com") {
      calls.tavily++;
      const search = JSON.parse(options.body);
      if (tavilyResults) {
        const results = tavilyResults(search);
        return results === null ? jsonResponse({ error: "synthetic failure" }, 429) : jsonResponse({ results });
      }
      const finance = oldFinance && search.topic === "finance";
      const company = search.query.toUpperCase().includes("ICICI") ? "ICICI Bank" : "HDFC Bank";
      const published = finance ? new Date(Date.now() - 100 * 86400000).toISOString() : new Date().toISOString();
      return jsonResponse({ results: [{ title: `${company} quarterly results`, url: finance ? "https://example.com/bank-finance" : "https://example.com/bank-results", content: `${company} announced quarterly results and business developments.`, score: 0.95, published_date: published }] });
    }
    if (parsed.pathname === "/industry_search") calls.industry++;
    if (parsed.pathname === "/stock") calls.stock++;
    return indianFetch(url, options);
  };
  try { await fn(calls, capturedPrompts); } finally { clearResearchContextCache(); }
});

const dispatchResearchController = async (company = "HDFCBANK.NS") => {
  const response = { status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  const error = await postResearch({ body: { company } }, response, err => err);
  return error instanceof Error ? { status: error.statusCode, body: error } : { status: response.statusCode, body: response.body };
};

test("research context survives local rejection and three manual retries avoid acquisition", async () => {
  await withReusableResearch(async (calls, capturedPrompts) => {
    let now = 0;
    const limiter = createGroqTpmLimiter({ now: () => now });
    limiter.reserveTokens({ tokens: 4500 });
    setGroqTpmLimiter(limiter);
    const first = await dispatchResearchController();
    assert.equal(first.status, 429);
    assert.equal(first.body.code, "GROQ_TPM_CAPACITY_EXCEEDED");
    assert.deepEqual(calls, { industry: 0, stock: 1, tavily: 3 });
    assert.equal(capturedPrompts.length, 0);
    const cached = getCachedResearchContext("HDFCBANK.NS");
    assert.ok(cached);
    const exactReservation = validateGroqRequestBudget({ messages: [{ role: "user", content: buildAnalysisPrompt(cached) }], maxCompletionTokens: 1600 }).totalEstimatedTokens;
    const before = limiter.getState();
    for (let i = 0; i < 3; i++) {
      const retry = await dispatchResearchController();
      assert.equal(retry.status, 429);
      assert.equal(retry.body.code, "GROQ_TPM_CAPACITY_EXCEEDED");
      assert.equal(retry.body.requestedTokens, exactReservation);
      assert.equal(retry.body.retryAfterSeconds, 60);
    }
    assert.deepEqual(limiter.getState(), before);
    assert.deepEqual(calls, { industry: 0, stock: 1, tavily: 3 });
    assert.equal(capturedPrompts.length, 0);
    now = 60000;
    const successful = await dispatchResearchController();
    assert.equal(successful.status, 200);
    assert.equal(successful.body.resolution.financialDataStatus, "PARTIAL");
    assert.equal(capturedPrompts.length, 1);
    assert.deepEqual(calls, { industry: 0, stock: 1, tavily: 3 });
  });
});

test("research context coalesces acquisition and isolates snapshots, identities and expiry", async () => {
  await withReusableResearch(async (calls) => {
    const [a, b] = await Promise.all([getResearchContext("HDFCBANK.NS"), getResearchContext("HDFCBANK.NS")]);
    assert.deepEqual(calls, { industry: 0, stock: 1, tavily: 3 });
    assert.equal(getResearchContextCacheSize(), 1);
    a.financialData.company.name = "CORRUPTED";
    a.externalResearch.results[0].title = "CORRUPTED";
    assert.notEqual(b.financialData.company.name, "CORRUPTED");
    assert.notEqual(getCachedResearchContext("HDFCBANK.NS").externalResearch.results[0].title, "CORRUPTED");
    assert.equal(getCachedResearchContext("500180.BO"), null);
    assert.equal(getCachedResearchContext("RELIANCE.NS"), null);
    const originalNow = Date.now;
    try {
      const base = originalNow(); Date.now = () => base + RESEARCH_CONTEXT_TTL_MS + 1;
      assert.equal(getCachedResearchContext("HDFCBANK.NS"), null);
    } finally { Date.now = originalNow; }
    await getResearchContext("HDFCBANK.NS");
    assert.equal(calls.industry, 0);
    assert.equal(calls.stock, 1);
    assert.equal(calls.tavily, 6);
    clearFinancialCache();
    assert.equal(getCachedResearchContext("HDFCBANK.NS"), null);
  });
});

test("failed research acquisition does not poison a later request", async () => {
  await withReusableResearch(async (calls) => {
    const goodFetch = globalThis.fetch;
    let fail = true;
    globalThis.fetch = async (url, options) => {
      if (fail && new URL(String(url)).pathname === "/stock") return jsonResponse({}, 402);
      return goodFetch(url, options);
    };
    await assert.rejects(getResearchContext("HDFCBANK.NS"));
    assert.equal(getCachedResearchContext("HDFCBANK.NS"), null);
    fail = false;
    const recovered = await getResearchContext("HDFCBANK.NS");
    assert.equal(recovered.ticker, "HDFCBANK.NS");
    assert.ok(getCachedResearchContext("HDFCBANK.NS"));
    assert.equal(calls.stock, 1);
  });
});

test("capacity-blocked correction retains context but never the rejected model text", async () => {
  await withReusableResearch(async (calls) => {
    let now = 0; let generated = 0;
    const limiter = createGroqTpmLimiter({ now: () => now });
    setGroqTpmLimiter(limiter);
    setGroqClient({ chat: { completions: { create: async () => {
      generated++;
      return { choices: [{ message: { content: '{"rejected":"untrusted narrative"}' } }], usage: { total_tokens: 4500 } };
    } } } });
    const first = await dispatchResearchController();
    assert.equal(first.status, 429);
    assert.equal(first.body.code, "GROQ_TPM_CAPACITY_EXCEEDED");
    assert.equal(generated, 1);
    const context = getCachedResearchContext("HDFCBANK.NS");
    assert.ok(context);
    assert.doesNotMatch(JSON.stringify(context), /untrusted narrative/);
    const before = { ...calls };
    const retry = await dispatchResearchController();
    assert.equal(retry.status, 429);
    assert.deepEqual(calls, before);
    assert.equal(generated, 1);
  });
});

test("research context LRU enforces its entry bound", async () => {
  await withReusableResearch(async () => {
    const names = Array.from({ length: 65 }, (_, number) =>
      [..."HDFCBANK"].map((ch, bit) => number & (1 << bit) ? ch.toLowerCase() : ch).join("") + ".NS");
    for (const name of names.slice(0, 64)) await getResearchContext(name);
    assert.equal(getResearchContextCacheSize(), 64);
    assert.ok(getCachedResearchContext(names[0]));
    await getResearchContext(names[64]);
    assert.equal(getResearchContextCacheSize(), 64);
    assert.ok(getCachedResearchContext(names[0]));
    assert.equal(getCachedResearchContext(names[1]), null);
  });
});

test("54-second manual retry reuses an admitted realistic context after capacity recovery", async () => {
  await withReusableResearch(async (calls, capturedPrompts) => {
    const realNow = Date.now;
    let elapsed = 0;
    Date.now = () => realNow() + elapsed;
    const limiter = createGroqTpmLimiter({ now: () => elapsed });
    // Represents an earlier reservation that expires 49 seconds after rejection.
    elapsed = -11000;
    limiter.reserveTokens({ tokens: 4500 });
    elapsed = 0;
    setGroqTpmLimiter(limiter);
    try {
      const first = await dispatchResearchController();
      assert.equal(first.status, 429);
      assert.equal(first.body.code, "GROQ_TPM_CAPACITY_EXCEEDED");
      assert.equal(first.body.retryAfterSeconds, 49);
      assert.deepEqual(calls, { industry: 0, stock: 1, tavily: 3 });
      assert.equal(capturedPrompts.length, 0);
      elapsed = 54000;
      const retry = await dispatchResearchController();
      assert.equal(retry.status, 200);
      assert.deepEqual(calls, { industry: 0, stock: 1, tavily: 3 });
      assert.equal(capturedPrompts.length, 1);
    } finally { Date.now = realNow; }
  });
});

test("cache diagnostics distinguish admission, configuration mismatch and financial invalidation", async () => {
  await withReusableResearch(async () => {
    const originalInfo = logger.info;
    const events = [];
    logger.info = (event, fields) => { if (event === "research_context_cache") events.push(fields); };
    try {
      await getResearchContext("HDFCBANK.NS");
      assert.ok(events.some(e => e.outcome === "success" && e.reason === "admitted"));
      assert.ok(getCachedResearchContext("HDFCBANK.NS"));
      assert.ok(events.some(e => e.outcome === "hit" && e.reason === "reused"));
      const key = env.tavilyApiKey;
      env.tavilyApiKey = "synthetic-other-key";
      assert.equal(getCachedResearchContext("HDFCBANK.NS"), null);
      env.tavilyApiKey = key;
      assert.ok(events.some(e => e.outcome === "miss" && e.reason === "configuration_mismatch"));
      clearFinancialCache();
      assert.equal(getCachedResearchContext("HDFCBANK.NS"), null);
      assert.ok(events.some(e => e.outcome === "expired" && e.reason === "financial_missing"));
      assert.ok(events.every(e => e.processId === process.pid));
      assert.doesNotMatch(JSON.stringify(events), /synthetic|HDFCBANK|example\.com/);
    } finally { logger.info = originalInfo; }
  });
});

test("finance evidence older than the news cutoff remains eligible under its finance deadline", async () => {
  await withReusableResearch(async (calls) => {
    const originalInfo = logger.info;
    const events = [];
    logger.info = (event, fields) => { if (event === "research_context_cache") events.push(fields); };
    try {
      const context = await getResearchContext("HDFCBANK.NS");
      assert.ok(context.externalResearch.results.some(item => item.ageInDays >= 100 && item.isStale === false));
      assert.ok(getCachedResearchContext("HDFCBANK.NS"));
      assert.ok(events.some(e => e.outcome === "success" && e.reason === "admitted"));
      assert.deepEqual(calls, { industry: 0, stock: 1, tavily: 3 });
    } finally { logger.info = originalInfo; }
  }, { oldFinance: true });
});

const syntheticEvidence = (slug, ageDays) => ({
  title: "HDFC Bank quarterly results",
  url: `https://example.com/${slug}`,
  content: "HDFC Bank announced quarterly business developments.",
  score: 0.95,
  ...(ageDays === null ? {} : { published_date: new Date(Date.now() - ageDays * 86400000).toISOString() })
});

test("provider and cache share mixed, stale, undated and deduplicated evidence semantics", async () => {
  await withReusableResearch(async () => {
    const context = await getResearchContext("HDFCBANK.NS");
    const byPath = Object.fromEntries(context.externalResearch.results.map(item => [new URL(item.url).pathname, item]));
    assert.equal(byPath["/fresh-news"].isStale, false);
    assert.equal(byPath["/stale-news"].isStale, true);
    assert.equal(byPath["/fresh-finance"].isStale, false);
    assert.equal(byPath["/stale-finance"].isStale, true);
    assert.equal(byPath["/undated"].publishedDate, null);
    assert.equal(byPath["/undated"].isStale, null);
    assert.equal(Object.hasOwn(byPath["/undated"], "_freshnessDeadline"), false);
    assert.equal(Object.hasOwn(byPath["/stale-news"], "_freshnessDeadline"), false);
    assert.equal(Object.hasOwn(byPath["/stale-finance"], "_freshnessDeadline"), false);
    assert.equal(byPath["/duplicate"].isStale, false);
    assert.equal(context.externalResearch.results.filter(item => item.url.endsWith("/duplicate")).length, 1);
    assert.equal(byPath["/duplicate"]._freshnessDeadline,
      Date.parse(byPath["/duplicate"].publishedDate) + (env.externalResearchFinanceMaxAgeDays + 1) * 86400000);
    assert.ok(getCachedResearchContext("HDFCBANK.NS"));
  }, { tavilyResults: search => search.topic === "news"
    ? [syntheticEvidence("fresh-news", 1), syntheticEvidence("stale-news", 100), syntheticEvidence("undated", null), syntheticEvidence("duplicate", 100)]
    : [syntheticEvidence("fresh-finance", 100), syntheticEvidence("stale-finance", 400), syntheticEvidence("duplicate", 100)] });
});

test("cache expires when an individual news freshness deadline crosses before its TTL", async () => {
  const originalNow = Date.now;
  await withReusableResearch(async () => {
    const context = await getResearchContext("HDFCBANK.NS");
    const item = context.externalResearch.results[0];
    assert.equal(item.isStale, false);
    assert.ok(getCachedResearchContext("HDFCBANK.NS"));
    try {
      Date.now = () => item._freshnessDeadline;
      assert.equal(getCachedResearchContext("HDFCBANK.NS"), null);
    } finally { Date.now = originalNow; }
  }, { tavilyResults: search => search.topic === "news"
    ? [syntheticEvidence("crossing", env.externalResearchNewsMaxAgeDays + 1 - 10 / 86400)] : [] });
});

test("partial qualitative acquisition remains ineligible for context reuse", async () => {
  await withReusableResearch(async () => {
    const context = await getResearchContext("HDFCBANK.NS");
    assert.equal(context.externalResearch.metadata.partialFailure, true);
    assert.equal(getCachedResearchContext("HDFCBANK.NS"), null);
  }, { tavilyResults: search => search.topic === "news" ? null : [syntheticEvidence("partial", 1)] });
});

test("mocked HDFC usage and ICICI mixed-evidence retries reuse eligible acquisition", async () => {
  await withReusableResearch(async (calls, prompts) => {
    let now = 0;
    const limiter = createGroqTpmLimiter({ now: () => now });
    setGroqTpmLimiter(limiter);
    const hdfc = await dispatchResearchController("HDFCBANK.NS");
    assert.equal(hdfc.status, 200);
    assert.equal(limiter.getState().usedTokens, 4771);
    assert.equal(prompts.length, 1);
    const icici = await dispatchResearchController("ICICIBANK.NS");
    assert.equal(icici.status, 429);
    assert.equal(icici.body.code, "GROQ_TPM_CAPACITY_EXCEEDED");
    assert.deepEqual(calls, { industry: 0, stock: 2, tavily: 6 });
    assert.equal(prompts.length, 1);
    const context = getCachedResearchContext("ICICIBANK.NS");
    assert.ok(context);
    assert.ok(context.externalResearch.results.some(item => item.ageInDays >= 100 && item.isStale === false));
    now = 30000;
    const blocked = await dispatchResearchController("ICICIBANK.NS");
    assert.equal(blocked.status, 429);
    assert.deepEqual(calls, { industry: 0, stock: 2, tavily: 6 });
    assert.equal(prompts.length, 1);
    now = 60000;
    const recovered = await dispatchResearchController("ICICIBANK.NS");
    assert.equal(recovered.status, 200);
    assert.deepEqual(calls, { industry: 0, stock: 2, tavily: 6 });
    assert.equal(prompts.length, 2);
    assert.ok(recovered.body.externalResearch.results.every(item => !Object.hasOwn(item, "_freshnessDeadline")));
  }, { oldFinance: true, groqUsage: 4771 });
});

test("F-22 verified HDFC name, exact NSE and BSE and bare input preserve issuer and capability reuse", async () => {
  await withReusableResearch(async (calls) => {
    const cases = [
      ["HDFC Bank", "HDFCBANK.NS", "NSE"],
      [" HDFCBANK.NS ", "HDFCBANK.NS", "NSE"],
      ["hdfcbank.ns", "HDFCBANK.NS", "NSE"],
      ["500180.BO", "500180.BO", "BSE"],
      ["HDFCBANK", "HDFCBANK.NS", "NSE"],
      ["hdfcbank", "HDFCBANK.NS", "NSE"],
      ["500180", "500180.BO", "BSE"]
    ];
    for (const [input, ticker, exchange] of cases) {
      clearFinancialCache(); clearResearchContextCache();
      const before = { ...calls };
      const context = await getResearchContext(input);
      assert.equal(context.ticker, ticker, input);
      assert.equal(context.resolution.exchange, exchange, input);
      assert.equal(context.resolution.canonicalName, "HDFC Bank");
      assert.equal(context.resolution.providerVerified, true);
      assert.equal(context.financialData.metadata.providerIdentity.verified, true);
      assert.equal(calls.industry - before.industry, input.trim().toUpperCase().endsWith(".NS") ? 0 : 1, input);
      assert.equal(calls.stock - before.stock, 1, input);
      assert.equal(calls.tavily - before.tavily, 3, input);
    }
  });
});

test("F-22 financial and research endpoints preserve verified exchange and exact-input cache isolation", async () => {
  await withReusableResearch(async (calls) => {
    const financial = await dispatchExpress("GET", "/financial-data/500180.BO");
    assert.equal(financial.status, 200);
    assert.equal(financial.body.resolution.ticker, "500180.BO");
    assert.equal(financial.body.resolution.exchange, "BSE");
    assert.deepEqual(calls, { industry: 1, stock: 1, tavily: 0 });
    const research = await dispatchResearchController("HDFCBANK.NS");
    assert.equal(research.status, 200);
    assert.equal(research.body.resolution.exchange, "NSE");
    assert.deepEqual(calls, { industry: 1, stock: 2, tavily: 3 });
    assert.ok(getCachedResearchContext("HDFCBANK.NS"));
    assert.equal(getCachedResearchContext("500180.BO"), null);
    const before = { ...calls };
    await getResearchContext("HDFCBANK.NS");
    assert.deepEqual(calls, before);
  });
});

test("F-22 ambiguous, unknown and wrong-exchange resolution stops before qualitative and model calls", async () => {
  await withReusableResearch(async (calls, prompts) => {
    for (const [input, code] of [["HDFC", "AMBIGUOUS_COMPANY"], ["ZZUNKNOWN.NS", "PROVIDER_IDENTITY_MISMATCH"], ["HDFCBANK.BO", "COMPANY_NOT_FOUND"], ["HDFCBANK.X", "COMPANY_NOT_FOUND"]]) {
      const result = await dispatchResearchController(input);
      assert.equal(result.body.code, code, input);
      if (code === "AMBIGUOUS_COMPANY") {
        assert.equal(result.status, 409);
        assert.equal(result.body.candidates.length, 2);
      }
    }
    assert.equal(calls.stock, 1);
    assert.equal(calls.tavily, 0);
    assert.equal(prompts.length, 0);
  });
});

test("F-22I direct NSE research makes one stock request, no discovery, and reuses context", async () => {
  await withReusableResearch(async (calls, prompts) => {
    const result = await dispatchResearchController("HDFCBANK.NS");
    assert.equal(result.status, 200);
    assert.equal(result.body.resolution.matchSource, "indianapi-stock");
    assert.equal(result.body.resolution.canonicalName, "HDFC Bank");
    assert.equal(result.body.resolution.exchange, "NSE");
    assert.equal(result.body.resolution.providerVerified, true);
    assert.deepEqual(calls, { industry: 0, stock: 1, tavily: 3 });
    assert.equal(prompts.length, 1);
    assert.equal(JSON.stringify(result.body).includes("verifiedStock"), false);
    assert.ok(getCachedResearchContext("HDFCBANK.NS"));
    const before = { ...calls };
    await getResearchContext("HDFCBANK.NS");
    assert.deepEqual(calls, before);
  });
});

test("F-22I mismatched direct stock identity prevents qualitative and Groq work", async () => {
  await withReusableResearch(async (calls, prompts) => {
    const result = await dispatchResearchController("NOEXACT.NS");
    assert.equal(result.body.code, "PROVIDER_IDENTITY_MISMATCH");
    assert.equal(result.status, 502);
    assert.deepEqual(calls, { industry: 0, stock: 1, tavily: 0 });
    assert.equal(prompts.length, 0);
    assert.equal(getCachedResearchContext("NOEXACT.NS"), null);
  });
});

test("F-02 name identity survives context expiry, binds exact input and is invalidated by cache and configuration changes", async () => {
  await withReusableResearch(async (calls) => {
    const first = await getResearchContext("HDFC Bank");
    assert.equal(first.ticker, "HDFCBANK.NS");
    assert.deepEqual(calls, { industry: 1, stock: 1, tavily: 3 });
    first.financialData.company.name = "CORRUPTED";
    clearResearchContextCache();
    const warm = await getResearchContext("HDFC Bank");
    assert.notEqual(warm.financialData.company.name, "CORRUPTED");
    assert.deepEqual(calls, { industry: 1, stock: 1, tavily: 6 });
    clearResearchContextCache();
    await getResearchContext("HDFCBANK.NS");
    assert.deepEqual(calls, { industry: 1, stock: 2, tavily: 9 });
    clearResearchContextCache();
    await getResearchContext("500180.BO");
    assert.deepEqual(calls, { industry: 2, stock: 3, tavily: 12 });
    clearResearchContextCache();
    const originalBase = env.indianApiBaseUrl;
    try {
      env.indianApiBaseUrl = "https://synthetic-provider.example";
      await getResearchContext("HDFC Bank");
      assert.deepEqual(calls, { industry: 3, stock: 4, tavily: 15 });
    } finally { env.indianApiBaseUrl = originalBase; }
    clearFinancialCache(); clearResearchContextCache();
    await getResearchContext("HDFC Bank");
    assert.deepEqual(calls, { industry: 4, stock: 5, tavily: 18 });
  });
});

test("F-02 financial endpoint shares concurrent verification and reuses its financial snapshot", async () => {
  await withReusableResearch(async (calls) => {
    const originalFetch = globalThis.fetch;
    let release; let notify;
    const gate = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { notify = resolve; });
    globalThis.fetch = async (url, options) => {
      if (new URL(String(url)).pathname === "/stock") { notify(); await gate; }
      return originalFetch(url, options);
    };
    const one = dispatchExpress("GET", "/financial-data/HDFCBANK.NS");
    await started;
    const two = dispatchExpress("GET", "/financial-data/HDFCBANK.NS");
    await new Promise(resolve => setImmediate(resolve));
    release();
    const [a, b] = await Promise.all([one, two]);
    assert.equal(a.status, 200); assert.equal(b.status, 200);
    assert.deepEqual(calls, { industry: 0, stock: 1, tavily: 0 });
    a.body.data.company.name = "CORRUPTED";
    const warm = await dispatchExpress("GET", "/financial-data/HDFCBANK.NS");
    assert.equal(warm.status, 200);
    assert.notEqual(warm.body.data.company.name, "CORRUPTED");
    assert.deepEqual(calls, { industry: 0, stock: 1, tavily: 0 });
  });
});

test("F-02 failed concurrent resolution is not retained and later verification recovers", async () => {
  await withReusableResearch(async (calls) => {
    const originalFetch = globalThis.fetch;
    let reject = true; let release; let notify;
    const gate = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { notify = resolve; });
    globalThis.fetch = async (url, options) => {
      if (reject && new URL(String(url)).pathname === "/stock") {
        notify(); await gate; return jsonResponse({}, 402);
      }
      return originalFetch(url, options);
    };
    const a = resolveWithFinancialReuse("HDFCBANK.NS");
    await started;
    const b = resolveWithFinancialReuse("HDFCBANK.NS");
    release();
    const results = await Promise.allSettled([a, b]);
    assert.ok(results.every(result => result.status === "rejected" && result.reason.code === "SUBSCRIPTION_REQUIRED"));
    assert.equal(getVerifiedIdentityIndexSize(), 0);
    reject = false;
    const recovered = await getResearchContext("HDFCBANK.NS");
    assert.equal(recovered.ticker, "HDFCBANK.NS");
    assert.equal(calls.stock, 1);
  });
});

test("F-02 identity index has bounded LRU entries tied to the financial cache generation", async () => {
  await withReusableResearch(async (calls) => {
    const names = Array.from({ length: 257 }, (_, number) =>
      [..."HDFCBANK"].map((ch, bit) => number & (1 << bit) ? ch.toLowerCase() : ch).join("") + (number & 256 ? ".ns" : ".NS"));
    for (const input of names) {
      const { resolution, verifiedStock, financialSnapshot, identityKey } = await resolveWithFinancialReuse(input);
      const data = financialSnapshot ?? await getFinancialData(resolution.ticker, { expectedIdentity: resolution, verifiedStock });
      rememberVerifiedIdentity(input, identityKey, resolution, data);
    }
    assert.equal(getVerifiedIdentityIndexSize(), 256);
    assert.ok((await resolveWithFinancialReuse(names[1])).financialSnapshot);
    const before = calls.stock;
    assert.equal((await resolveWithFinancialReuse(names[0])).financialSnapshot, null);
    assert.equal(calls.stock, before + 1);
    clearFinancialCache();
    assert.equal(getVerifiedIdentityIndexSize(), 0);
  });
});

test("F-02 identity reads cannot extend financial expiry", async () => {
  await withReusableResearch(async (calls) => {
    const originalNow = Date.now;
    try {
      await getResearchContext("HDFCBANK.NS");
      clearResearchContextCache();
      Date.now = () => originalNow() + env.financialCacheTtlMs - 1000;
      await getResearchContext("HDFCBANK.NS");
      assert.equal(calls.stock, 1);
      clearResearchContextCache();
      Date.now = () => originalNow() + env.financialCacheTtlMs + 1;
      await getResearchContext("HDFCBANK.NS");
      assert.equal(calls.stock, 2);
    } finally { Date.now = originalNow; }
  });
});

test("F-02 report requests reuse warm context and then warm identity after context expiry", async () => {
  await withReusableResearch(async (calls, prompts) => {
    const cold = await dispatchResearchController("HDFC Bank");
    assert.equal(cold.status, 200);
    assert.deepEqual(calls, { industry: 1, stock: 1, tavily: 3 });
    assert.equal(prompts.length, 1);
    const warm = await dispatchResearchController("HDFC Bank");
    assert.equal(warm.status, 200);
    assert.deepEqual(calls, { industry: 1, stock: 1, tavily: 3 });
    assert.equal(prompts.length, 2);
    clearResearchContextCache();
    const afterContextExpiry = await dispatchResearchController("HDFC Bank");
    assert.equal(afterContextExpiry.status, 200);
    assert.deepEqual(calls, { industry: 1, stock: 1, tavily: 6 });
    assert.equal(prompts.length, 3);
  });
});

const directDeadlineRequest = (timeoutMs, input = "HDFCBANK.NS") => {
  const req = new EventEmitter(); req.body = { company: input };
  const res = new EventEmitter();
  res.status = function(code) { this.statusCode = code; return this; };
  res.json = function(body) { this.body = body; this.writableFinished = true; return this; };
  const state = { req, res, error: null, nextCalls: 0 };
  state.promise = createResearchHandler(timeoutMs)(req, res, error => { state.nextCalls++; state.error = error; });
  return state;
};

test('supplementary observations reach the response separately and never enter the AI prompt', async () => {
  await withReusableResearch(async (_calls, prompts) => {
    const client={execute:async method=>method==='quoteSummary'
      ? {price:{symbol:'HDFCBANK.NS',longName:'HDFC Bank Limited',exchangeName:'NSE',shareClass:'Ordinary'},financialData:{financialCurrency:'INR'}}
      : [{TYPE:'ALL',periodType:'12M',date:new Date('2026-03-31T00:00:00Z'),netIncome:765432123456}]};
    const supplementary=createSupplementaryFinancialService({enabled:()=>true,clientFactory:async()=>client});
    const req=new EventEmitter();req.body={company:'HDFCBANK.NS'};
    const res=new EventEmitter();res.status=function(code){this.statusCode=code;return this;};res.json=function(body){this.body=body;this.writableFinished=true;return this;};
    let error;await createResearchHandler(1000,{supplementary})(req,res,e=>{error=e;});
    assert.equal(error,undefined);assert.equal(res.statusCode,200);
    assert.equal(res.body.supplementaryFinancialData.status,'PARTIAL',JSON.stringify(res.body.supplementaryFinancialData));
    assert.equal(res.body.supplementaryFinancialData.observations.find(x=>x.field==='netIncome').value,765432123456);
    assert.equal(res.body.financialData.financials.netIncome,76025.97*CRORE);
    assert.doesNotMatch(prompts[0],/765432123456/);
  });
});

test('supplementary provider failure leaves primary research successful', async () => {
  await withReusableResearch(async () => {
    const supplementary={get:async()=>{throw Error('synthetic provider failure');}};
    const req=new EventEmitter();req.body={company:'HDFCBANK.NS'};
    const res=new EventEmitter();res.status=function(code){this.statusCode=code;return this;};res.json=function(body){this.body=body;this.writableFinished=true;return this;};
    let error;await createResearchHandler(1000,{supplementary})(req,res,e=>{error=e;});
    assert.equal(error,undefined);assert.equal(res.statusCode,200);assert.equal(res.body.supplementaryFinancialData.status,'UNAVAILABLE');
  });
});

test('research can continue with a verified issuer and a missing annual financial field', async () => {
  await withMockedEnvironment({}, async () => {
    const previous=globalThis.fetch;
    globalThis.fetch=async (...args)=>{
      const url=new URL(String(args[0]));
      if(url.pathname==='/stock'){
        const payload=buildHdfcPayload();
        payload.financials[0].stockFinancialMap.INC=payload.financials[0].stockFinancialMap.INC.filter(item=>item.key!=='DilutedEPSExcludingExtraOrdItems');
        return jsonResponse(payload);
      }
      return previous(...args);
    };
    const result=await dispatchResearchController('HDFCBANK.NS');
    assert.equal(result.status,200,JSON.stringify(result.body));
    assert.equal(result.body.resolution.financialDataStatus,'INCOMPLETE');
    assert.equal(result.body.ratingAssessment.status, "INSUFFICIENT_EVIDENCE");
    assert.equal(result.body.ratingAssessment.coverage.financial.status, "INCOMPLETE");
    assert.ok(result.body.ratingAssessment.reasons.includes("CORE_FINANCIAL_DATA_INCOMPLETE"));
    assert.equal(result.body.valuationAssessment.methods.length, 7);
    assert.equal(result.body.valuationAssessment.methods.find(method => method.method === 'PE_RELATIVE').status, 'UNAVAILABLE');
    assert.equal(result.body.financialData.financials.eps,null);
    assert.equal(result.body.financialMetrics.current.peRatio,null);
  });
});

test("deadline expiration of one consumer does not cancel shared acquisition for another", async () => {
  await withReusableResearch(async (calls, prompts) => {
    const base = globalThis.fetch;
    let release, notify;
    const gate = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { notify = resolve; });
    globalThis.fetch = async (url, options) => {
      if (new URL(String(url)).pathname === "/stock") { notify(); await gate; }
      return base(url, options);
    };
    const first = directDeadlineRequest(30);
    await started;
    const second = directDeadlineRequest(1000);
    await new Promise(resolve => setTimeout(resolve, 50));
    await first.promise;
    assert.equal(first.error?.code, "REQUEST_TIMEOUT");
    assert.equal(first.nextCalls, 1);
    release();
    await second.promise;
    assert.equal(second.res.statusCode, 200);
    assert.equal(second.nextCalls, 0);
    assert.deepEqual(calls, { industry: 0, stock: 1, tavily: 3 });
    assert.equal(prompts.length, 1);
    assert.ok(getCachedResearchContext("HDFCBANK.NS"));
  });
});

test("premature response close cancels a consumer without sending an error or starting Groq", async () => {
  await withReusableResearch(async (_calls, prompts) => {
    const base = globalThis.fetch;
    let release, notify;
    const gate = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { notify = resolve; });
    globalThis.fetch = async (url, options) => {
      if (new URL(String(url)).pathname === "/stock") { notify(); await gate; }
      return base(url, options);
    };
    const request = directDeadlineRequest(1000);
    await started;
    request.res.emit("close");
    await request.promise;
    assert.equal(request.nextCalls, 0);
    assert.equal(request.res.body, undefined);
    assert.equal(prompts.length, 0);
    release();
    await new Promise(resolve => setTimeout(resolve, 20));
  });
});

test("expired generation cannot begin a validation correction", async () => {
  await withReusableResearch(async () => {
    let calls = 0, release, notify;
    const started = new Promise(resolve => { notify = resolve; });
    setGroqClient({ chat: { completions: { create: async () => {
      calls++; notify(); return await new Promise(resolve => { release = resolve; });
    } } } });
    const request = directDeadlineRequest(1000);
    await started;
    await new Promise(resolve => setTimeout(resolve, 1050));
    await request.promise;
    assert.equal(request.error?.code, "REQUEST_TIMEOUT");
    release({ choices: [{ message: { content: "{}" } }], usage: { total_tokens: 100 } });
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(calls, 1);
    assert.equal(request.res.body, undefined);
  });
});

test("consumer deadline during financial acquisition does not start Groq", async () => {
  await withReusableResearch(async (_calls, prompts) => {
    const { indianApiFinancialAdapter } = await import("../src/services/providers/indianApiFinancialAdapter.js");
    const original = indianApiFinancialAdapter.fetchFinancialBundle;
    let release, notify;
    const gate = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { notify = resolve; });
    indianApiFinancialAdapter.fetchFinancialBundle = async (...args) => { notify(); await gate; return original(...args); };
    try {
      const request = directDeadlineRequest(150);
      await started;
      await new Promise(resolve => setTimeout(resolve, 175));
      await request.promise;
      assert.equal(request.error?.code, "REQUEST_TIMEOUT");
      assert.equal(prompts.length, 0);
      release();
      await new Promise(resolve => setTimeout(resolve, 20));
    } finally { indianApiFinancialAdapter.fetchFinancialBundle = original; }
  });
});

test("consumer deadline during qualitative research does not start Groq", async () => {
  await withReusableResearch(async (_calls, prompts) => {
    const { tavilyResearchProvider } = await import("../src/services/providers/tavilyResearchProvider.js");
    const original = tavilyResearchProvider.searchCompanyResearch;
    let release, notify;
    const gate = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { notify = resolve; });
    tavilyResearchProvider.searchCompanyResearch = async (...args) => { notify(); await gate; return original.apply(tavilyResearchProvider, args); };
    try {
      const request = directDeadlineRequest(150);
      await started;
      await new Promise(resolve => setTimeout(resolve, 175));
      await request.promise;
      assert.equal(request.error?.code, "REQUEST_TIMEOUT");
      assert.equal(prompts.length, 0);
      release();
      await new Promise(resolve => setTimeout(resolve, 20));
    } finally { tavilyResearchProvider.searchCompanyResearch = original; }
  });
});

const supplementaryFixture = () => ({provider:'YAHOO_FINANCE',status:'PARTIAL',reason:null,identity:{symbol:'HDFCBANK.NS',issuerName:'HDFC Bank Limited',exchange:'NSE',assurance:'PROVIDER_COMPARISON_ONLY'},retrievedAt:'2026-12-11T00:00:00.000Z',reportedFinancialCurrency:'INR',observations:[{provider:'YAHOO_FINANCE',field:'netIncome',sourceModule:'fundamentalsTimeSeries',observationDate:'2026-03-31',reportingPeriod:'ANNUAL',currency:null,monetaryScale:'UNKNOWN',accountingBasis:'UNKNOWN',definitionStatus:'UNVERIFIED',retrievedAt:'2026-12-11T00:00:00.000Z',availability:'PRESENT',value:123,calculationEligible:false}]});
const qualitativeResponse = () => ({choices:[{message:{content:JSON.stringify({overview:'An established bank.',industry:'Banking',strengths:['Diversified operations'],risks:['Credit risk'],fundamentalAssessment:{businessQuality:'Established operations.',competitiveAdvantage:'Broad network.',financialHealth:'Capital position is monitored.'},keyCatalysts:['Business growth'],keyConcerns:['Credit costs'],investmentThesis:'Balanced prospects.',bullCase:'Improving conditions.',bearCase:'Weaker conditions.',recommendation:'Hold',confidence:50,reasoning:'Balanced assessment.'})}}]});
const supplementaryRequest = (supplementary, timeoutMs=900) => {
  const req=new EventEmitter();req.body={company:'HDFCBANK.NS'};
  const res=new EventEmitter();res.status=function(code){this.statusCode=code;return this;};res.json=function(body){this.body=body;this.writableFinished=true;return this;};
  const state={req,res,error:null,nextCalls:0};state.promise=createResearchHandler(timeoutMs,{supplementary})(req,res,e=>{state.error=e;state.nextCalls++;});return state;
};

test('F27 retains a timely supplementary result after the acquisition timer expires during generation', async () => {
  await withReusableResearch(async () => {
    let acquisitionSignal, resolveGeneration, started;
    const generationStarted=new Promise(resolve=>{started=resolve;});
    setGroqClient({chat:{completions:{create:async()=>{started();return await new Promise(resolve=>{resolveGeneration=resolve;});}}}});
    const request=supplementaryRequest({get:async({signal})=>{acquisitionSignal=signal;return supplementaryFixture();}});
    await generationStarted;
    await new Promise(resolve=>setTimeout(resolve,650));
    assert.equal(acquisitionSignal.aborted,true);
    resolveGeneration(qualitativeResponse());await request.promise;
    assert.equal(request.error,null);assert.equal(request.res.statusCode,200);
    assert.equal(request.res.body.supplementaryFinancialData.status,'PARTIAL');
    assert.equal(request.res.body.supplementaryFinancialData.observations[0].value,123);
  });
});

test('F27 supplementary timeout is settled before slow generation and late success is ignored', async () => {
  await withReusableResearch(async () => {
    let release,resolveGeneration,started;const generationStarted=new Promise(resolve=>{started=resolve;});
    setGroqClient({chat:{completions:{create:async()=>{started();return await new Promise(resolve=>{resolveGeneration=resolve;});}}}});
    const request=supplementaryRequest({get:async()=>await new Promise(resolve=>{release=resolve;})});
    await generationStarted;await new Promise(resolve=>setTimeout(resolve,650));
    release(supplementaryFixture());resolveGeneration(qualitativeResponse());await request.promise;
    assert.equal(request.error,null);assert.equal(request.res.statusCode,200);
    assert.equal(request.res.body.supplementaryFinancialData.reason,'TIMEOUT');
    assert.deepEqual(request.res.body.supplementaryFinancialData.observations,[]);
  });
});

test('F27 supplementary failure leaves successful research available', async () => {
  await withReusableResearch(async () => {
    const request=supplementaryRequest({get:async()=>{throw Error('synthetic');}});
    await request.promise;assert.equal(request.error,null);assert.equal(request.res.statusCode,200);
    assert.equal(request.res.body.supplementaryFinancialData.reason,'PROVIDER_UNAVAILABLE');
  });
});

test('F27 client disconnection cancels supplementary work and suppresses the response', async () => {
  await withReusableResearch(async () => {
    let acquisitionSignal,release,notify;const started=new Promise(resolve=>{notify=resolve;});
    setGroqClient({chat:{completions:{create:async()=>{notify();return await new Promise(resolve=>{release=resolve;});}}}});
    const request=supplementaryRequest({get:async({signal})=>{acquisitionSignal=signal;return await new Promise(()=>{});}});
    await started;request.res.emit('close');await request.promise;
    assert.equal(acquisitionSignal.aborted,true);assert.equal(request.res.body,undefined);assert.equal(request.nextCalls,0);
    release(qualitativeResponse());
  });
});

test('F27 overall request deadline cancels supplementary acquisition without a response', async () => {
  await withReusableResearch(async () => {
    let acquisitionSignal,release,notify;const started=new Promise(resolve=>{notify=resolve;});
    setGroqClient({chat:{completions:{create:async()=>{notify();return await new Promise(resolve=>{release=resolve;});}}}});
    const request=supplementaryRequest({get:async({signal})=>{acquisitionSignal=signal;return await new Promise(()=>{});}},700);
    await started;await new Promise(resolve=>setTimeout(resolve,730));await request.promise;
    assert.equal(acquisitionSignal.aborted,true);assert.equal(request.error?.code,'REQUEST_TIMEOUT');assert.equal(request.res.body,undefined);
    release(qualitativeResponse());
  });
});

test("optional peer endpoint reuses research identity, stock payload and warm peer snapshot", async () => {
  await withMockedEnvironment({}, async ({ capturedPrompts }) => {
    const research = await dispatchExpress("POST", "/research", { company: "HDFCBANK.NS" }, {}, "127.0.0.2");
    assert.equal(research.status, 200);
    const fixtureFetch = globalThis.fetch;
    const paths = [];
    globalThis.fetch = async (url, ...args) => {
      paths.push(new URL(url).pathname);
      return fixtureFetch(url, ...args);
    };
    const body = { company: "HDFCBANK.NS", peers: ["ICICIBANK.NS", "HDFC"] };
    for (let run = 0; run < 2; run++) {
      const response = await dispatchExpress("POST", "/peer-comparison", body, {}, "127.0.0.2");
      assert.equal(response.status, 200);
      assert.equal(response.body.primary.identity.ticker, research.body.ticker);
      assert.equal(response.body.peers[0].identity.ticker, "ICICIBANK.NS");
      assert.equal(response.body.peers[1].status, "AMBIGUOUS");
      assert.ok(response.body.peers[1].candidates.length >= 2);
      assert.equal(response.body.metrics.bankingOperatingIncome.benchmark, null);
    }
    assert.equal(paths.filter(path => path === "/stock").length, 1);
    assert.ok(paths.every(path => path === "/stock" || path === "/industry_search"));
    assert.equal(capturedPrompts.length, 1);
  });
});

test("research publishes attributed governance references and degrades when evidence is absent", async () => {
  const publishedDate = new Date().toISOString();
  const title = "HDFC Bank: Auditor change and alleged disclosure failures";
  await withReusableResearch(async (calls, capturedPrompts) => {
    const response = await dispatchResearchController();
    assert.equal(response.status, 200);
    assert.equal(response.body.governanceAssessment.status, "PARTIAL");
    assert.deepEqual(response.body.governanceAssessment.evidence, [{
      sourceRef: "externalResearch.results[0]",
      topics: ["AUDITOR_AND_OPINION", "DISCLOSURE_AND_TRANSPARENCY"],
      classification: "UNCONFIRMED_CLAIM"
    }]);
    const [source] = response.body.externalResearch.results;
    assert.equal(source.title, title);
    assert.equal(source.url, "https://example.com/bank-auditor");
    assert.equal(source.publishedDate, publishedDate);
    assert.ok(response.body.externalResearch.metadata.retrievedAt);
    assert.equal(Object.hasOwn(source, "content"), false);
    assert.equal(calls.stock, 1);
    assert.equal(calls.tavily, 3);
    assert.equal(capturedPrompts.length, 1);
  }, { tavilyResults: () => [{
    title, url: "https://example.com/bank-auditor", content: "HDFC Bank is named in a report.", score: 0.98, published_date: publishedDate
  }] });

  await withReusableResearch(async (_calls, capturedPrompts) => {
    const response = await dispatchResearchController();
    assert.equal(response.status, 200);
    assert.equal(response.body.externalResearch, null);
    assert.equal(response.body.governanceAssessment.status, "UNAVAILABLE");
    assert.equal(capturedPrompts.length, 1);
  }, { tavilyResults: () => null });
});
