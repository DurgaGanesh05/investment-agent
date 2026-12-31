import test from "node:test";
import assert from "node:assert/strict";
import { hasCompleteFinancialData } from "../src/utils/financialDataValidation.js";

const buildValidFinancialData = (overrides = {}) => ({
  company: {
    name: "Apple Inc.",
    ticker: "AAPL",
    issuerType: "CORPORATE"
  },
  market: {
    price: 210.5
  },
  financials: {
    annualPeriods: [
      {
        revenue: 391035000000,
        netIncome: 93736000000,
        eps: 6.08,
        totalAssets: 364980000000,
        totalLiabilities: 308030000000,
        cashAndEquivalents: 29943000000
      }
    ]
  },
  metadata: {
    completeness: {
      complete: true,
      coreAnalysisAvailable: true,
      status: "COMPLETE"
    },
    providerIdentity: {
      verified: true
    }
  },
  ...overrides
});

test("accepts financial data when completeness is COMPLETE and complete is true", () => {
  const data = buildValidFinancialData();
  assert.equal(hasCompleteFinancialData(data, "AAPL"), true);
});

test("accepts financial data when completeness is PARTIAL and complete is true", () => {
  const data = buildValidFinancialData({
    metadata: {
      completeness: {
        complete: true,
        coreAnalysisAvailable: true,
        status: "PARTIAL"
      },
      providerIdentity: {
        verified: true
      }
    }
  });
  assert.equal(hasCompleteFinancialData(data, "AAPL"), true);
});

test("rejects financial data when completeness is INCOMPLETE and complete is false", () => {
  const data = buildValidFinancialData({
    metadata: {
      completeness: {
        complete: false,
        coreAnalysisAvailable: false,
        status: "INCOMPLETE"
      },
      providerIdentity: {
        verified: true
      }
    }
  });
  assert.equal(hasCompleteFinancialData(data, "AAPL"), false);
});

test("rejects financial data when complete is false even if status is PARTIAL", () => {
  const data = buildValidFinancialData({
    metadata: {
      completeness: {
        complete: false,
        coreAnalysisAvailable: false,
        status: "PARTIAL"
      },
      providerIdentity: {
        verified: true
      }
    }
  });
  assert.equal(hasCompleteFinancialData(data, "AAPL"), false);
});

test("rejects financial data when providerIdentity is unverified", () => {
  const data = buildValidFinancialData({
    metadata: {
      completeness: {
        complete: true,
        coreAnalysisAvailable: true,
        status: "COMPLETE"
      },
      providerIdentity: {
        verified: false
      }
    }
  });
  assert.equal(hasCompleteFinancialData(data, "AAPL"), false);
});

test("rejects financial data when required financial period fields are missing", () => {
  const data = buildValidFinancialData({
    financials: {
      annualPeriods: [
        {
          revenue: 391035000000,
          netIncome: 93736000000,
          eps: null,
          totalAssets: 364980000000,
          totalLiabilities: 308030000000,
          cashAndEquivalents: 29943000000
        }
      ]
    }
  });
  assert.equal(hasCompleteFinancialData(data, "AAPL"), false);
});
