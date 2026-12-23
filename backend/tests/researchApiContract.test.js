import test from "node:test";
import assert from "node:assert/strict";

import { env } from "../src/config/env.js";
import { AppError } from "../src/utils/appError.js";
import { getHealth } from "../src/controllers/healthController.js";
import { validateResearchRequest } from "../src/middleware/validateResearchRequest.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import { notFoundHandler } from "../src/middleware/notFound.js";
import { resolveCompany } from "../src/services/companyResolution/companyResolutionService.js";

const createMockRes = () => {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    }
  };
  return res;
};

test("GET /health contract returns 200 OK", () => {
  const res = createMockRes();
  getHealth({}, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.status, "OK");
});

test("validateResearchRequest accepts valid input and rejects empty, non-string, oversized, and control-char inputs", () => {
  const runValidation = (body) => {
    const req = { body };
    let capturedErr = null;
    validateResearchRequest(req, {}, (err) => {
      capturedErr = err ?? null;
    });
    return { req, err: capturedErr };
  };

  // Valid trimmed input
  const valid = runValidation({ company: "  Apple  " });
  assert.equal(valid.err, null);
  assert.equal(valid.req.body.company, "Apple");

  // Empty, whitespace, non-string, oversized, control chars
  for (const badBody of [
    null,
    [],
    {},
    { company: "" },
    { company: "   " },
    { company: 123 },
    { company: "A".repeat(101) },
    { company: "Apple\u0000" }
  ]) {
    const result = runValidation(badBody);
    assert.ok(result.err instanceof AppError);
    assert.equal(result.err.statusCode, 400);
  }
});

test("errorHandler enforces safe status codes, public error codes, candidates, missingFields, and secret redaction", () => {
  // 1. 409 AMBIGUOUS_COMPANY preserves sanitized candidate summaries
  const ambigErr = new AppError("Ambiguous", 409, "AMBIGUOUS_COMPANY");
  ambigErr.candidates = [
    { canonicalName: "Infosys Limited", ticker: "INFY.NS", exchange: "NSE", shareClass: null }
  ];
  const resAmbig = createMockRes();
  errorHandler(ambigErr, {}, resAmbig, () => {});
  assert.equal(resAmbig.statusCode, 409);
  assert.equal(resAmbig.body.code, "AMBIGUOUS_COMPANY");
  assert.equal(resAmbig.body.candidates.length, 1);
  assert.equal(resAmbig.body.candidates[0].ticker, "INFY.NS");

  // 2. 502 FINANCIAL_DATA_INCOMPLETE preserves ticker & missingFields
  const incErr = new AppError("Incomplete", 502, "FINANCIAL_DATA_INCOMPLETE");
  incErr.ticker = "AAPL";
  incErr.missingFields = ["market.price"];
  const resInc = createMockRes();
  errorHandler(incErr, {}, resInc, () => {});
  assert.equal(resInc.statusCode, 502);
  assert.equal(resInc.body.code, "FINANCIAL_DATA_INCOMPLETE");
  assert.equal(resInc.body.ticker, "AAPL");
  assert.deepEqual(resInc.body.missingFields, ["market.price"]);

  // 2b. 422 UNSUPPORTED_MARKET preserves recognizedCompany & recognizedTicker
  const unsupErr = new AppError(
    'Company "Apple Inc." (AAPL) is outside the supported Indian market. V1 supports Indian NSE/BSE equities through IndianAPI only.',
    422,
    "UNSUPPORTED_MARKET"
  );
  unsupErr.recognizedCompany = "Apple Inc.";
  unsupErr.recognizedTicker = "AAPL";
  const resUnsup = createMockRes();
  errorHandler(unsupErr, {}, resUnsup, () => {});
  assert.equal(resUnsup.statusCode, 422);
  assert.equal(resUnsup.body.status, "ERROR");
  assert.equal(resUnsup.body.code, "UNSUPPORTED_MARKET");
  assert.equal(resUnsup.body.recognizedCompany, "Apple Inc.");
  assert.equal(resUnsup.body.recognizedTicker, "AAPL");

  // 3. 404 notFoundHandler
  let notFoundErr = null;
  notFoundHandler({ originalUrl: "/unknown-route" }, {}, (err) => {
    notFoundErr = err;
  });
  const res404 = createMockRes();
  errorHandler(notFoundErr, {}, res404, () => {});
  assert.equal(res404.statusCode, 404);
  assert.equal(res404.body.status, "ERROR");

  // 4. Secret redaction (gsk_..., apikey=..., env keys)
  const originalGroq = env.groqApiKey;
  env.groqApiKey = "gsk_test_secret_999";
  try {
    const secretErr = new AppError("Failed with gsk_test_secret_999 and apikey=fmp_12345", 502, "UPSTREAM_ERROR");
    const resSecret = createMockRes();
    errorHandler(secretErr, {}, resSecret, () => {});
    assert.equal(resSecret.body.message.includes("gsk_test_secret_999"), false);
    assert.equal(resSecret.body.message.includes("fmp_12345"), false);
    assert.ok(resSecret.body.message.includes("[REDACTED]"));
  } finally {
    env.groqApiKey = originalGroq;
  }

  // 5. Malformed JSON body (400) and entity too large (413)
  const resJson = createMockRes();
  errorHandler({ type: "entity.parse.failed", status: 400 }, {}, resJson, () => {});
  assert.equal(resJson.statusCode, 400);

  const resLarge = createMockRes();
  errorHandler({ type: "entity.too.large", status: 413 }, {}, resLarge, () => {});
  assert.equal(resLarge.statusCode, 413);
});

test("Step 3: errorHandler preserves NSE/BSE tickers on AMBIGUOUS_COMPANY candidates across live-shaped Reliance ambiguity and edge cases", async () => {
  // 1. Direct serialization of NSE+BSE, NSE-only, BSE-only, and missing ticker/exchange candidates
  const ambigErr = new AppError('Company input "reliance" matched multiple IndianAPI candidates.', 409, "AMBIGUOUS_COMPANY");
  ambigErr.candidates = [
    { canonicalName: "Reliance Industries", ticker: null, exchange: null, nseTicker: "RELIANCE.NS", bseTicker: "500325.BO", shareClass: null },
    { canonicalName: "Reliance NSE Only", ticker: null, exchange: null, nseTicker: "RELNSE.NS", bseTicker: null, shareClass: null },
    { canonicalName: "Reliance BSE Only", ticker: null, exchange: null, nseTicker: null, bseTicker: "500999.BO", shareClass: null },
    { canonicalName: "Unlisted Candidate", ticker: null, exchange: null, nseTicker: null, bseTicker: null, shareClass: null }
  ];
  const resAmbig = createMockRes();
  errorHandler(ambigErr, {}, resAmbig, () => {});
  assert.equal(resAmbig.statusCode, 409);
  assert.equal(resAmbig.body.code, "AMBIGUOUS_COMPANY");
  assert.deepEqual(resAmbig.body.candidates, [
    {
      canonicalName: "Reliance Industries",
      ticker: "RELIANCE.NS",
      exchange: "NSE",
      nseTicker: "RELIANCE.NS",
      bseTicker: "500325.BO",
      shareClass: null
    },
    {
      canonicalName: "Reliance NSE Only",
      ticker: "RELNSE.NS",
      exchange: "NSE",
      nseTicker: "RELNSE.NS",
      shareClass: null
    },
    {
      canonicalName: "Reliance BSE Only",
      ticker: "500999.BO",
      exchange: "BSE",
      bseTicker: "500999.BO",
      shareClass: null
    },
    {
      canonicalName: "Unlisted Candidate",
      ticker: null,
      exchange: null,
      shareClass: null
    }
  ]);

  // 2. End-to-end resolveCompany("reliance") -> errorHandler serialization
  const originalFetch = globalThis.fetch;
  const originalKey = env.indianApiApiKey;
  const originalBase = env.indianApiBaseUrl;
  env.indianApiApiKey = "test-key";
  env.indianApiBaseUrl = "https://stock.indianapi.in";

  try {
    globalThis.fetch = async (url) => {
      const parsed = new URL(String(url));
      if (parsed.pathname === "/industry_search") {
        return new Response(
          JSON.stringify([
            { id: "1", commonName: "Reliance Industries", exchangeCodeNsi: "RELIANCE", exchangeCodeBse: "500325" },
            { id: "2", commonName: "Reliance Power", exchangeCodeNsi: "RPOWER", exchangeCodeBse: "532939" }
          ]),
          { status: 200 }
        );
      }
      return new Response("[]", { status: 200 });
    };

    let caughtErr = null;
    try {
      await resolveCompany("reliance");
    } catch (err) {
      caughtErr = err;
    }
    assert.ok(caughtErr);
    const resReliance = createMockRes();
    errorHandler(caughtErr, {}, resReliance, () => {});
    assert.equal(resReliance.statusCode, 409);
    assert.equal(resReliance.body.code, "AMBIGUOUS_COMPANY");
    assert.equal(resReliance.body.candidates.length, 2);
    assert.equal(resReliance.body.candidates[0].ticker, "RELIANCE.NS");
    assert.equal(resReliance.body.candidates[0].nseTicker, "RELIANCE.NS");
    assert.equal(resReliance.body.candidates[0].bseTicker, "500325.BO");
    assert.equal(resReliance.body.candidates[1].ticker, "RPOWER.NS");
    assert.equal(resReliance.body.candidates[1].bseTicker, "532939.BO");
  } finally {
    globalThis.fetch = originalFetch;
    env.indianApiApiKey = originalKey;
    env.indianApiBaseUrl = originalBase;
  }
});
