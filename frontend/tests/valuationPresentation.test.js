import assert from "node:assert/strict";
import test from "node:test";
import { valuationPresentation } from "../src/components/dashboard/valuation/valuationPresentation.js";
import { reportPresentation } from "../src/components/dashboard/reportPresentation.js";
// Captured from assessValuation on offline corporate, bank and negative EPS snapshots.
import methods from "./valuationMethods.json" with { type: "json" };

function fixture(bank = false) {
  const ticker = "TEST.NS";
  const meta = { unit: "CURRENCY_PER_SHARE", currency: "INR", scale: "FULL", scaleVerification: "VERIFIED" };
  return {
    ticker, resolution: { ticker, providerVerified: true, financialDataStatus: "COMPLETE" },
    recommendation: null, confidence: null, ratingAssessment: { status: "INSUFFICIENT_EVIDENCE" },
    financialData: {
      company: { ticker, issuerType: bank ? "BANK" : "CORPORATE" },
      metadata: { source: "IndianAPI", providerIdentity: { verified: true, ticker, provider: "IndianAPI" },
        completeness: { complete: true, status: "COMPLETE" } },
      market: { price: 100, currency: "INR", priceTimestamp: null, fieldMetadata: { price: { ...meta } } },
      financials: { eps: 5, fieldMetadata: { eps: { ...meta } }, annualPeriods: [{
        fiscalDate: "2026-03-31", periodType: "Annual", currency: "INR", reportingBasis: "UNKNOWN",
        eps: 5, fieldMetadata: { eps: { ...meta } }
      }] }
    },
    financialMetrics: { current: { peRatio: 20 } },
    valuationAssessment: { classification: null, methods: structuredClone(methods.corp.map(m =>
      (bank && methods.bankChanges.find(b => b.method === m.method)) || m)) }
  };
}

test("corporate annual P/E is partial evidence with no assumed time, basis or rating", () => {
  const r = fixture();
  const before = structuredClone(r);
  const { metric, rows } = valuationPresentation(r);
  assert.deepEqual(metric, { multiple: "20.00×", price: "100.00", eps: "5.00", timestamp: "Time unavailable",
    end: "2026-03-31", basis: "Unknown reporting basis" });
  assert.equal(rows.length, 7);
  assert.equal(rows[0].status, "Partial evidence");
  assert.match(rows[0].needs, /benchmark/);
  assert.equal(rows[5].status, "Unavailable");
  assert.equal(rows[6].status, "Not applicable");
  assert.equal(reportPresentation(r).rating, "Unrated");
  assert.equal(reportPresentation(r).confidence, "Unavailable");
  assert.deepEqual(r, before);
});

test("banks retain P/E eligibility but exclude EV/EBITDA and conventional corporate DCF", () => {
  const { metric, rows } = valuationPresentation(fixture(true));
  assert.equal(metric.multiple, "20.00×");
  assert.deepEqual(rows.filter(row => row.status === "Not applicable").map(row => row.title),
    ["Enterprise value to EBITDA", "Discounted cash flow"]);
  assert.equal(rows[6].status, "Unavailable");
  assert.match(rows[6].needs, /banking benchmark/);
});

test("absent assessment cannot be filled from financial coverage or a current metric", () => {
  const r = fixture();
  delete r.valuationAssessment;
  assert.match(valuationPresentation(r).notice, /does not include/);
  assert.equal(valuationPresentation(r).metric, undefined);
});

test("unavailable EPS preserves the missing prerequisites and never exposes a multiple", () => {
  for (const eps of [0, -1]) {
    const r = fixture();
    r.valuationAssessment.methods[0] = methods.negativeEPS;
    r.financialData.financials.eps = r.financialData.financials.annualPeriods[0].eps = eps;
    r.financialMetrics.current.peRatio = null;
    const view = valuationPresentation(r);
    assert.equal(view.metric, null);
    assert.match(view.rows[0].needs, /positive annual earnings/);
    assert.equal(view.rows[0].status, "Unavailable");
    assert.equal(r.financialData.financials.eps, eps);
  }
});

test("a missing, nonpositive or invalid metric cannot be reconstructed from inputs", () => {
  for (const pe of [undefined, null, 0, -2, NaN, Infinity]) {
    const r = fixture();
    r.financialMetrics.current.peRatio = pe;
    assert.equal(valuationPresentation(r).metric, undefined);
  }
});

test("the returned multiple is formatted directly, with separate price and annual dates", () => {
  const r = fixture();
  r.financialData.market.price = 95.617;
  r.financialMetrics.current.peRatio = 19.1234;
  r.financialData.market.priceTimestamp = "2026-06-30T07:15:00.000Z";
  const { metric } = valuationPresentation(r);
  assert.equal(metric.multiple, "19.12×");
  assert.equal(metric.timestamp, "2026-06-30 07:15:00 UTC");
  assert.equal(metric.end, "2026-03-31");
});

test("supplementary references and Yahoo observations cannot change displayed evidence", () => {
  const r = fixture();
  const before = valuationPresentation(r);
  r.supplementaryFinancialData = { observations: [{ provider: "YAHOO_FINANCE", field: "priceToBook",
    value: 999, calculationEligible: false }] };
  r.valuationAssessment.methods[1].providerObservationReferences = ["supplementaryFinancialData.observations[0]"];
  assert.deepEqual(valuationPresentation(r), before);
});

test("contradictory evidence or undocumented classifications degrade locally", () => {
  for (const mutate of [
    r => r.valuationAssessment.classification = "FAIR",
    r => r.valuationAssessment.methods[0].classification = "FAIR",
    r => r.valuationAssessment.methods[0].resultRef = "financialMetrics.annual[0].peRatio",
    r => r.valuationAssessment.methods[0].periodEnd = "2026-02-30",
    r => r.valuationAssessment.methods[0].source = "NONE",
    r => r.valuationAssessment.methods[1].limitations = ["unknown-code"],
    r => r.valuationAssessment.methods[2] = r.valuationAssessment.methods[1],
    r => r.financialData.metadata.providerIdentity.verified = false,
    r => r.financialData.market.currency = "USD",
    r => r.financialData.market.fieldMetadata.price.unit = "CURRENCY",
    r => r.financialData.financials.annualPeriods[0].periodType = "Quarterly",
    r => r.financialData.financials.annualPeriods[0].fieldMetadata.eps.scale = "UNKNOWN",
    r => r.financialData.financials.eps = 0,
    r => r.financialData.market.price = -1
  ]) {
    const r = fixture();
    mutate(r);
    assert.match(valuationPresentation(r).notice, /could not be verified/);
  }
});
