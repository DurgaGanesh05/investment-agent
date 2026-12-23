import test from 'node:test';
import assert from 'node:assert/strict';
import { createIndianApiFinancialAdapter } from '../src/services/providers/indianApiFinancialAdapter.js';
import { clearFinancialCache, getFinancialData } from '../src/services/financialDataService.js';
import { calculateFinancialMetrics } from '../src/services/financialMetricsService.js';
import { buildVerifiedFacts, validateFinancialCandidates } from '../src/utils/researchIntegrity.js';

// Synthetic inputs test the existing eligibility contract; they are not proof
// that the provider supplies particular data or financial definitions.
const fixture = () => ({
  companyName: 'Example Industries', industry: 'Manufacturing',
  companyProfile: { exchangeCodeNse: 'EXAMPLE', exchangeCodeBse: '123456' },
  currentPrice: { NSE: '100' }, stockDetailsReusableData: { marketCap: '1000' },
  financials: [2026, 2025].map((year, index) => ({
    FiscalYear: String(year), EndDate: `${year}-03-31`, Type: 'Annual',
    stockFinancialMap: {
      INC: [
        { key: 'TotalRevenue', value: index ? '80' : '100' },
        { key: 'NetIncome', value: index ? '8' : '10' },
        { key: 'DilutedEPSExcludingExtraOrdItems', value: index ? '4' : '5' },
        { key: 'OperatingIncome', value: '20' },
        { key: 'Depreciation/Amortization', value: '3' }
      ],
      BAL: [
        { key: 'TotalAssets', value: '150' }, { key: 'TotalLiabilities', value: '60' },
        { key: 'TotalEquity', value: '90' }, { key: 'TotalDebt', value: '20' },
        { key: 'TotalCommonSharesOutstanding', value: '10' }
      ],
      CAS: [{ key: 'CashfromOperatingActivities', value: '30' }, { key: 'CapitalExpenditures', value: '-8' }]
    }
  }))
});

const fetchSynthetic = async () => {
  const adapter = createIndianApiFinancialAdapter({ fetchEndpoint: async () => fixture() });
  return getFinancialData('EXAMPLE.NS', { adapter, companyName: 'Example Industries' });
};

test('unverified basis and absent definitions keep candidate calculations retired', async () => {
  clearFinancialCache();
  try {
    const data = await fetchSynthetic();
    assert.equal(data.financials.annualPeriods.length, 2);
    assert.ok(data.financials.annualPeriods.every(period => period.consolidated === null));
    assert.ok(data.financials.annualPeriods.every(period => period.incomeStatement.reportingPeriodStart === null));
    assert.equal(data.metadata.completeness.historicalGrowthAvailable, false);
    assert.equal(data.financials.ebit, null); assert.equal(data.financials.ebitda, null);
    assert.equal(data.financials.interestExpense, null); assert.equal(data.financials.freeCashFlow, null);
    const metrics = calculateFinancialMetrics(data);
    assert.equal(metrics.current.netProfitMargin, 0.1);
    for (const field of ['revenueGrowth', 'netIncomeGrowth', 'epsGrowth', 'operatingCashFlowMargin', 'freeCashFlowToNetIncome']) {
      assert.equal(Object.hasOwn(metrics.current, field), false);
      assert.ok(metrics.annual.every(period => !Object.hasOwn(period, field)));
    }
  } finally { clearFinancialCache(); }
});

test('retired growth and cash conversion claims are not promoted to verified facts', async () => {
  clearFinancialCache();
  try {
    const data = await fetchSynthetic();
    const facts = buildVerifiedFacts(data, calculateFinancialMetrics(data));
    for (const field of ['revenueGrowth', 'netIncomeGrowth', 'epsGrowth', 'operatingCashFlowMargin', 'freeCashFlowToNetIncome']) {
      assert.equal(facts.some(fact => fact.field === field), false);
    }
    assert.equal(validateFinancialCandidates('Revenue growth was 25%.', facts).valid, false);
    assert.equal(validateFinancialCandidates('Operating cash flow margin was 30%.', facts).valid, false);
  } finally { clearFinancialCache(); }
});
