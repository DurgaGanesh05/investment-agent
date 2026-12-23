/** Deterministic availability assessment; this service performs no valuation formula. */
import { z } from 'zod';
import { calculateFinancialMetrics, validatePairUnitMetadata } from './financialMetricsService.js';

const methodSchema=z.object({method:z.enum(['PE_RELATIVE','PB_RELATIVE','EV_EBITDA_RELATIVE','HISTORICAL_COMPARISON','ANALYST_TARGET_COMPARISON','DISCOUNTED_CASH_FLOW','BANK_VALUATION']),status:z.enum(['PARTIAL','UNAVAILABLE','NOT_APPLICABLE']),classification:z.null(),resultRef:z.string().nullable(),inputReferences:z.array(z.string()),providerObservationReferences:z.array(z.string()),source:z.enum(['INDIANAPI','NONE']),periodEnd:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),periodDefinition:z.enum(['LATEST_ANNUAL_EPS','UNKNOWN']),benchmark:z.null(),assumptions:z.array(z.string()),missingPrerequisites:z.array(z.string()).min(1),limitations:z.array(z.string()).min(1)}).strict();
export const valuationAssessmentSchema=z.object({classification:z.null(),methods:z.array(methodSchema).length(7)}).strict();
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const validDate=value=>{if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;const date=new Date(`${value}T00:00:00Z`);return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;};
const refs=(supplement, fields) => {
  if (!supplement || !['AVAILABLE','PARTIAL'].includes(supplement.status) || !Array.isArray(supplement.observations)) return [];
  return supplement.observations.flatMap((o,i)=>o?.provider==='YAHOO_FINANCE' && o?.sourceModule==='quoteSummary' && o?.availability==='PRESENT' && o?.calculationEligible===false && finite(o?.value) && fields.includes(o?.field) ? [`supplementaryFinancialData.observations[${i}]`] : []);
};
const make=(method, overrides={})=>({method,status:'UNAVAILABLE',classification:null,resultRef:null,inputReferences:[],providerObservationReferences:[],source:'NONE',periodEnd:null,periodDefinition:'UNKNOWN',benchmark:null,assumptions:[],missingPrerequisites:[],limitations:[],...overrides});
export const assessValuation = ({financialData,supplementaryFinancialData}={}) => {
  const isBank=financialData?.company?.issuerType==='BANK';
  const isCorporate=financialData?.company?.issuerType==='CORPORATE';
  const price=financialData?.market?.price, eps=financialData?.financials?.eps;
  const annual=financialData?.financials?.annualPeriods?.[0];
  // Only reference a metric reconstructed from the same financial snapshot.
  const metric=calculateFinancialMetrics(financialData)?.current?.peRatio;
  const identity=financialData?.metadata?.providerIdentity;
  const identityVerified=identity?.verified===true && identity?.provider==='IndianAPI' && typeof identity?.ticker==='string' && identity.ticker===financialData?.company?.ticker && financialData?.metadata?.source==='IndianAPI';
  const epsMetadata=financialData?.financials?.fieldMetadata?.eps ?? annual?.fieldMetadata?.eps;
  const annualAligned=annual?.periodType==='Annual'&&annual?.alignmentVerificationStatus!=='INCOMPATIBLE'&&validDate(annual?.fiscalDate)&&finite(annual?.eps)&&annual.eps===eps&&(!annual.incomeStatement || (annual.incomeStatement.fiscalDate===annual.fiscalDate && (!annual.incomeStatement.periodType || annual.incomeStatement.periodType==='Annual'))) && validatePairUnitMetadata('eps',epsMetadata,annual?.fieldMetadata?.eps,'CURRENCY_PER_SHARE','CURRENCY_PER_SHARE').valid;
  const supplementary = identityVerified && supplementaryFinancialData?.identity?.symbol===identity.ticker ? supplementaryFinancialData : null;
  const peAvailable=identityVerified&&annualAligned&&finite(price)&&price>0&&finite(eps)&&eps>0&&finite(metric)&&metric>0;
  const peMissing=[];
  if(!identityVerified)peMissing.push('VERIFIED_PRIMARY_IDENTITY');
  if(!annualAligned)peMissing.push('ELIGIBLE_ANNUAL_EPS_PERIOD');
  if(!finite(price)||price<=0)peMissing.push('POSITIVE_MARKET_PRICE');
  if(!finite(eps)||eps<=0)peMissing.push('POSITIVE_ANNUAL_EPS');
  if(!finite(metric)||metric<=0)peMissing.push('ELIGIBLE_PE_METRIC');
  peMissing.push('COMPATIBLE_RELATIVE_BENCHMARK');
  const methods=[
    make('PE_RELATIVE',{status:peAvailable?'PARTIAL':'UNAVAILABLE',resultRef:peAvailable?'financialMetrics.current.peRatio':null,inputReferences:peAvailable?['financialData.market.price','financialData.financials.annualPeriods[0].eps']:[],source:peAvailable?'INDIANAPI':'NONE',periodEnd:peAvailable?annual.fiscalDate:null,periodDefinition:peAvailable?'LATEST_ANNUAL_EPS':'UNKNOWN',missingPrerequisites:peMissing,limitations:['NO_RELATIVE_CLASSIFICATION_WITHOUT_BENCHMARK','EPS_IS_LATEST_ANNUAL_NOT_VERIFIED_TTM_OR_FORWARD','PRICE_OBSERVATION_TIME_MAY_BE_UNKNOWN']}),
    make('PB_RELATIVE',{providerObservationReferences:refs(supplementary,['priceToBook']),missingPrerequisites:['VERIFIED_COMMON_BOOK_VALUE_PER_SHARE','COMPATIBLE_RELATIVE_BENCHMARK'],limitations:['SUPPLEMENTARY_OBSERVATION_UNVERIFIED','NO_UNDERVALUATION_CLASSIFICATION']}),
    make('EV_EBITDA_RELATIVE',{status:isBank?'NOT_APPLICABLE':'UNAVAILABLE',providerObservationReferences:isBank?[]:refs(supplementary,['enterpriseValue','enterpriseToEbitda']),missingPrerequisites:isBank?['BANK_SPECIFIC_VALUATION_DEFINITION']:['VERIFIED_ENTERPRISE_VALUE','VERIFIED_POSITIVE_EBITDA','COMPATIBLE_RELATIVE_BENCHMARK',...(!isCorporate?['VERIFIED_SECTOR_APPLICABILITY']:[])],limitations:[isBank?'CONVENTIONAL_EV_EBITDA_NOT_APPLICABLE_TO_BANKS':'SUPPLEMENTARY_OBSERVATIONS_UNVERIFIED']}),
    make('HISTORICAL_COMPARISON',{missingPrerequisites:['COMPARABLE_HISTORICAL_MULTIPLE_SERIES','HISTORICAL_BENCHMARK_POLICY'],limitations:['NO_HISTORICAL_BENCHMARKS_IN_CURRENT_INPUTS']}),
    make('ANALYST_TARGET_COMPARISON',{providerObservationReferences:refs(supplementary,['targetMeanPrice','targetMedianPrice','targetHighPrice','targetLowPrice','numberOfAnalystOpinions']),missingPrerequisites:['ELIGIBLE_TARGET_PRICE_AND_CURRENCY','COMPATIBLE_CURRENT_PRICE_AND_DATES'],limitations:['ANALYST_ESTIMATES_ARE_NOT_INTRINSIC_FAIR_VALUE','SUPPLEMENTARY_OBSERVATIONS_UNVERIFIED']}),
    make('DISCOUNTED_CASH_FLOW',{status:isBank?'NOT_APPLICABLE':'UNAVAILABLE',missingPrerequisites:isBank?['BANK_SPECIFIC_CASH_FLOW_VALUATION_DEFINITION']:['ELIGIBLE_FCFF_OR_FCFE','SUPPORTED_DISCOUNT_RATE','SUPPORTED_GROWTH_AND_TERMINAL_ASSUMPTIONS','COMPATIBLE_NET_DEBT_AND_SHARES',...(!isCorporate?['VERIFIED_SECTOR_APPLICABILITY']:[])],limitations:[isBank?'CONVENTIONAL_CORPORATE_DCF_NOT_AUTOMATICALLY_APPLICABLE_TO_BANKS':'REPORTED_FCF_IS_NOT_AUTOMATICALLY_FCFF_OR_FCFE']}),
    make('BANK_VALUATION',{status:isCorporate?'NOT_APPLICABLE':'UNAVAILABLE',missingPrerequisites:isCorporate?['BANK_ISSUER']:['VERIFIED_BANK_VALUATION_INPUTS','COMPATIBLE_BANK_BENCHMARK'],limitations:['NO_SUPPORTED_BANK_VALUATION_MODEL']})
  ];
  return valuationAssessmentSchema.parse({classification:null,methods});
};
