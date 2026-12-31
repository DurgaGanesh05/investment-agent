import assert from "node:assert/strict";
import test from "node:test";
import { chartFields, chartSeries } from "../src/components/dashboard/financial/chartEligibility.js";
import { barLayout, figureLabel, periodSelection, measureGroups, figureUnit, exactUnit } from "../src/components/dashboard/financial/chartPresentation.js";

function annual(year, basis = "CONSOLIDATED") {
  const consolidated = basis === "UNKNOWN" ? null : basis === "CONSOLIDATED";
  const fiscalDate = year + "-03-31";
  const statement = {
    fiscalDate, consolidated, financialYear: year,
    reportingPeriodStart: consolidated === null ? null : (year - 1) + "-04-01",
    reportingPeriodEnd: consolidated === null ? null : fiscalDate
  };
  const values = { revenue: 100, grossProfit: 42, netIncome: year === 2025 ? -10 : 0,
    eps: 1, totalAssets: 90, totalLiabilities: 40, operatingCashFlow: 5,
    interestIncomeBank: 25, netInterestIncome: 10, nonInterestIncomeBank: 5 };
  const fieldMetadata = Object.fromEntries(Object.keys(values).map(k => [k, {
    currency: "INR", currencySource: "EXCHANGE_POLICY", scale: "FULL",
    scaleVerification: "POLICY_VERIFIED", unit: k === "eps" ? "CURRENCY_PER_SHARE" : "CURRENCY",
    scaleSource: k === "eps" ? "INDIANAPI_STOCK_INR_PER_SHARE_POLICY" : "INDIANAPI_STOCK_INR_CRORES_POLICY"
  }]));
  return { fiscalDate, periodType: "Annual", currency: "INR", reportingBasis: basis, consolidated,
    alignmentVerificationStatus: consolidated === null ? "UNVERIFIED" : "VERIFIED",
    incomeStatement: { ...statement }, balanceSheet: { ...statement },
    cashFlowStatement: { ...statement, usable: consolidated !== null }, fieldMetadata, ...values };
}

// Known boundaries are synthetic positive evidence. IndianAPI normally supplies UNKNOWN.
function fixture(basis = "CONSOLIDATED", issuerType = "CORPORATE") {
  const ticker = "EXAMPLE.NS";
  const annualPeriods = [annual(2026, basis), annual(2025, basis)];
  return {
    ticker, resolution: { ticker, providerVerified: true, verificationStatus: "PROVIDER_VERIFIED", financialDataStatus: "PARTIAL" },
    financialData: {
      company: { ticker, issuerType },
      metadata: { source: "IndianAPI", providerIdentity: { verified: true, provider: "IndianAPI", ticker },
        completeness: { complete: true, status: "PARTIAL" } },
      financials: { annualPeriods }
    },
    financialMetrics: {
      current: { netProfitMargin: .12 },
      annual: annualPeriods.map(({ fiscalDate, periodType }) => ({
        fiscalDate, periodType, grossProfitMargin: 42, netProfitMargin: null, returnOnAssets: 0,
        niiShare: issuerType === "BANK" ? .66 : null
      })).reverse()
    }
  };
}

const periods = r => r.financialData.financials.annualPeriods;
const mode = (r, field = "netIncome") => chartSeries(r, field).mode;

test("synthetic annual comparison sorts signed observations and never mutates response", () => {
  const r = fixture();
  const before = structuredClone(r);
  assert.equal(mode(r), "COMPARABLE");
  assert.deepEqual(chartSeries(r, "netIncome").points.map(p => p.value), [-10, 0]);
  assert.equal(mode(r, "operatingCashFlow"), "COMPARABLE");
  assert.equal(mode(r, "returnOnAssets"), "COMPARABLE");
  assert.deepEqual(r, before);
});

test("IndianAPI unknown basis allows a single snapshot at a time, never cash flow or comparison", () => {
  const r = fixture("UNKNOWN");
  assert.equal(mode(r), "DISCRETE_ONLY");
  assert.equal(chartSeries(r, "revenue").points.length, 2);
  assert.equal(mode(r, "operatingCashFlow"), "UNAVAILABLE");
  periods(r)[0].cashFlowStatement.usable = true;
  assert.equal(mode(r, "operatingCashFlow"), "UNAVAILABLE");
});

test("sector restrictions apply to raw observations and backend metrics", () => {
  const bank = fixture("UNKNOWN", "BANK");
  for (const key of ["interestIncomeBank", "niiShare", "netInterestIncome"]) {
    assert.equal(mode(bank, key), "DISCRETE_ONLY");
    assert.equal(mode(fixture(), key), "UNAVAILABLE");
  }
  for (const key of ["revenue", "grossProfitMargin", "debtToEquityRatio"]) assert.equal(mode(bank, key), "UNAVAILABLE");
  for (const key of ["workingCapital", "currentRatio", "bankingOperatingIncome", "peRatio", "__proto__"])
    assert.equal(mode(fixture(), key), "UNAVAILABLE");
  assert.deepEqual(chartFields("UNKNOWN"), []);
});

test("reject identity, source, coverage and provider conflicts", () => {
  for (const mutate of [
    r => r.resolution.providerVerified = false, r => r.resolution.ticker = "OTHER",
    r => r.financialData.metadata.providerIdentity.verified = false,
    r => r.financialData.metadata.providerIdentity.ticker = "OTHER",
    r => r.financialData.metadata.completeness.complete = false,
    r => r.financialData.metadata.source = "YAHOO_FINANCE"
  ]) {
    const r = fixture();
    mutate(r);
    assert.equal(mode(r), "UNAVAILABLE");
  }
});

test("differing bases, missing duration, nonannual length and missing years block comparison", () => {
  for (const change of [
    p => p[1] = annual(2025, "STANDALONE"), p => p[1] = annual(2023),
    p => p[0].incomeStatement.reportingPeriodStart = null,
    p => p[0].incomeStatement.reportingPeriodStart = "2025-09-01",
    p => p.pop()
  ]) {
    const r = fixture();
    change(periods(r));
    assert.equal(mode(r), "DISCRETE_ONLY");
  }
  for (const key of ["eps", "revenue", "grossProfitMargin"]) assert.equal(mode(fixture(), key), "DISCRETE_ONLY");
});

test("invalid dates, conflicts and unit mismatches cannot silently create a shorter comparison", () => {
  for (const change of [
    p => p.fiscalDate = p.balanceSheet.fiscalDate = p.incomeStatement.fiscalDate = "2026-02-30",
    p => p.periodType = "Quarterly", p => p.netIncome = Infinity,
    p => p.balanceSheet.consolidated = false, p => p.incomeStatement.usable = false,
    p => p.fieldMetadata.netIncome.currency = "USD", p => p.fieldMetadata.netIncome.scale = "MILLIONS",
    p => p.fieldMetadata.netIncome.unit = "SHARES", p => p.fieldMetadata.netIncome.scaleVerification = "UNVERIFIED",
    p => p.fieldMetadata.netIncome.scaleSource = "other"
  ]) {
    const r = fixture();
    periods(r).push(annual(2024));
    change(periods(r)[0]);
    assert.equal(mode(r), "DISCRETE_ONLY");
    assert.equal(chartSeries(r, "netIncome").points.length, 2);
  }
});

test("duplicate dates with conflicting values are excluded entirely", () => {
  const r = fixture();
  periods(r).push({ ...annual(2025), netIncome: 555 });
  assert.deepEqual(chartSeries(r, "netIncome").points.map(p => p.date), ["2026-03-31"]);
  periods(r).push(...[2024, 2023, 2022].map(y => annual(y)));
  assert.equal(mode(r), "UNAVAILABLE");
});

test("independent balance dates never borrow income dates or bypass a conflict", () => {
  const r = fixture();
  const b = r.financialData.financials.balanceSheetAnnualPeriods = [annual(2024)];
  assert.equal(chartSeries(r, "totalAssets").points[0].date, "2024-03-31");
  b[0].balConflict = true;
  assert.equal(mode(r, "totalAssets"), "UNAVAILABLE");
  assert.equal(mode(r, "returnOnAssets"), "UNAVAILABLE");
  assert.equal(mode(r), "COMPARABLE");
});

test("metric provenance follows fiscal date, skipping nulls and never copying current values", () => {
  const r = fixture();
  assert.equal(mode(r, "netProfitMargin"), "UNAVAILABLE");
  r.financialMetrics.annual[0].returnOnAssets = null;
  assert.deepEqual(chartSeries(r, "returnOnAssets").points.map(p => p.date), ["2026-03-31"]);
  r.financialMetrics.annual.push(r.financialMetrics.annual[1]);
  assert.equal(mode(r, "returnOnAssets"), "UNAVAILABLE");
  r.supplementaryFinancialData = { observations: [{ operatingCashFlow: 800 }] };
  for (const p of periods(r)) p.cashFlowStatement.usable = false;
  assert.equal(mode(r, "operatingCashFlow"), "UNAVAILABLE");
});

test("metric labels preserve tiny signs, ratios and existing percentage points", () => {
  assert.equal(figureLabel({ value: -.000001 }, { unit: "ratio" }), "-0.0001%");
  assert.equal(figureLabel({ value: 42 }, { unit: "percent" }), "42.00%");
  assert.equal(figureLabel({ value: 0 }, { unit: "multiple" }), "0.00×");
});

test("signed SVG geometry has one zero origin and finite bounded coordinates", () => {
  for (const values of [[1], [null, 2], [Infinity, 1], [NaN, 2]]) assert.equal(barLayout(values), null);
  for (const values of [[0, 0], [-1, 0, 2], [-Number.MAX_VALUE, Number.MAX_VALUE], [-.000001, 0]]) {
    const { zero, bars } = barLayout(values);
    assert(zero >= 1 && zero <= 99);
    bars.forEach(({ start, width }, i) => {
      assert(start >= 1 && width >= 0 && start + width <= 99.00001);
      if (values[i] === 0) assert.equal(width, 0);
      else if (values[i] < 0) assert(start < zero && Math.abs(start + width - zero) < .00001);
      else assert(start === zero && width > 0);
    });
  }
});

test("conflicting summary provenance cannot authorize shared axes", () => {
  const r = fixture();
  r.financialData.metadata.completeness.reportingBasis = "STANDALONE";
  assert.equal(mode(r), "DISCRETE_ONLY");
  r.resolution.providerSource = "YAHOO_FINANCE";
  assert.equal(mode(r), "UNAVAILABLE");
});

test("latest default and previous/next boundaries keep a single authorized point intact", () => {
  const { points } = chartSeries(fixture(), "netIncome");
  const latest = periodSelection(points);
  assert.equal(latest.point.date, "2026-03-31");
  assert.equal(latest.point.value, 0);
  assert.equal(latest.next, undefined);
  const earlier = periodSelection(points, latest.previous.date);
  assert.equal(earlier.previous, undefined);
  assert.equal(earlier.next, latest.point);
  assert.equal(earlier.point.value, -10);
  assert.equal(earlier.point.basis, "CONSOLIDATED");
  assert.equal(figureLabel(earlier.point, {}), "INR -0.000001 cr");
  assert.equal(exactUnit({}), "INR");
});

test("switching fields preserves eligible dates and replaces the value from that field", () => {
  const r = fixture();
  r.financialData.financials.balanceSheetAnnualPeriods = [annual(2024)];
  const before = structuredClone(r);
  const pick = (key, date) => periodSelection(chartSeries(r, key).points, date);
  const a = pick("netIncome", "2025-03-31");
  const b = pick("eps", a.point.date);
  assert.equal(b.point.date, a.point.date);
  assert.equal(b.point.value, 1);
  assert.equal(figureUnit({ key: "eps" }), "INR per share");
  const c = pick("totalAssets", b.point.date);
  assert.equal(c.point.date, "2024-03-31");
  assert.equal(c.point.value, 90);
  assert.equal(c.previous, undefined);
  assert.equal(c.next, undefined);
  assert.equal(pick("netIncome", c.point.date).point.date, "2026-03-31");
  assert.deepEqual(r, before);
});

test("new report selection starts at its own latest date, unavailable series has no stale value", () => {
  const old = fixture();
  const next = fixture("UNKNOWN", "BANK");
  periods(next)[0] = annual(2027, "UNKNOWN");
  const date = periodSelection(chartSeries(old, "netIncome").points, "2025-03-31").point.date;
  assert.equal(date, "2025-03-31");
  assert.equal(periodSelection(chartSeries(next, "netInterestIncome").points).point.date, "2027-03-31");
  assert.equal(periodSelection(chartSeries(next, "revenue").points, date).point, undefined);
});

test("groups partition the approved sector inventory without introducing measures", () => {
  for (const issuer of ["BANK", "CORPORATE"]) {
    const fields = chartFields(issuer);
    const groups = measureGroups(fields);
    assert.deepEqual(groups.flatMap(([, group]) => group).map(f => f.key).sort(), fields.map(f => f.key).sort());
    assert(groups.every(([, group]) => group.length));
    assert.equal(groups.some(([title]) => title.includes("Banking")), issuer === "BANK");
  }
});

test("unavailable explanations follow evidence and preserve disclosure of missing values", () => {
  const r = fixture("UNKNOWN");
  assert.match(chartSeries(r, "operatingCashFlow").reason, /marked usable/);
  assert.match(chartSeries(r, "netProfitMargin").reason, /no numeric/);
  for (const p of periods(r)) p.fieldMetadata.netIncome.scale = "UNKNOWN";
  assert.match(chartSeries(r, "netIncome").reason, /unit checks/);
  r.financialData.metadata.providerIdentity.verified = false;
  assert.match(chartSeries(r, "netIncome").reason, /issuer/);
});

test("individual view distinguishes basis, definition, duration and period count", () => {
  const r = fixture();
  assert.match(chartSeries(fixture("UNKNOWN"), "netIncome").reason, /unknown/);
  assert.match(chartSeries(r, "eps").reason, /definition/);
  periods(r)[0].incomeStatement.reportingPeriodStart = null;
  assert.match(chartSeries(r, "netIncome").reason, /duration/);
  periods(r)[0] = annual(2026, "STANDALONE");
  assert.match(chartSeries(r, "netIncome").reason, /bases differ/);
  periods(r).pop();
  assert.match(chartSeries(r, "netIncome").reason, /Only one/);
});

test("tiny signed marks retain proportional widths without minimums", () => {
  const { bars } = barLayout([-1, 0, .000001, 1]);
  assert.equal(bars[1].width, 0);
  assert(bars[2].width > 0 && bars[2].width < .00005);
  assert.equal(bars[0].width, bars[3].width);
});

test("comparison labels and exact source values use the same chronological observations", () => {
  const r = fixture();
  r.financialMetrics.annual[0].returnOnAssets = -.012345;
  const series = chartSeries(r, "returnOnAssets");
  const field = chartFields("CORPORATE").find(f => f.key === "returnOnAssets");
  assert.equal(series.mode, "COMPARABLE");
  assert.equal(exactUnit(field), "Fraction");
  assert.deepEqual(series.points.map(p => [p.date, String(p.value), figureLabel(p, field)]),
    [["2025-03-31", "-0.012345", "-1.23%"], ["2026-03-31", "0", "0.00%"]]);
});
