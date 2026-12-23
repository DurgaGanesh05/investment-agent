// All values come from the existing deterministic metric engine. Rules below
// identify each metric's source statements and its comparison prerequisites.
import { calculateFinancialMetrics, validatePairUnitMetadata } from './financialMetricsService.js';
import { isValidIsoFiscalDate, selectNewestBalPeriod } from './financial/balPeriodSelector.js';

const definitions = {
  peRatio: ['market', 'eps'],
  netProfitMargin: ['income', 'netIncome', 'revenue'],
  grossProfitMargin: ['income', 'grossProfit', 'revenue'],
  operatingProfitMargin: ['income', 'operatingIncome', 'revenue'],
  returnOnAssets: ['both', 'netIncome', 'totalAssets'],
  roeEndingEquity: ['both', 'netIncome', 'totalShareholderEquity'],
  liabilityToAssetRatio: ['balance', 'totalLiabilities', 'totalAssets'],
  debtToEquityRatio: ['balance', 'totalDebt', 'totalShareholderEquity'],
  currentRatio: ['selectedBalance', 'totalCurrentAssets', 'totalCurrentLiabilities'],
  workingCapital: ['selectedBalance', 'totalCurrentAssets', 'totalCurrentLiabilities'],
  bankingOperatingIncome: ['income', 'netInterestIncome', 'nonInterestIncomeBank'],
  niiShare: ['income', 'netInterestIncome', 'nonInterestIncomeBank'],
  nonInterestIncomeShare: ['income', 'netInterestIncome', 'nonInterestIncomeBank']
};
const corporateOnly = new Set(['netProfitMargin','grossProfitMargin','operatingProfitMargin','debtToEquityRatio','currentRatio','workingCapital']);
const bankOnly = new Set(['bankingOperatingIncome','niiShare','nonInterestIncomeShare']);

function observation(data, metrics, metric, period) {
  const [kind, first, second] = definitions[metric];
  const value = metrics.current[metric];
  const income = period?.incomeStatement;
  const balance = period?.balanceSheet;
  const usesIncome = ['income','both','market'].includes(kind);
  const statements = kind === 'both' ? [income, balance] : [usesIncome ? income : balance];
  const basis = statements.every(s => s?.consolidated === true) ? 'CONSOLIDATED'
    : statements.every(s => s?.consolidated === false) ? 'STANDALONE' : null;
  const meta = period?.fieldMetadata?.[first];
  const sector = data.company.issuerType;
  const isAmount = ['workingCapital','bankingOperatingIncome'].includes(metric);
  const unit = isAmount ? 'CURRENCY' : ['grossProfitMargin','operatingProfitMargin','roeEndingEquity'].includes(metric) ? 'PERCENT' : 'RATIO';
  const row = { value: Number.isFinite(value) ? value : null, ref: 'financialMetrics.current.' + metric,
    unit, periodEnd: period?.fiscalDate ?? null, periodStart: usesIncome ? income?.reportingPeriodStart ?? null : null,
    basis, currency: meta?.currency ?? null, scale: meta?.scale ?? null, reason: null };
  if ((sector === 'BANK' && corporateOnly.has(metric)) || (sector === 'CORPORATE' && bankOnly.has(metric))) row.reason = 'SECTOR_INAPPLICABLE';
  else if (row.value === null) row.reason = 'METRIC_UNAVAILABLE';
  else if (kind === 'market') row.reason = 'COMPARABLE_QUOTE_AND_EPS_DEFINITION_UNVERIFIED';
  else if (period?.periodType !== 'Annual' || !isValidIsoFiscalDate(row.periodEnd) ||
    statements.some(s => s?.fiscalDate !== row.periodEnd) ||
    (usesIncome && (!isValidIsoFiscalDate(row.periodStart) || row.periodStart >= row.periodEnd || income.reportingPeriodEnd !== row.periodEnd))) row.reason = 'PERIOD_UNVERIFIED';
  else if (!basis || period.balConflict || period.reportingBasis !== basis || period.alignmentVerificationStatus === 'INCOMPATIBLE') row.reason = 'BASIS_UNVERIFIED';
  else if (!validatePairUnitMetadata(metric, meta, period.fieldMetadata?.[second]).valid || row.currency !== period.currency) row.reason = 'UNITS_UNVERIFIED';
  else if ((kind !== 'selectedBalance' || !data.financials.balanceSheetAnnualPeriods?.length) &&
      [first,second].some(f => data.financials[f] !== period[f] || !validatePairUnitMetadata(metric,
        data.financials.fieldMetadata?.[f] ?? period.fieldMetadata[f], period.fieldMetadata[f]).valid)) row.reason = 'INPUT_PERIOD_MISMATCH';
  else if (['netProfitMargin','returnOnAssets','liabilityToAssetRatio'].includes(metric) && !(period[second] > 0)) row.reason = 'INVALID_DENOMINATOR';
  return row;
}

export function describePeer(data) {
  const {ticker, name, isin, industry, industrySource, issuerType, issuerTypeBasis, sector, sectorSource} = data.company;
  const metrics = calculateFinancialMetrics(data);
  const periods = data.financials?.annualPeriods ?? [];
  const balances = data.financials?.balanceSheetAnnualPeriods ?? [];
  const selected = selectNewestBalPeriod(balances.length ? balances : periods)?.record;
  const observations = Object.fromEntries(Object.entries(definitions).map(([metric,[kind]]) =>
    [metric, observation(data, metrics, metric, kind === 'selectedBalance' ? selected : periods[0])]));
  return { identity: {ticker, name, isin, industry, industrySource, issuerType, issuerTypeBasis, sector, sectorSource},
    source: data.metadata.source, retrievedAt: data.metadata.retrievedAt, observations };
}

function sectorReason(a, b) {
  if (a.issuerType !== b.issuerType || (a.sector && b.sector && a.sector !== b.sector) ||
      (a.industry && b.industry && a.industry !== b.industry)) return 'SECTOR_MISMATCH';
  const expected = a.issuerType === 'BANK' ? 'VERIFIED_BANK_INDUSTRY_AND_STATEMENTS' : 'VERIFIED_CORPORATE_INDUSTRY_AND_STATEMENTS';
  if (!['CORPORATE','BANK'].includes(a.issuerType) || a.issuerTypeBasis !== expected || b.issuerTypeBasis !== expected ||
      !a.industry || !b.industry || a.industrySource !== 'INDIANAPI_STOCK_INDUSTRY' || b.industrySource !== a.industrySource ||
      ((a.sector || b.sector) && (!a.sectorSource || b.sectorSource !== a.sectorSource || a.sector !== b.sector))) return 'SECTOR_UNVERIFIED';
  return null;
}

export function comparePeers(primary, peers) {
  const metrics = {};
  for (const [metric, base] of Object.entries(primary.observations)) {
    const eligible = [];
    const comparisons = peers.map((peer, index) => {
      let reason = peer.reason ?? null;
      if (!reason) {
        const obs = peer.observations[metric];
        reason = sectorReason(primary.identity, peer.identity) || base.reason || obs.reason;
        if (!reason && (base.periodEnd !== obs.periodEnd || base.periodStart !== obs.periodStart)) reason = 'PERIOD_MISMATCH';
        if (!reason && base.basis !== obs.basis) reason = 'BASIS_MISMATCH';
        if (!reason && (base.currency !== obs.currency || base.scale !== obs.scale)) reason = 'UNITS_MISMATCH';
        if (!reason) eligible.push({ticker:peer.identity.ticker, value:obs.value});
      }
      return {peerIndex:index, status:reason ? 'EXCLUDED' : 'COMPARABLE', reason};
    });
    eligible.sort((a,b) => a.value - b.value);
    const size = eligible.length;
    const median = size === 2 ? eligible[0].value / 2 + eligible[1].value / 2 : size === 3 ? eligible[1].value : null;
    metrics[metric] = {comparisons, sampleSize:size, benchmark:median === null ? null : {
      method:'USER_SELECTED_PEER_MEDIAN', value:median, tickers:eligible.map(p=>p.ticker), source:primary.source,
      unit:base.unit, currency:base.currency, scale:base.scale,
      periodStart:base.periodStart, periodEnd:base.periodEnd, basis:base.basis},
      benchmarkReason:median === null ? 'INSUFFICIENT_COMPARABLE_PEERS' : null};
  }
  return {primary, peers, metrics, selection:'MANUAL', limitations:['USER_SELECTED_SAMPLE','NO_VALUATION_CLASSIFICATION']};
}
