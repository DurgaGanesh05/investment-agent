import test from "node:test";
import assert from "node:assert/strict";
import { buildAnalysisPrompt, formatVerifiedFinancialContext, formatCanonicalFinancialFacts } from "../src/prompts/researchPrompts.js";
import { buildVerifiedFacts, validateFinancialCandidates } from "../src/utils/researchIntegrity.js";
import { buildMeasurementFixtures } from "./fixtures/promptMeasurementFixtures.js";

const readProjection = (data, metrics) => {
  const prompt = buildAnalysisPrompt({ company: data.company.name, financialData: data, financialMetrics: metrics, externalResearch: null });
  const financial = JSON.parse(prompt.split("Backend-verified financial data:\n")[1].split("\nFINANCIAL DATA INTEGRITY RULES:")[0]);
  const derived = JSON.parse(prompt.split("VERIFIED DERIVED FINANCIAL METRICS:\n")[1].split("\nDERIVED METRICS INTEGRITY RULES:")[0]);
  return { financial, derived, prompt };
};
const expandPaths = (groups) => Array.isArray(groups) ? groups : Object.entries(groups).flatMap(([prefix, fields]) => fields.map((field) => `${prefix}.${field}`));

test("prompt projection preserves corporate and bank financial values, period associations and authoritative inputs", async () => {
  const fixtures = await buildMeasurementFixtures();
  for (const f of fixtures.filter((item) => ["corporate_partial_three_evidence", "bank_partial_three_evidence", "corporate_complete_no_evidence", "corporate_five_year_history"].includes(item.id))) {
    const beforeData = structuredClone(f.data), beforeMetrics = structuredClone(f.metrics);
    const facts = buildVerifiedFacts(f.data, f.metrics);
    const { financial, derived } = readProjection(f.data, f.metrics);
    assert.equal(financial.company.name, f.data.company.name);
    assert.equal(financial.company.ticker, f.data.company.ticker);
    assert.equal(financial.company.issuerType, f.data.company.issuerType);
    assert.equal(financial.metadata.completeness.status, f.data.metadata.completeness.status);
    assert.deepEqual(expandPaths(financial.metadata.completeness.missingOptionalFields).sort(), [...f.data.metadata.completeness.missingOptionalFields].sort());
    const old = JSON.parse(formatVerifiedFinancialContext(f.data, 0));
    assert.equal(financial.financials.annualPeriods.length, Math.min(3, f.data.financials.annualPeriods.length));
    for (const [index, period] of financial.financials.annualPeriods.entries()) {
      const prior = old.financials.annualPeriods[index];
      assert.equal(period.fiscalDate, prior.fiscalDate);
      assert.equal(period.reportingBasis, prior.reportingBasis);
      assert.equal(period.consolidated, prior.consolidated);
      assert.deepEqual(period.unitSummary, prior.unitSummary);
      for (const [key, value] of Object.entries(prior)) {
        if (["incomeStatement", "balanceSheet", "cashFlowStatement", "unitSummary"].includes(key)) continue;
        assert.deepEqual(period[key], value, `${f.id} ${key}`);
      }
      for (const key of ["incomeStatement", "balanceSheet", "cashFlowStatement"]) {
        if (prior[key] && period.statementDatesAndTypesMatchPeriod) {
          assert.equal(prior[key].fiscalDate, period.fiscalDate);
          assert.equal(prior[key].periodType, period.periodType);
          assert.equal(period[key].consolidated, prior[key].consolidated);
          if (Object.hasOwn(prior[key], "usable")) assert.equal(period[key].usable, prior[key].usable);
        } else assert.deepEqual(period[key], prior[key]);
      }
    }
    assert.deepEqual(derived.current, f.metrics.current);
    assert.deepEqual(derived.annual, f.metrics.annual.slice(0, 3));
    assert.deepEqual(derived.metricMetadata, { current: f.metrics.metricMetadata.current, annual: f.metrics.metricMetadata.annual.slice(0, 3) });
    assert.deepEqual(f.data, beforeData);
    assert.deepEqual(f.metrics, beforeMetrics);
    assert.deepEqual(buildVerifiedFacts(f.data, f.metrics), facts);
    assert.equal(typeof formatCanonicalFinancialFacts(f.data, f.metrics), "string");
    assert.equal(validateFinancialCandidates("The net interest margin (NIM) was 4.1%.", facts).valid, false);
  }
});

test("prompt projection keeps null, zero, missing, unknown basis and differing statement references distinct", async () => {
  const f = (await buildMeasurementFixtures())[0];
  const data = structuredClone(f.data);
  const period = data.financials.annualPeriods[0];
  period.revenue = 0;
  period.cashAndEquivalents = null;
  delete period.eps;
  period.reportingBasis = "UNKNOWN";
  period.consolidated = null;
  period.balanceSheet.fiscalDate = "2020-03-31";
  const { financial } = readProjection(data, f.metrics);
  const p = financial.financials.annualPeriods[0];
  assert.equal(p.revenue, 0);
  assert.equal(p.cashAndEquivalents, null);
  assert.equal(Object.hasOwn(p, "eps"), false);
  assert.equal(p.reportingBasis, "UNKNOWN");
  assert.equal(p.consolidated, null);
  assert.equal(p.balanceSheet.fiscalDate, "2020-03-31");
  assert.equal(Object.hasOwn(p, "statementDatesAndTypesMatchPeriod"), false);
});

test("prompt-only descriptive bounds omit oversized industry without changing identity or authoritative facts", async () => {
  const f = (await buildMeasurementFixtures()).find((item) => item.id === "corporate_large_financial_metadata");
  const original = structuredClone(f.data), facts = buildVerifiedFacts(f.data, f.metrics);
  const { financial } = readProjection(f.data, f.metrics);
  assert.equal(financial.company.industryOmitted, true);
  assert.equal(Object.hasOwn(financial.company, "industry"), false);
  assert.equal(financial.company.name, f.data.company.name);
  assert.equal(financial.company.ticker, f.data.company.ticker);
  assert.equal(financial.company.currency, f.data.company.currency);
  assert.deepEqual(f.data, original);
  assert.deepEqual(buildVerifiedFacts(f.data, f.metrics), facts);
});

test("projection preserves mixed units, provenance mismatches and per-period reporting basis", async () => {
  const f = (await buildMeasurementFixtures()).find((item) => item.id === "corporate_partial_three_evidence");
  const data = structuredClone(f.data);
  const [latest, earlier] = data.financials.annualPeriods;
  latest.reportingBasis = "CONSOLIDATED";
  earlier.reportingBasis = "STANDALONE";
  latest.fieldMetadata.revenue.scaleVerification = "MISMATCH";
  latest.fieldMetadata.revenue.scaleSource = "SYNTHETIC_CONFLICT";
  latest.fieldMetadata.netIncome.currency = "USD";
  const old = JSON.parse(formatVerifiedFinancialContext(data, 0));
  const projected = readProjection(data, f.metrics).financial;
  assert.equal(projected.financials.annualPeriods[0].reportingBasis, "CONSOLIDATED");
  assert.equal(projected.financials.annualPeriods[1].reportingBasis, "STANDALONE");
  assert.deepEqual(projected.financials.annualPeriods[0].unitSummary, old.financials.annualPeriods[0].unitSummary);
  assert.equal(projected.financials.annualPeriods[0].unitSummary.scaleVerification, "MISMATCH");
  assert.ok(projected.financials.annualPeriods[0].unitSummary.currencyMismatches.some((entry) => entry.field === "netIncome"));
});

test("description threshold is explicit and does not truncate identity or optional nulls", async () => {
  const f = (await buildMeasurementFixtures())[0];
  const data = structuredClone(f.data);
  data.company.industry = "i".repeat(160);
  data.company.sector = "s".repeat(161);
  data.company.name = "n".repeat(200);
  const projected = readProjection(data, f.metrics).financial;
  assert.equal(projected.company.industry.length, 160);
  assert.equal(projected.company.sectorOmitted, true);
  assert.equal(Object.hasOwn(projected.company, "sector"), false);
  assert.equal(projected.company.name.length, 200);
  assert.equal(projected.company.shareClass, data.company.shareClass);
  assert.equal(projected.metadata.providerIdentity.ticker, data.metadata.providerIdentity.ticker);
});
