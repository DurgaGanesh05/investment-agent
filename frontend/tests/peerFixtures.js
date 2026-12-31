// Synthetic offline demonstrations only. No provider, controller, or environment imports.
import { describePeer, comparePeers } from "../../backend/src/services/peerComparisonService.js";

function snapshot(ticker, type, unknown, index) {
  const bank = type === "BANK";
  const name = index === 0 ? (bank ? "Example Bank" : "Example Industries") :
    ["", "Northstar", "Meridian", "Evergreen"][index] + (bank ? " Bank" : " Industries");
  const company = { name, ticker, issuerType:type, industry:bank ? "Regional Banks" : "Steel",
    issuerTypeBasis:'VERIFIED_' + type + '_INDUSTRY_AND_STATEMENTS', industrySource:"INDIANAPI_STOCK_INDUSTRY" };
  const values = { netIncome:8, eps:2, totalAssets:100, totalLiabilities:[55,50,60,35][index],
    totalShareholderEquity:45, ...(bank ? {interestIncomeBank:35,netInterestIncome:15,nonInterestIncomeBank:10} :
      {revenue:100, totalCurrentAssets:[30,20,10,40][index], totalCurrentLiabilities:20,totalDebt:5}) };
  const fiscalDate = "2025-03-31";
  const statement = {fiscalDate, consolidated:unknown ? null : true};
  const period = {...values, fiscalDate, periodType:"Annual", currency:"INR",
    reportingBasis:unknown ? "UNKNOWN" : "CONSOLIDATED",
    fieldMetadata:Object.fromEntries(Object.keys(values).map(k => [k, {currency:"INR", scale:"FULL",
      unit:k === "eps" ? "CURRENCY_PER_SHARE" : "CURRENCY",scaleVerification:"VERIFIED"}])),
    balanceSheet:statement, incomeStatement:{...statement, reportingPeriodStart:unknown ? null : "2024-04-01",
      reportingPeriodEnd:unknown ? null : fiscalDate}};
  return {company, financials:{...period,annualPeriods:[period]},market:{price:10},
    metadata:{source:"IndianAPI",retrievedAt:"2026-01-01T00:00:00Z",completeness:{complete:true,status:"PARTIAL"},
      providerIdentity:{verified:true,provider:"IndianAPI",ticker,companyName:name}}};
}

export function demo(type = "CORPORATE", unknown = false, peers = ["NORTH.NS","MERIDIAN.NS"]) {
  const ticker = type === "BANK" ? "EXBANK.NS" : "EXAMPLE.NS";
  const financialData = snapshot(ticker,type,unknown,0);
  const report = { ticker,company:financialData.company.name,industry:financialData.company.industry,financialData,
    resolution:{ticker,verificationStatus:"PROVIDER_VERIFIED",providerVerified:true,financialDataStatus:"PARTIAL"},
    recommendation:null,confidence:null,overview:"Offline demonstration", investmentThesis:"Example",bullCase:"Example",
    bearCase:"Example",reasoning:"Example",strengths:["Example"],risks:["Example"],keyCatalysts:["Example"],
    keyConcerns:["Example"],fundamentalAssessment:{businessQuality:"Example",competitiveAdvantage:"Example",financialHealth:"Example"},
    financialMetrics:{current:{netProfitMargin:null,returnOnAssets:null,liabilityToAssetRatio:null,peRatio:null},
      annual:[{fiscalDate:"2025-03-31",netProfitMargin:null,returnOnAssets:null,liabilityToAssetRatio:null}]} };
  const primary = {input:ticker,status:"AVAILABLE",...describePeer(financialData)};
  const rows = peers.map((input,i) => {
    if (input === "Missing") return {input,status:"EXCLUDED",identity:null,reason:"COMPANY_NOT_FOUND"};
    if (input === "Multiple") return {input,status:"AMBIGUOUS",identity:null,reason:"AMBIGUOUS_COMPANY",
      candidates:[{ticker:"MERIDIAN.NS",exchange:"NSE",canonicalName:"Meridian",shareClass:null}]};
    return {input,status:"AVAILABLE",...describePeer(snapshot(input,type,unknown,i+1))};
  });
  return {report,body:{company:ticker,peers},data:comparePeers(primary,rows)};
}
