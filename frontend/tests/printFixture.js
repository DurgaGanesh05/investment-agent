// Entirely fictional companies and values for offline rendering checks.
import methods from "./valuationMethods.json" with { type: "json" };

export function printFixture(kind = "corporate") {
  const bank = kind === "bank";
  const missing = kind === "missing";
  const ticker = bank ? "EXBANK.NS" : missing ? "SAMPLE.NS" : "EXAMPLE.NS";
  const company = bank ? "Example Bank" : missing ? "Sample Manufacturing" : "Example Industries";
  const currency = "INR";
  const amount = {currency, currencySource:"EXCHANGE_POLICY", scale:"FULL", scaleVerification:"POLICY_VERIFIED",
    scaleSource:"INDIANAPI_STOCK_INR_CRORES_POLICY", unit:"CURRENCY"};
  const share = {...amount,scaleSource:"INDIANAPI_STOCK_INR_PER_SHARE_POLICY",unit:"CURRENCY_PER_SHARE"};
  function period(fiscalDate,i) {
    const values = {netIncome:[50000000,0,-25000000,30000000,42000000][i],eps:[5,0,-2.5,3,4.2][i],
      totalAssets:800000000,totalLiabilities:360000000,totalShareholderEquity:440000000,
      ...(bank ? {interestIncomeBank:150000000, netInterestIncome:80000000, totalInterestExpense:70000000} :
        {revenue:500000000,grossProfit:120000000,operatingIncome:80000000,totalDebt:90000000}),
      operatingCashFlow:60000000,capitalExpenditures:-10000000};
    return {fiscalDate,currency,periodType:"Annual",alignmentVerificationStatus:"UNVERIFIED",reportingBasis:"UNKNOWN",...values,
      fieldMetadata:Object.fromEntries(Object.keys(values).map(k=>[k,k==="eps"?share:amount])),
      incomeStatement:{fiscalDate},balanceSheet:{fiscalDate},cashFlowStatement:{fiscalDate,usable:!bank && !missing}};
  }
  const annualPeriods = ["2026-03-31","2025-03-31","2024-03-31","2023-03-31","2022-03-31"].slice(0,missing?1:bank?2:5).map(period);
  const balanceSheetAnnualPeriods = missing ? [] : [period("2026-06-30",0),...annualPeriods.slice(0,bank?1:4)];
  // The limited example has annual inputs but no authorized current metrics.
  const current = missing
    ? {peRatio:null,netProfitMargin:null,returnOnAssets:null,liabilityToAssetRatio:null}
    : {peRatio:20,netProfitMargin:bank?null:0.1,returnOnAssets:0.0625,liabilityToAssetRatio:0.45};
  return {
    company,ticker,industry:bank?"Regional banks":"Industrial equipment",
    overview:bank?"The example bank earns interest on lending and incurs interest expense on deposits. The supplied statements cover two annual periods.":
      "The example manufacturer supplies equipment to industrial customers. Its dependence on large orders makes the timing of deliveries important to reported earnings.",
    investmentThesis:bank?"Funding costs and loan performance are central to the assessment. Credit quality remains uncertain.":
      "The investment case depends on repeat orders and cost discipline. The available evidence does not establish the durability of either.",
    fundamentalAssessment:{
      businessQuality:bank?"Deposit stability could support lending capacity through a credit cycle.":"Repeat orders may support demand, but contracts can shift between fiscal periods.",
      competitiveAdvantage:bank?"Customer retention and funding costs require further evidence.":"Service relationships may help retain customers. The evidence does not establish pricing power.",
      financialHealth:"The reporting basis is unknown. Individual observations cannot establish a reliable trend."
    },
    strengths:bank?["Interest income is supported by the supplied statements."]:["The company has an established product offering.","Service relationships may support repeat business."],
    risks:bank?["Borrower stress could affect loan performance."]:["Order timing may cause uneven demand.","Materials costs can affect profitability."],
    keyCatalysts:["Additional disclosures could clarify the operating outlook."],
    keyConcerns:["The evidence does not establish the impact of proposed changes."],
    bullCase:bank?"Stable funding costs could support the lending business.":"Repeat demand could support more predictable production.",
    bearCase:bank?"A deterioration in loan quality could require higher provisions.":"Delayed orders could leave production capacity underused.",
    reasoning:"The financial evidence is incomplete. An isolated earnings observation cannot resolve uncertainty over future operations or establish a suitable valuation benchmark.",
    recommendation:null,confidence:null,notice:"Offline fixture · Fictional issuer and financial observations.",
    resolution:{ticker,exchange:"NSE",providerVerified:true,verificationStatus:"PROVIDER_VERIFIED",financialDataStatus:"PARTIAL"},
    financialData:{company:{ticker,name:company,issuerType:bank?"BANK":"CORPORATE"},
      market:{price:100,currency,priceTimestamp:null,fieldMetadata:{price:share}},
      financials:{annualPeriods,balanceSheetAnnualPeriods,cashAndEquivalents:null,
        ...(!missing && {eps:annualPeriods[0].eps,netIncome:annualPeriods[0].netIncome,
          totalAssets:annualPeriods[0].totalAssets,totalLiabilities:annualPeriods[0].totalLiabilities,
          ...(!bank && {revenue:annualPeriods[0].revenue}),fieldMetadata:annualPeriods[0].fieldMetadata})},
      periods:{fiscalDate:annualPeriods[0].fiscalDate},
      metadata:{source:"IndianAPI",providerIdentity:{provider:"IndianAPI",verified:true,ticker},
        completeness:{complete:true,status:"PARTIAL",reportingBasis:"UNKNOWN"},retrievedAt:"2026-07-17T09:30:00Z"}},
    financialMetrics:{current,annual:annualPeriods.map(({fiscalDate})=>({fiscalDate,netProfitMargin:null,returnOnAssets:null,liabilityToAssetRatio:null}))},
    ratingAssessment:{status:"INSUFFICIENT_EVIDENCE",rating:null,reasons:["NO_VALIDATED_DIRECTIONAL_RATING_METHOD",
      bank?"ELIGIBLE_BANK_VALUATION_UNAVAILABLE":"ELIGIBLE_VALUATION_UNAVAILABLE"]},
    supplementaryFinancialData:{provider:"YAHOO_FINANCE",status:"UNAVAILABLE"},
    ...(missing?{}:{
      valuationAssessment:{classification:null,methods:methods.corp.map(m=>(bank && methods.bankChanges.find(b=>b.method===m.method))||m)},
      governanceAssessment:{status:"PARTIAL",evidence:[
        {sourceRef:"externalResearch.results[0]",classification:"UNCONFIRMED_CLAIM",topics:["BOARD_AND_MANAGEMENT"]},
        {sourceRef:"externalResearch.results[1]",classification:"ATTRIBUTED_REPORT",topics:["DISCLOSURE_AND_TRANSPARENCY"]}],
        unavailable:["INDEPENDENTLY_CONFIRMED_REGULATORY_FINDINGS"],topicsWithoutEvidence:["AUDITOR_AND_OPINION"]},
      externalResearch:{metadata:{retrievedAt:"2026-07-17T09:35:00Z"},results:[
        {title:"Possible board changes discussed ahead of the annual meeting",announcementStatus:"REPORTED_UNCONFIRMED"},
        {title:"Proposed updates to disclosure procedures remain subject to review by the company and its regulator",announcementStatus:"PENDING_APPROVAL"},
        {title:"Issuer outlines a proposed reporting timetable for the coming year",announcementStatus:"PROPOSED"},
        {title:"Archive of annual meeting materials",announcementStatus:"UNKNOWN"}
      ].map((entry,i)=>({...entry,domain:"example.org",url:i===3?"javascript:void(0)":"https://example.org/report-"+i,
        publishedDate:"2026-07-10T08:00:00Z",isStale:false,sourceType:"other"}))}
    })
  };
}
