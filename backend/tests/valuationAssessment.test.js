import test from 'node:test';
import assert from 'node:assert/strict';
import { assessValuation, valuationAssessmentSchema } from '../src/services/valuationAssessmentService.js';
import { calculateFinancialMetrics } from '../src/services/financialMetricsService.js';

const meta = () => ({unit:'CURRENCY_PER_SHARE',currency:'INR',scale:'FULL',scaleVerification:'VERIFIED'});
const fixture = () => ({
  company:{issuerType:'CORPORATE',ticker:'TEST.NS',currency:'INR'},
  market:{price:100,currency:'INR',fieldMetadata:{price:meta()}},
  financials:{eps:5,fieldMetadata:{eps:meta()},annualPeriods:[{fiscalDate:'2026-03-31',periodType:'Annual',currency:'INR',eps:5,fieldMetadata:{eps:meta()}}]},
  metadata:{source:'IndianAPI',providerIdentity:{verified:true,provider:'IndianAPI',ticker:'TEST.NS'}}
});
const byMethod = (data, method) => assessValuation({financialData:data}).methods.find(item=>item.method===method);

test('eligible annual P/E references the unchanged existing metric without an invented benchmark', () => {
  const data=fixture(), original=structuredClone(data), metrics=calculateFinancialMetrics(data);
  const assessment=assessValuation({financialData:data}), pe=assessment.methods[0];
  assert.equal(valuationAssessmentSchema.safeParse(assessment).success,true);
  assert.equal(metrics.current.peRatio,20);
  assert.equal(pe.status,'PARTIAL'); assert.equal(pe.resultRef,'financialMetrics.current.peRatio');
  assert.equal(pe.periodEnd,'2026-03-31'); assert.equal(pe.periodDefinition,'LATEST_ANNUAL_EPS');
  assert.equal(pe.classification,null); assert.equal(pe.benchmark,null);
  assert.ok(pe.missingPrerequisites.includes('COMPATIBLE_RELATIVE_BENCHMARK'));
  assert.deepEqual(calculateFinancialMetrics(data),metrics); assert.deepEqual(data,original);
});

test('invalid denominators, non-finite values and incompatible periods or units cannot produce eligible P/E', () => {
  const mutations=[
    d=>{d.financials.eps=0;d.financials.annualPeriods[0].eps=0},
    d=>{d.financials.eps=-1;d.financials.annualPeriods[0].eps=-1},
    d=>{d.market.price=0}, d=>{d.market.price=Infinity},
    d=>{d.market.price=Number.MAX_VALUE;d.financials.eps=Number.MIN_VALUE;d.financials.annualPeriods[0].eps=Number.MIN_VALUE},
    d=>{d.financials.annualPeriods[0].periodType='Quarterly'},
    d=>{d.financials.annualPeriods[0].fiscalDate='2026-02-30'},
    d=>{d.financials.annualPeriods[0].alignmentVerificationStatus='INCOMPATIBLE'},
    d=>{d.financials.annualPeriods[0].incomeStatement={fiscalDate:'2025-03-31'}},
    d=>{d.financials.annualPeriods[0].fieldMetadata.eps.currency='USD'},
    d=>{d.market.fieldMetadata.price.scale='UNKNOWN'},
    d=>{d.metadata.providerIdentity.verified=false},
    d=>{d.metadata.providerIdentity.ticker='OTHER.NS'}
  ];
  for(const mutate of mutations){const d=fixture();mutate(d);const pe=byMethod(d,'PE_RELATIVE');assert.equal(pe.status,'UNAVAILABLE');assert.equal(pe.resultRef,null);}
});

test('missing financial information and bank methods degrade without a valuation estimate', () => {
  const absent=assessValuation(); assert.equal(absent.methods.length,7);
  assert.ok(absent.methods.every(m=>m.status==='UNAVAILABLE' && m.classification===null && m.missingPrerequisites.length));
  const bank=fixture();bank.company.issuerType='BANK';
  assert.equal(byMethod(bank,'EV_EBITDA_RELATIVE').status,'NOT_APPLICABLE');
  assert.equal(byMethod(bank,'DISCOUNTED_CASH_FLOW').status,'NOT_APPLICABLE');
  assert.equal(byMethod(bank,'BANK_VALUATION').status,'UNAVAILABLE');
  assert.equal(byMethod(fixture(),'BANK_VALUATION').status,'NOT_APPLICABLE');
  const dcf=byMethod(fixture(),'DISCOUNTED_CASH_FLOW');
  assert.ok(dcf.missingPrerequisites.includes('ELIGIBLE_FCFF_OR_FCFE'));
  assert.ok(dcf.missingPrerequisites.includes('SUPPORTED_DISCOUNT_RATE'));
  assert.ok(dcf.missingPrerequisites.includes('SUPPORTED_GROWTH_AND_TERMINAL_ASSUMPTIONS'));
});

test('unverified analyst targets remain attributed observations, never intrinsic valuation or upside', () => {
  const data=fixture();
  const supplementary={status:'PARTIAL',identity:{symbol:'TEST.NS'},observations:[
    {provider:'YAHOO_FINANCE',sourceModule:'quoteSummary',field:'targetMeanPrice',availability:'PRESENT',calculationEligible:false,value:120},
    {provider:'YAHOO_FINANCE',sourceModule:'quoteSummary',field:'numberOfAnalystOpinions',availability:'PRESENT',calculationEligible:false,value:0},
    {provider:'YAHOO_FINANCE',sourceModule:'quoteSummary',field:'priceToBook',availability:'PRESENT',calculationEligible:false,value:4}
  ]};
  const result=assessValuation({financialData:data,supplementaryFinancialData:supplementary});
  const target=result.methods.find(x=>x.method==='ANALYST_TARGET_COMPARISON');
  assert.deepEqual(target.providerObservationReferences,['supplementaryFinancialData.observations[0]','supplementaryFinancialData.observations[1]']);
  assert.equal(target.status,'UNAVAILABLE');assert.equal(target.resultRef,null);assert.equal(target.classification,null);
  assert.deepEqual(result.methods.find(x=>x.method==='PB_RELATIVE').providerObservationReferences,['supplementaryFinancialData.observations[2]']);
  supplementary.identity.symbol='OTHER.NS';
  assert.deepEqual(assessValuation({financialData:data,supplementaryFinancialData:supplementary}).methods.find(x=>x.method==='ANALYST_TARGET_COMPARISON').providerObservationReferences,[]);
});
