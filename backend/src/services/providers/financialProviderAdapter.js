import { AppError } from "../../utils/appError.js";

/**
 * Provider-Independent Financial Data Adapter Interface
 *
 * Every financial data provider adapter (e.g., IndianAPI in V1, or another
 * registered adapter in a future phase) must implement:
 *   - providerName: string
 *   - fetchFinancialBundle(providerSymbol: string, options?: object): Promise<RawProviderFinancialBundle>
 *
 * RawProviderFinancialBundle is strictly provider-neutral (no provider-specific
 * wrapper keys):
 * {
 *   provider: string,
 *   providerSymbol: string,
 *   retrievedAt: string, // ISO-8601
 *   identity: {
 *     name, ticker, providerSymbol, exchange, exchangeMic,
 *     country, currency, securityType, shareClass, isin
 *   },
 *   quote: {
 *     price, previousClose, marketCap, sharesOutstanding,
 *     currency, priceTimestamp, isDelayed
 *   },
 *   statements: {
 *     incomeStatements: Array<{
 *       fiscalDate, filingDate, periodType, currency,
 *       revenue, grossProfit, operatingIncome, netIncome, eps, dilutedShares
 *     }>,
 *     balanceSheets: Array<{
 *       fiscalDate, filingDate, periodType, currency,
 *       totalAssets, totalLiabilities, totalShareholderEquity,
 *       cashAndEquivalents, totalDebt
 *     }>,
 *     cashFlowStatements: Array<{
 *       fiscalDate, filingDate, periodType, currency,
 *       operatingCashFlow, capitalExpenditures, freeCashFlow
 *     }>
 *   }
 * }
 */

export const validateProviderAdapter = (adapter) => {
  if (!adapter || typeof adapter !== "object") {
    throw new AppError("Financial provider adapter must be an object.", 500, "INVALID_PROVIDER_ADAPTER");
  }
  if (typeof adapter.providerName !== "string" || !adapter.providerName.trim()) {
    throw new AppError("Financial provider adapter must define a non-empty providerName.", 500, "INVALID_PROVIDER_ADAPTER");
  }
  if (typeof adapter.fetchFinancialBundle !== "function") {
    throw new AppError(
      `Financial provider adapter "${adapter.providerName}" must implement fetchFinancialBundle().`,
      500,
      "INVALID_PROVIDER_ADAPTER"
    );
  }
  return adapter;
};

export const createFinancialProviderAdapter = (adapter) => {
  return validateProviderAdapter(adapter);
};
