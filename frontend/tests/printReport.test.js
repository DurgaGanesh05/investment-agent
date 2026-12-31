import { currentMetrics } from "../src/components/dashboard/financial/financialPresentation.js";
import test from "node:test";
import assert from "node:assert/strict";
import { printFixture } from "./printFixture.js";
import { isResearchResult } from "../src/utils/researchResultValidation.js";
import { printView } from "../src/components/dashboard/print/printView.js";

const time = "2026-10-31T21:00:00.000Z";
function view(report) {
  assert.ok(isResearchResult(report));
  const original = structuredClone(report);
  const result = printView(report,time);
  assert.deepEqual(report,original);
  return result;
}

test("all corporate statements retain annual periods, independent balance dates and unknown basis", () => {
  const {statements,financial}=view(printFixture());
  const [income,balance,cash]=statements.map(s=>s.tables.flatMap(t=>t.columns));
  assert.deepEqual(income.map(c=>c.date),["2026-03-31","2025-03-31","2024-03-31","2023-03-31","2022-03-31"]);
  assert.equal(balance[0].date,"2026-06-30");
  assert.equal(financial.periods[1].date,balance[0].date);
  assert.equal(cash.length,5);
  assert.ok([...income,...balance,...cash].every(c=>c.basis==="Unknown reporting basis"));
});

test("zero, negative amounts, per-share units and cash flow eligibility survive export", () => {
  const report=printFixture();
  report.financialData.financials.annualPeriods[0].cashFlowStatement.usable=false;
  const {statements}=view(report);
  const rows=statements[0].tables[0].rows;
  assert.deepEqual(rows.find(r=>r.label==="Net income").values,["INR 5 cr","INR 0 cr","INR -2.5 cr"]);
  assert.equal(rows.at(-1).values[2],"INR -2.5 / share");
  assert.equal(statements[2].tables[0].columns[0].date,"2025-03-31");
  assert.ok(statements[2].tables.at(-1).omitted);
});

test("banking rows and valuation retain issuer-specific restrictions", () => {
  const {statements,valuation,metrics}=view(printFixture("bank"));
  const rows=statements[0].tables[0].rows;
  assert.ok(rows.some(r=>r.label==="Net interest income"));
  assert.ok(!rows.some(r=>r.label==="Revenue"));
  assert.ok(!metrics.some(m=>m.label==="Net profit margin"));
  assert.deepEqual(statements[2].tables,[]);
  assert.equal(valuation.metric.timestamp,"Time unavailable");
  assert.equal(valuation.metric.multiple,"20.00×");
  assert.equal(valuation.rows.length,7);
});

test("missing evidence and empty balance inventory never fall back to other observations", () => {
  const {statements,valuation,governance,sources,display,reasons}=view(printFixture("missing"));
  assert.deepEqual(statements[1].tables,[]);
  assert.deepEqual(statements[2].tables,[]);
  assert.ok(valuation.notice);
  assert.equal(valuation.metric,undefined);
  assert.equal(governance,null);
  assert.deepEqual(sources,[]);
  assert.equal(display.rating,"Unrated");
  assert.equal(display.confidence,"Unavailable");
  assert.ok(display.insufficient && reasons.length);
});

test("governance attribution, event statuses, freshness and time origins remain distinct", () => {
  const {governance,sources,retrieved,exported,financial}=view(printFixture());
  assert.deepEqual(governance.leads.map(l=>l.classification),["Unconfirmed claim","Attributed report"]);
  assert.deepEqual(sources.map(s=>s.announcement),["Reported, unconfirmed","Pending approval","Proposed","Unknown"]);
  assert.equal(sources[0].published,"2026-07-10");
  assert.equal(sources[0].freshness,"Within freshness window");
  assert.equal(retrieved,"2026-07-17 09:35:00 UTC");
  assert.equal(financial.retrieved,"2026-07-17 09:30:00 UTC");
  assert.equal(exported,"2026-10-31 21:00:00 UTC");
});

test("unsafe source URLs and sensitive destinations never appear as print links", () => {
  for (const url of ["javascript:void(0)","https://example.org/%xx","https://example.org/#password",
    "https://example.org/?token=test","https://example.org/?signature=test","https://other.example/"]) {
    const report=printFixture();
    report.externalResearch.results[0].url=url;
    const {sources}=view(report);
    assert.equal(sources[0].href,null);
    assert.equal(sources[1].href,"https://example.org/report-1");
  }
});

test("print presentation excludes supplementary figures and comparison payloads", () => {
  const report=printFixture();
  const baseline=view(report);
  report.supplementaryFinancialData.values={revenue:123456789};
  report.peerComparison={metrics:{test:123456789}};
  assert.deepEqual(view(report),baseline);
});

test("extended values reduce table width without losing fiscal columns", () => {
  const report=printFixture();
  report.financialData.financials.annualPeriods[0].revenue=123456789012345000000;
  const {tables}=view(report).statements[0];
  assert.deepEqual(tables.map(t=>t.columns.length),[2,2,1]);
  assert.equal(tables[0].rows[0].values[0],"INR 12,345,678,901,234.5 cr");
});

test("limited fixture has no current ratios in either overview and retains its usable income statement", () => {
  const report = printFixture("missing");
  assert.ok(Object.values(report.financialMetrics.current).every(v => v === null));
  assert.deepEqual(currentMetrics(report), []);
  const printed = view(report);
  assert.deepEqual(printed.metrics, []);
  assert.equal(printed.statements[0].tables[0].rows[0].values[0], "INR 50 cr");
  assert.deepEqual(printed.statements[1].tables, []);
});

test("independent statement availability alone does not override a supplied current snapshot", () => {
  const report = printFixture();
  report.financialData.financials.balanceSheetAnnualPeriods = [];
  const printed = view(report);
  assert.deepEqual(printed.statements[1].tables, []);
  assert.deepEqual(printed.metrics, currentMetrics(report));
  assert.deepEqual(printed.metrics.map(m => m.display), ["10.00%", "6.25%", "45.00%"]);
});
