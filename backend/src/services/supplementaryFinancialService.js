/** Optional Yahoo observations: never part of the financial snapshot or LLM facts. */
import { z } from 'zod';
import { normalizeCompanyName, verifyCompanyNameIdentity } from './companyResolution/companyNameNormalizer.js';
import { waitForSignal } from '../utils/requestDeadline.js';
import { indianApiConfigurationKey } from './providers/indianApiConfiguration.js';

const annualFields = ['totalRevenue','netIncome','basicEPS','dilutedEPS','EBIT','EBITDA','normalizedEBITDA','interestExpense','operatingCashFlow','capitalExpenditure','freeCashFlow','commonStockEquity','ordinarySharesNumber','totalDebt','cashAndCashEquivalents','investedCapital'];
const summaryFields = {priceToBook:'defaultKeyStatistics',enterpriseValue:'defaultKeyStatistics',enterpriseToEbitda:'defaultKeyStatistics',targetMeanPrice:'financialData',targetMedianPrice:'financialData',targetHighPrice:'financialData',targetLowPrice:'financialData',numberOfAnalystOpinions:'financialData'};
const observationSchema = z.object({provider:z.literal('YAHOO_FINANCE'),field:z.string(),sourceModule:z.enum(['fundamentalsTimeSeries','quoteSummary']),observationDate:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),reportingPeriod:z.enum(['ANNUAL','UNKNOWN']),currency:z.null(),monetaryScale:z.literal('UNKNOWN'),accountingBasis:z.literal('UNKNOWN'),definitionStatus:z.literal('UNVERIFIED'),retrievedAt:z.string().datetime(),availability:z.enum(['PRESENT','MISSING']),value:z.number().finite().nullable(),calculationEligible:z.literal(false)}).strict().superRefine((value,ctx)=>{if ((value.availability==='PRESENT') !== (value.value!==null)) ctx.addIssue({code:'custom',message:'Availability mismatch'});});
export const supplementaryResponseSchema = z.object({provider:z.literal('YAHOO_FINANCE'),status:z.enum(['DISABLED','AVAILABLE','PARTIAL','UNAVAILABLE']),reason:z.enum(['DISABLED','IDENTITY_UNRESOLVED','IDENTITY_MISMATCH','TIMEOUT','RATE_LIMITED','PROVIDER_UNAVAILABLE','EMPTY_DATA','CANCELLED']).nullable(),identity:z.object({symbol:z.string(),issuerName:z.string(),exchange:z.literal('NSE'),assurance:z.literal('PROVIDER_COMPARISON_ONLY')}).strict().nullable(),retrievedAt:z.string().datetime().nullable(),reportedFinancialCurrency:z.string().regex(/^[A-Z]{3}$/).nullable(),observations:z.array(observationSchema).max(150)}).strict();
const state = (status,reason) => supplementaryResponseSchema.parse({provider:'YAHOO_FINANCE',status,reason,identity:null,retrievedAt:null,reportedFinancialCurrency:null,observations:[]});
const allowedError = error => error?.code === 'RATE_LIMITED' ? 'RATE_LIMITED' : ['OPERATION_TIMEOUT','TIMEOUT'].includes(error?.code) ? 'TIMEOUT' : ['IDENTITY_MISMATCH'].includes(error?.code) ? 'IDENTITY_MISMATCH' : 'PROVIDER_UNAVAILABLE';
const identityNamesMatch = (left,right) => {
  if (verifyCompanyNameIdentity(left,right)) return true;
  try {
    const a=normalizeCompanyName(left), b=normalizeCompanyName(right);
    // Permit a legal suffix on exactly one side, while preserving every other
    // issuer token and refusing two different explicit legal suffixes.
    if (a.legalSuffixKey !== b.legalSuffixKey) return false;
    const aHasSuffix = a.compactKey !== a.legalSuffixKey, bHasSuffix = b.compactKey !== b.legalSuffixKey;
    return aHasSuffix !== bHasSuffix && (aHasSuffix ? a.tokenKey.startsWith(`${b.tokenKey} `) : b.tokenKey.startsWith(`${a.tokenKey} `));
  } catch { return false; }
};
const identityFrom = (resolution, data) => {
  const ticker = resolution?.ticker;
  const name = resolution?.canonicalName || data?.company?.name;
  const providerIdentity = data?.metadata?.providerIdentity;
  if (!(resolution?.verified === true || resolution?.providerVerified === true) || ['AMBIGUOUS','UNRESOLVED'].includes(resolution?.status) || providerIdentity?.verified !== true || providerIdentity?.provider !== 'IndianAPI' || providerIdentity?.ticker !== ticker || typeof ticker !== 'string' || !/^[A-Z0-9-]+\.NS$/.test(ticker) || data?.company?.ticker !== ticker || typeof name !== 'string' || !name.trim() || typeof providerIdentity?.companyName !== 'string' || !identityNamesMatch(name,providerIdentity.companyName)) return null;
  // BSE identifiers are never converted into guessed Yahoo listings.
  return {symbol:ticker,name:name.trim(),isin:data?.company?.isin ?? null,shareClass:resolution?.shareClass ?? null};
};
const buildObservation = (field, sourceModule, date, value, retrievedAt) => ({provider:'YAHOO_FINANCE',field,sourceModule,observationDate:date,reportingPeriod:date?'ANNUAL':'UNKNOWN',currency:null,monetaryScale:'UNKNOWN',accountingBasis:'UNKNOWN',definitionStatus:'UNVERIFIED',retrievedAt,availability:typeof value==='number'&&Number.isFinite(value)?'PRESENT':'MISSING',value:typeof value==='number'&&Number.isFinite(value)?value:null,calculationEligible:false});

// Production remains locked off pending independent transport and rights review.
// Tests may supply their own enabled predicate and synthetic client factory.
export const createSupplementaryFinancialService = ({enabled = () => false, clientFactory = async () => {
  const [{createYahooNativeVerification},{createYahooSafeTransport}] = await Promise.all([import('../prototypes/yahooFinanceNativeVerification.js'),import('../prototypes/yahooFinanceSafeTransport.js')]);
  const transport=createYahooSafeTransport();
  return createYahooNativeVerification({timeoutMs:3000,fetchImpl:transport.fetch});
}, ttlMs = 300000, maxEntries = 64, timeoutMs = 4000, now = Date.now} = {}) => {
  if (typeof enabled !== 'function' || typeof clientFactory !== 'function' || !Number.isInteger(ttlMs) || ttlMs<1 || ttlMs>300000 || !Number.isInteger(maxEntries) || maxEntries<1 || maxEntries>64 || !Number.isInteger(timeoutMs) || timeoutMs<1 || timeoutMs>4000) throw new TypeError('Invalid supplementary configuration');
  const cache = new Map(), inFlight = new Map();
  const acquire = async (identity, signal) => {
    try {
      const client=await waitForSignal(Promise.resolve().then(()=>{if(signal.aborted)throw signal.reason;return clientFactory();}),signal);
      if(signal.aborted)throw signal.reason;
      const summary=await waitForSignal(client.execute('quoteSummary',identity.symbol,{modules:['price','financialData','defaultKeyStatistics']},{signal}),signal);
      const price=summary?.price;
      if (price?.symbol!==identity.symbol || !['NSE','NSI'].includes(price?.exchangeName) || typeof price?.longName!=='string' || !identityNamesMatch(identity.name,price.longName) || (identity.isin && price.isin && identity.isin!==price.isin) || (identity.shareClass && (typeof price.shareClass !== 'string' || price.shareClass.toUpperCase()!==String(identity.shareClass).toUpperCase()))) return state('UNAVAILABLE','IDENTITY_MISMATCH');
      if(signal.aborted)throw signal.reason;
      const rows=await waitForSignal(client.execute('fundamentalsTimeSeries',identity.symbol,{period1:'2021-01-01',period2:'2027-01-01',type:'annual',module:'all'},{signal}),signal);
      if (!Array.isArray(rows) || rows.length>8) return state('UNAVAILABLE','PROVIDER_UNAVAILABLE');
      const at=new Date(now()).toISOString();
      const observations=[], seenDates=new Set();
      for(const row of rows){
        if (!(row?.date instanceof Date) || !Number.isFinite(row.date.getTime()) || row.periodType!=='12M' || row.TYPE!=='ALL') return state('UNAVAILABLE','PROVIDER_UNAVAILABLE');
        const date=row.date.toISOString().slice(0,10);
        if (seenDates.has(date)) return state('UNAVAILABLE','PROVIDER_UNAVAILABLE');
        seenDates.add(date);
        for(const field of annualFields) observations.push(buildObservation(field,'fundamentalsTimeSeries',date,row[field],at));
      }
      for(const [field,module] of Object.entries(summaryFields)) observations.push(buildObservation(field,'quoteSummary',null,summary[module]?.[field],at));
      if (!observations.some(item=>item.availability==='PRESENT')) return state('UNAVAILABLE','EMPTY_DATA');
      return supplementaryResponseSchema.parse({provider:'YAHOO_FINANCE',status:rows.length===0 || observations.some(item=>item.availability==='MISSING')?'PARTIAL':'AVAILABLE',reason:null,identity:{symbol:identity.symbol,issuerName:price.longName,exchange:'NSE',assurance:'PROVIDER_COMPARISON_ONLY'},retrievedAt:at,reportedFinancialCurrency:typeof summary.financialData?.financialCurrency==='string' && /^[A-Z]{3}$/.test(summary.financialData.financialCurrency) ? summary.financialData.financialCurrency : null,observations});
    } catch(error){ return state('UNAVAILABLE', signal.aborted ? (signal.reason?.code==='SUPPLEMENT_TIMEOUT'?'TIMEOUT':'CANCELLED') : allowedError(error)); }
  };
  const get = async ({resolution,financialData,signal} = {}) => {
    if (!enabled()) return state('DISABLED','DISABLED');
    if (signal?.aborted) return state('UNAVAILABLE','CANCELLED');
    const identity=identityFrom(resolution,financialData);
    if (!identity) return state('UNAVAILABLE','IDENTITY_UNRESOLVED');
    const primaryConfiguration = indianApiConfigurationKey();
    const key=JSON.stringify(['yahoo-native-v1',primaryConfiguration,identity]);
    const current=cache.get(key);
    if(current && current.expiresAt>now()){cache.delete(key);cache.set(key,current);return structuredClone(current.value);}
    if(current)cache.delete(key);
    let entry=inFlight.get(key);
    if(!entry){
      if(inFlight.size>=maxEntries)return state('UNAVAILABLE','PROVIDER_UNAVAILABLE');
      const controller=new AbortController();
      const timer=setTimeout(()=>controller.abort(Object.assign(new Error('timeout'),{code:'SUPPLEMENT_TIMEOUT'})),timeoutMs);timer.unref?.();
      entry={controller,consumers:0};
      entry.promise=acquire(identity,controller.signal).then(value=>{
        if (primaryConfiguration !== indianApiConfigurationKey() || !enabled()) return state('UNAVAILABLE','PROVIDER_UNAVAILABLE');
        if (!controller.signal.aborted && enabled() && (value.status==='AVAILABLE'||value.status==='PARTIAL')) {cache.set(key,{value:structuredClone(value),expiresAt:now()+ttlMs});while(cache.size>maxEntries)cache.delete(cache.keys().next().value);}
        return value;
      }).finally(()=>{clearTimeout(timer);if(inFlight.get(key)===entry)inFlight.delete(key);});
      inFlight.set(key,entry);
    }
    entry.consumers++;
    try {return structuredClone(await waitForSignal(entry.promise,signal));}
    catch{return state('UNAVAILABLE',signal?.reason?.name==='TimeoutError'?'TIMEOUT':'CANCELLED');}
    finally {entry.consumers--;if(entry.consumers===0 && inFlight.get(key)===entry){entry.controller.abort();inFlight.delete(key);}}
  };
  return Object.freeze({get,clear:()=>{cache.clear();for(const entry of inFlight.values())entry.controller.abort();inFlight.clear();},cacheSize:()=>cache.size});
};
export const supplementaryFinancialService = createSupplementaryFinancialService();
