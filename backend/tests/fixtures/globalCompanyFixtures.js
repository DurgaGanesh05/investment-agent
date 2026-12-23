/**
 * Synthetic Global Company Test Fixtures (US, India, International).
 *
 * NOTE: All figures below are explicitly synthetic test data designed for
 * deterministic verification of normalization, completeness, metrics, and
 * report validation. They do NOT imply live provider entitlement or coverage.
 */

const round4 = (n) => Math.round(n * 10000) / 10000;

export const buildCompanyFixture = ({
  companyName,
  canonicalTicker,
  providerSymbol,
  exchange,
  country,
  currency,
  securityType = "Common Stock",
  shareClass = null,
  isin = null,
  price,
  previousClose,
  marketCap,
  sharesOutstanding,
  incomeStatements,
  balanceSheets,
  cashFlowStatements = [],
  completenessStatus = "PARTIAL"
}) => {
  const latestInc = incomeStatements[0];
  const prevInc = incomeStatements[1] ?? null;
  const latestBal = balanceSheets[0];

  const expectedMetrics = {
    netProfitMargin: latestInc.revenue ? round4(latestInc.netIncome / latestInc.revenue) : null,
    returnOnAssets: latestBal.totalAssets ? round4(latestInc.netIncome / latestBal.totalAssets) : null,
    liabilityToAssetRatio: latestBal.totalAssets ? round4(latestBal.totalLiabilities / latestBal.totalAssets) : null,
    cashToLiabilityRatio: latestBal.totalLiabilities ? round4(latestBal.cashAndEquivalents / latestBal.totalLiabilities) : null,
    peRatio: latestInc.eps > 0 ? round4(price / latestInc.eps) : null,
    revenueGrowth:
      prevInc && prevInc.revenue > 0 && latestInc.revenue >= 0
        ? round4(latestInc.revenue / prevInc.revenue - 1)
        : null,
    netIncomeGrowth:
      prevInc && prevInc.netIncome > 0 && latestInc.netIncome >= 0
        ? round4(latestInc.netIncome / prevInc.netIncome - 1)
        : null
  };

  return {
    synthetic: true,
    companyName,
    canonicalTicker,
    providerSymbol,
    exchange,
    country,
    currency,
    securityType,
    shareClass,
    isin,
    price,
    previousClose,
    marketCap,
    sharesOutstanding,
    providerIdentity: {
      verified: true,
      provider: "Financial Modeling Prep",
      providerSymbol,
      companyName
    },
    incomeStatements,
    balanceSheets,
    cashFlowStatements,
    completenessStatus,
    expectedMetrics
  };
};

export const toMockFmpResponses = (fixture) => ({
  profile: [
    {
      symbol: fixture.providerSymbol,
      companyName: fixture.companyName,
      exchangeShortName: fixture.exchange,
      country: fixture.country,
      currency: fixture.currency,
      isin: fixture.isin,
      industry: fixture.industry ?? "Technology Services",
      sector: fixture.sector ?? "Technology",
      mktCap: fixture.marketCap,
      isEtf: false,
      isFund: false,
      isAdr: fixture.securityType === "ADR"
    }
  ],
  quote: [
    {
      symbol: fixture.providerSymbol,
      price: fixture.price,
      previousClose: fixture.previousClose,
      marketCap: fixture.marketCap,
      sharesOutstanding: fixture.sharesOutstanding,
      eps: fixture.incomeStatements[0]?.eps ?? null,
      timestamp: 1732620000
    }
  ],
  "income-statement": fixture.incomeStatements.map((s) => ({
    date: s.fiscalDate,
    filingDate: s.filingDate ?? null,
    period: "FY",
    reportedCurrency: s.currency ?? fixture.currency,
    revenue: s.revenue,
    grossProfit: s.grossProfit ?? null,
    operatingIncome: s.operatingIncome ?? null,
    netIncome: s.netIncome,
    eps: s.eps,
    weightedAverageShsDil: fixture.sharesOutstanding
  })),
  "balance-sheet-statement": fixture.balanceSheets.map((s) => ({
    date: s.fiscalDate,
    filingDate: s.filingDate ?? null,
    period: "FY",
    reportedCurrency: s.currency ?? fixture.currency,
    totalAssets: s.totalAssets,
    totalLiabilities: s.totalLiabilities,
    totalStockholdersEquity: s.totalShareholderEquity ?? null,
    cashAndCashEquivalents: s.cashAndEquivalents,
    totalDebt: s.totalDebt ?? null
  })),
  "cash-flow-statement": fixture.cashFlowStatements.map((s) => ({
    date: s.fiscalDate,
    filingDate: s.filingDate ?? null,
    period: "FY",
    reportedCurrency: s.currency ?? fixture.currency,
    operatingCashFlow: s.operatingCashFlow,
    capitalExpenditure: s.capitalExpenditures ?? null,
    freeCashFlow: s.freeCashFlow ?? null
  }))
});

const buildSyntheticVerifiedMetadata = (currency) => {
  const mk = (unit, cur = currency) => ({
    unit,
    currency: unit === "SHARES" ? null : cur,
    scale: "FULL",
    scaleVerification: "VERIFIED",
    scaleSource: "SYNTHETIC_TEST_FIXTURE",
    currencySource: unit === "SHARES" ? "MISSING" : "EXPLICIT"
  });
  return {
    market: {
      price: mk("CURRENCY_PER_SHARE"),
      previousClose: mk("CURRENCY_PER_SHARE"),
      marketCap: mk("CURRENCY"),
      sharesOutstanding: mk("SHARES")
    },
    statement: {
      revenue: mk("CURRENCY"),
      grossProfit: mk("CURRENCY"),
      operatingIncome: mk("CURRENCY"),
      netIncome: mk("CURRENCY"),
      eps: mk("CURRENCY_PER_SHARE"),
      dilutedShares: mk("SHARES"),
      totalAssets: mk("CURRENCY"),
      totalLiabilities: mk("CURRENCY"),
      totalShareholderEquity: mk("CURRENCY"),
      cashAndEquivalents: mk("CURRENCY"),
      totalDebt: mk("CURRENCY")
    }
  };
};

export const toLegacyFinancialData = (fixture) => {
  const verifiedMeta = buildSyntheticVerifiedMetadata(fixture.currency);
  const annualPeriods = fixture.incomeStatements.map((inc, idx) => {
    const bal = fixture.balanceSheets[idx] ?? {};
    return {
      fiscalDate: inc.fiscalDate,
      periodType: "Annual",
      alignmentVerificationStatus: "VERIFIED",
      consolidated: true,
      fieldMetadata: verifiedMeta.statement,
      revenue: inc.revenue,
      netIncome: inc.netIncome,
      eps: inc.eps,
      totalAssets: bal.totalAssets ?? null,
      totalLiabilities: bal.totalLiabilities ?? null,
      cashAndEquivalents: bal.cashAndEquivalents ?? null
    };
  });
  const latest = annualPeriods[0] ?? {};
  return {
    company: {
      name: fixture.companyName,
      ticker: fixture.providerSymbol,
      exchange: fixture.exchange,
      currency: fixture.currency,
      industry: fixture.industry ?? "Technology Services",
      sector: fixture.sector ?? "Technology",
      issuerType: fixture.issuerType ?? "CORPORATE"
    },
    market: {
      price: fixture.price,
      marketCap: fixture.marketCap,
      fieldMetadata: verifiedMeta.market
    },
    financials: {
      revenue: latest.revenue ?? null,
      netIncome: latest.netIncome ?? null,
      eps: latest.eps ?? null,
      totalAssets: latest.totalAssets ?? null,
      totalLiabilities: latest.totalLiabilities ?? null,
      cashAndEquivalents: latest.cashAndEquivalents ?? null,
      fieldMetadata: verifiedMeta.statement,
      annualPeriods
    },
    periods: {
      fiscalDate: latest.fiscalDate ?? null,
      periodType: "Annual"
    },
    metadata: {
      source: "Financial Modeling Prep",
      retrievedAt: "2026-11-26T12:00:00.000Z",
      providerIdentity: {
        verified: true,
        ticker: fixture.providerSymbol,
        companyName: fixture.companyName,
        provider: "Financial Modeling Prep"
      },
      completeness: {
        status: "COMPLETE",
        complete: true,
        consolidationCompatibility: "VERIFIED_COMPATIBLE",
        alignmentVerificationStatus: "VERIFIED",
        missingFields: []
      }
    }
  };
};

export const GLOBAL_COMPANY_FIXTURES = {
  // --- US (6) ---
  AAPL: buildCompanyFixture({
    companyName: "Apple Inc.",
    canonicalTicker: "AAPL",
    providerSymbol: "AAPL",
    exchange: "NASDAQ",
    country: "US",
    currency: "USD",
    isin: "US0378331005",
    price: 225,
    previousClose: 222,
    marketCap: 3400000000000,
    sharesOutstanding: 15100000000,
    incomeStatements: [
      { fiscalDate: "2025-09-27", filingDate: "2025-10-31", revenue: 400000000000, netIncome: 100000000000, eps: 7.5 },
      { fiscalDate: "2024-09-28", filingDate: "2024-11-01", revenue: 380000000000, netIncome: 95000000000, eps: 7.0 }
    ],
    balanceSheets: [
      { fiscalDate: "2025-09-27", filingDate: "2025-10-31", totalAssets: 360000000000, totalLiabilities: 280000000000, cashAndEquivalents: 70000000000 },
      { fiscalDate: "2024-09-28", filingDate: "2024-11-01", totalAssets: 350000000000, totalLiabilities: 270000000000, cashAndEquivalents: 65000000000 }
    ],
    cashFlowStatements: [
      { fiscalDate: "2025-09-27", filingDate: "2025-10-31", operatingCashFlow: 115000000000, capitalExpenditures: -10000000000, freeCashFlow: 105000000000 }
    ]
  }),
  MSFT: buildCompanyFixture({
    companyName: "Microsoft Corporation",
    canonicalTicker: "MSFT",
    providerSymbol: "MSFT",
    exchange: "NASDAQ",
    country: "US",
    currency: "USD",
    isin: "US5949181045",
    price: 420,
    previousClose: 416,
    marketCap: 3120000000000,
    sharesOutstanding: 7430000000,
    incomeStatements: [
      { fiscalDate: "2025-06-30", filingDate: "2025-07-30", revenue: 260000000000, netIncome: 91000000000, eps: 12.0 },
      { fiscalDate: "2024-06-30", filingDate: "2024-07-30", revenue: 240000000000, netIncome: 84000000000, eps: 11.2 }
    ],
    balanceSheets: [
      { fiscalDate: "2025-06-30", filingDate: "2025-07-30", totalAssets: 520000000000, totalLiabilities: 240000000000, cashAndEquivalents: 80000000000 },
      { fiscalDate: "2024-06-30", filingDate: "2024-07-30", totalAssets: 500000000000, totalLiabilities: 230000000000, cashAndEquivalents: 75000000000 }
    ],
    cashFlowStatements: [
      { fiscalDate: "2025-06-30", filingDate: "2025-07-30", operatingCashFlow: 120000000000, capitalExpenditures: -45000000000, freeCashFlow: 75000000000 }
    ]
  }),
  GOOGL: buildCompanyFixture({
    companyName: "Alphabet Inc.",
    canonicalTicker: "GOOGL",
    providerSymbol: "GOOGL",
    exchange: "NASDAQ",
    country: "US",
    currency: "USD",
    isin: "US02079K3059",
    price: 180,
    previousClose: 178,
    marketCap: 2200000000000,
    sharesOutstanding: 12200000000,
    incomeStatements: [
      { fiscalDate: "2025-12-31", revenue: 350000000000, netIncome: 95000000000, eps: 7.5 },
      { fiscalDate: "2024-12-31", revenue: 320000000000, netIncome: 80000000000, eps: 6.4 }
    ],
    balanceSheets: [
      { fiscalDate: "2025-12-31", totalAssets: 450000000000, totalLiabilities: 120000000000, cashAndEquivalents: 100000000000 },
      { fiscalDate: "2024-12-31", totalAssets: 420000000000, totalLiabilities: 115000000000, cashAndEquivalents: 95000000000 }
    ]
  }),
  AMZN: buildCompanyFixture({
    companyName: "Amazon.com, Inc.",
    canonicalTicker: "AMZN",
    providerSymbol: "AMZN",
    exchange: "NASDAQ",
    country: "US",
    currency: "USD",
    isin: "US0231351067",
    price: 210,
    previousClose: 208,
    marketCap: 2180000000000,
    sharesOutstanding: 10400000000,
    incomeStatements: [
      { fiscalDate: "2025-12-31", revenue: 640000000000, netIncome: 52000000000, eps: 5.0 },
      { fiscalDate: "2024-12-31", revenue: 580000000000, netIncome: 40000000000, eps: 3.9 }
    ],
    balanceSheets: [
      { fiscalDate: "2025-12-31", totalAssets: 580000000000, totalLiabilities: 330000000000, cashAndEquivalents: 85000000000 },
      { fiscalDate: "2024-12-31", totalAssets: 530000000000, totalLiabilities: 310000000000, cashAndEquivalents: 75000000000 }
    ]
  }),
  "BRK.A": buildCompanyFixture({
    companyName: "Berkshire Hathaway Inc.",
    canonicalTicker: "BRK.A",
    providerSymbol: "BRK.A",
    exchange: "NYSE",
    country: "US",
    currency: "USD",
    shareClass: "Class A",
    isin: "US0846701086",
    price: 680000,
    previousClose: 678000,
    marketCap: 980000000000,
    sharesOutstanding: 1440000,
    incomeStatements: [
      { fiscalDate: "2025-12-31", revenue: 370000000000, netIncome: 80000000000, eps: 55000 },
      { fiscalDate: "2024-12-31", revenue: 360000000000, netIncome: 75000000000, eps: 52000 }
    ],
    balanceSheets: [
      { fiscalDate: "2025-12-31", totalAssets: 1100000000000, totalLiabilities: 500000000000, cashAndEquivalents: 300000000000 },
      { fiscalDate: "2024-12-31", totalAssets: 1050000000000, totalLiabilities: 480000000000, cashAndEquivalents: 250000000000 }
    ]
  }),
  "BRK.B": buildCompanyFixture({
    companyName: "Berkshire Hathaway Inc.",
    canonicalTicker: "BRK.B",
    providerSymbol: "BRK.B",
    exchange: "NYSE",
    country: "US",
    currency: "USD",
    shareClass: "Class B",
    isin: "US0846707026",
    price: 453.33,
    previousClose: 452.0,
    marketCap: 980000000000,
    sharesOutstanding: 2160000000,
    incomeStatements: [
      { fiscalDate: "2025-12-31", revenue: 370000000000, netIncome: 80000000000, eps: 36.67 },
      { fiscalDate: "2024-12-31", revenue: 360000000000, netIncome: 75000000000, eps: 34.67 }
    ],
    balanceSheets: [
      { fiscalDate: "2025-12-31", totalAssets: 1100000000000, totalLiabilities: 500000000000, cashAndEquivalents: 300000000000 },
      { fiscalDate: "2024-12-31", totalAssets: 1050000000000, totalLiabilities: 480000000000, cashAndEquivalents: 250000000000 }
    ]
  }),

  // --- India (6) ---
  "HDFCBANK.NS": buildCompanyFixture({
    companyName: "HDFC Bank Limited",
    canonicalTicker: "HDFCBANK",
    providerSymbol: "HDFCBANK.NS",
    exchange: "NSE",
    country: "IN",
    currency: "INR",
    isin: "INE040A01034",
    price: 1750,
    previousClose: 1735,
    marketCap: 13300000000000,
    sharesOutstanding: 7600000000,
    incomeStatements: [
      { fiscalDate: "2026-03-31", revenue: 2800000000000, netIncome: 650000000000, eps: 85.5 },
      { fiscalDate: "2025-03-31", revenue: 2500000000000, netIncome: 580000000000, eps: 76.3 }
    ],
    balanceSheets: [
      { fiscalDate: "2026-03-31", totalAssets: 36000000000000, totalLiabilities: 31500000000000, cashAndEquivalents: 2200000000000 },
      { fiscalDate: "2025-03-31", totalAssets: 34000000000000, totalLiabilities: 29800000000000, cashAndEquivalents: 2000000000000 }
    ]
  }),
  "RELIANCE.NS": buildCompanyFixture({
    companyName: "Reliance Industries Limited",
    canonicalTicker: "RELIANCE",
    providerSymbol: "RELIANCE.NS",
    exchange: "NSE",
    country: "IN",
    currency: "INR",
    isin: "INE002A01018",
    price: 1300,
    previousClose: 1290,
    marketCap: 17600000000000,
    sharesOutstanding: 13530000000,
    incomeStatements: [
      { fiscalDate: "2026-03-31", revenue: 9500000000000, netIncome: 750000000000, eps: 55.4 },
      { fiscalDate: "2025-03-31", revenue: 9000000000000, netIncome: 700000000000, eps: 51.7 }
    ],
    balanceSheets: [
      { fiscalDate: "2026-03-31", totalAssets: 17500000000000, totalLiabilities: 9000000000000, cashAndEquivalents: 1800000000000 },
      { fiscalDate: "2025-03-31", totalAssets: 16500000000000, totalLiabilities: 8600000000000, cashAndEquivalents: 1600000000000 }
    ]
  }),
  "INFY.NS": buildCompanyFixture({
    companyName: "Infosys Limited",
    canonicalTicker: "INFY",
    providerSymbol: "INFY.NS",
    exchange: "NSE",
    country: "IN",
    currency: "INR",
    isin: "INE009A01021",
    price: 1850,
    previousClose: 1840,
    marketCap: 7680000000000,
    sharesOutstanding: 4150000000,
    incomeStatements: [
      { fiscalDate: "2026-03-31", revenue: 1650000000000, netIncome: 270000000000, eps: 65.0 },
      { fiscalDate: "2025-03-31", revenue: 1550000000000, netIncome: 250000000000, eps: 60.2 }
    ],
    balanceSheets: [
      { fiscalDate: "2026-03-31", totalAssets: 1400000000000, totalLiabilities: 500000000000, cashAndEquivalents: 280000000000 },
      { fiscalDate: "2025-03-31", totalAssets: 1350000000000, totalLiabilities: 480000000000, cashAndEquivalents: 260000000000 }
    ],
    cashFlowStatements: [
      { fiscalDate: "2026-03-31", operatingCashFlow: 310000000000, capitalExpenditures: -25000000000, freeCashFlow: 285000000000 }
    ]
  }),
  "TCS.NS": buildCompanyFixture({
    companyName: "Tata Consultancy Services Limited",
    canonicalTicker: "TCS",
    providerSymbol: "TCS.NS",
    exchange: "NSE",
    country: "IN",
    currency: "INR",
    isin: "INE467B01029",
    price: 4100,
    previousClose: 4080,
    marketCap: 14800000000000,
    sharesOutstanding: 3618000000,
    incomeStatements: [
      { fiscalDate: "2026-03-31", revenue: 2500000000000, netIncome: 480000000000, eps: 132.5 },
      { fiscalDate: "2025-03-31", revenue: 2400000000000, netIncome: 460000000000, eps: 127.0 }
    ],
    balanceSheets: [
      { fiscalDate: "2026-03-31", totalAssets: 1500000000000, totalLiabilities: 500000000000, cashAndEquivalents: 350000000000 },
      { fiscalDate: "2025-03-31", totalAssets: 1450000000000, totalLiabilities: 480000000000, cashAndEquivalents: 330000000000 }
    ]
  }),
  "ICICIBANK.NS": buildCompanyFixture({
    companyName: "ICICI Bank Limited",
    canonicalTicker: "ICICIBANK",
    providerSymbol: "ICICIBANK.NS",
    exchange: "NSE",
    country: "IN",
    currency: "INR",
    isin: "INE090A01021",
    price: 1280,
    previousClose: 1270,
    marketCap: 9000000000000,
    sharesOutstanding: 7030000000,
    incomeStatements: [
      { fiscalDate: "2026-03-31", revenue: 2100000000000, netIncome: 450000000000, eps: 64.0 },
      { fiscalDate: "2025-03-31", revenue: 1900000000000, netIncome: 410000000000, eps: 58.3 }
    ],
    balanceSheets: [
      { fiscalDate: "2026-03-31", totalAssets: 23000000000000, totalLiabilities: 20200000000000, cashAndEquivalents: 1400000000000 },
      { fiscalDate: "2025-03-31", totalAssets: 21000000000000, totalLiabilities: 18500000000000, cashAndEquivalents: 1300000000000 }
    ]
  }),
  "INFY.BO": buildCompanyFixture({
    companyName: "Infosys Limited",
    canonicalTicker: "INFY",
    providerSymbol: "INFY.BO",
    exchange: "BSE",
    country: "IN",
    currency: "INR",
    isin: "INE009A01021",
    price: 1851.2,
    previousClose: 1841.0,
    marketCap: 7685000000000,
    sharesOutstanding: 4150000000,
    incomeStatements: [
      { fiscalDate: "2026-03-31", revenue: 1650000000000, netIncome: 270000000000, eps: 65.0 },
      { fiscalDate: "2025-03-31", revenue: 1550000000000, netIncome: 250000000000, eps: 60.2 }
    ],
    balanceSheets: [
      { fiscalDate: "2026-03-31", totalAssets: 1400000000000, totalLiabilities: 500000000000, cashAndEquivalents: 280000000000 },
      { fiscalDate: "2025-03-31", totalAssets: 1350000000000, totalLiabilities: 480000000000, cashAndEquivalents: 260000000000 }
    ]
  }),

  // --- International (3) ---
  "7203.T": buildCompanyFixture({
    companyName: "Toyota Motor Corporation",
    canonicalTicker: "7203",
    providerSymbol: "7203.T",
    exchange: "JPX",
    country: "JP",
    currency: "JPY",
    isin: "JP3633400001",
    price: 2700,
    previousClose: 2680,
    marketCap: 36000000000000,
    sharesOutstanding: 13300000000,
    incomeStatements: [
      { fiscalDate: "2026-03-31", revenue: 46000000000000, netIncome: 4800000000000, eps: 360.0 },
      { fiscalDate: "2025-03-31", revenue: 45000000000000, netIncome: 4600000000000, eps: 345.0 }
    ],
    balanceSheets: [
      { fiscalDate: "2026-03-31", totalAssets: 92000000000000, totalLiabilities: 56000000000000, cashAndEquivalents: 9500000000000 },
      { fiscalDate: "2025-03-31", totalAssets: 90000000000000, totalLiabilities: 55000000000000, cashAndEquivalents: 9000000000000 }
    ]
  }),
  "005930.KS": buildCompanyFixture({
    companyName: "Samsung Electronics Co., Ltd.",
    canonicalTicker: "005930",
    providerSymbol: "005930.KS",
    exchange: "KSC",
    country: "KR",
    currency: "KRW",
    isin: "KR7005930003",
    price: 60000,
    previousClose: 59500,
    marketCap: 358000000000000,
    sharesOutstanding: 5969000000,
    incomeStatements: [
      { fiscalDate: "2025-12-31", revenue: 300000000000000, netIncome: 34000000000000, eps: 5000.0 },
      { fiscalDate: "2024-12-31", revenue: 280000000000000, netIncome: 30000000000000, eps: 4400.0 }
    ],
    balanceSheets: [
      { fiscalDate: "2025-12-31", totalAssets: 480000000000000, totalLiabilities: 110000000000000, cashAndEquivalents: 95000000000000 },
      { fiscalDate: "2024-12-31", totalAssets: 460000000000000, totalLiabilities: 105000000000000, cashAndEquivalents: 90000000000000 }
    ]
  }),
  "VOD.L": buildCompanyFixture({
    companyName: "Vodafone Group Plc",
    canonicalTicker: "VOD",
    providerSymbol: "VOD.L",
    exchange: "LSE",
    country: "GB",
    currency: "GBP",
    isin: "GB00BH4HKS39",
    price: 0.72,
    previousClose: 0.71,
    marketCap: 18500000000,
    sharesOutstanding: 25700000000,
    incomeStatements: [
      { fiscalDate: "2026-03-31", revenue: 37000000000, netIncome: 1500000000, eps: 0.06 },
      { fiscalDate: "2025-03-31", revenue: 36500000000, netIncome: 1400000000, eps: 0.055 }
    ],
    balanceSheets: [
      { fiscalDate: "2026-03-31", totalAssets: 140000000000, totalLiabilities: 85000000000, cashAndEquivalents: 9000000000 },
      { fiscalDate: "2025-03-31", totalAssets: 138000000000, totalLiabilities: 84000000000, cashAndEquivalents: 8500000000 }
    ]
  })
};
