import { isDeepStrictEqual } from "node:util";

const error = (code, reason, details = {}) => Object.assign(new Error(code), { code, parserDiagnostic: { reason, ...details } });
export const STATEMENT_FIELDS = Object.freeze([
  "totalRevenue", "netIncome", "basicEPS", "dilutedEPS", "EBIT", "EBITDA", "normalizedEBITDA",
  "operatingCashFlow", "capitalExpenditure", "capitalExpenditureReported", "freeCashFlow",
  "cashAndCashEquivalents", "totalDebt", "commonStockEquity", "ordinarySharesNumber",
  "interestExpense", "investedCapital", "workingCapital"
]);

// Parse only supported fields from the original fixture, never from the
// library's lossy transformed rows. This is not a live response contract.
export const parseFinancialFixture = (body, symbol, period) => {
  let parsed;
  try { parsed = JSON.parse(body); } catch { throw error("MALFORMED_RESPONSE", "INVALID_JSON"); }
  const results = parsed?.timeseries?.result;
  if (!Array.isArray(results) || parsed.timeseries.error != null || !["annual", "quarterly", "trailing"].includes(period)) throw error("MALFORMED_RESPONSE", "INVALID_ENVELOPE_OR_PERIOD");
  const expectedPeriod = period === "quarterly" ? "3M" : "12M";
  const supported = new Map(STATEMENT_FIELDS.map(field => [`${period}${field[0].toUpperCase()}${field.slice(1)}`, field]));
  const values = new Map(), rows = new Map(), emptyFields = new Set(), populatedFields = new Set();
  for (const [seriesIndex, series] of results.entries()) {
    const context = { seriesIndex };
    if (!series || typeof series !== "object" || Array.isArray(series)) throw error("MALFORMED_RESPONSE", "INVALID_SERIES", context);
    if (!series.meta || typeof series.meta !== "object" || Array.isArray(series.meta)) throw error("MALFORMED_RESPONSE", "INVALID_METADATA", context);
    if (!Array.isArray(series.meta.symbol) || series.meta.symbol.length !== 1 || series.meta.symbol[0] !== symbol) throw error("IDENTITY_MISMATCH", "INVALID_SYMBOL", context);
    // Yahoo can return an explicitly empty series as only meta.symbol and
    // meta.type. Treat this exact shape as absence, never as a zero or a row.
    if (!Object.hasOwn(series, "timestamp") && Object.keys(series).length === 1) {
      const metaKeys = Object.keys(series.meta).sort();
      if (metaKeys.length !== 2 || metaKeys[0] !== "symbol" || metaKeys[1] !== "type" || !Array.isArray(series.meta.type) || series.meta.type.length !== 1 || typeof series.meta.type[0] !== "string" || !/^(annual|quarterly|trailing)[A-Z][A-Za-z0-9]*$/.test(series.meta.type[0])) throw error("MALFORMED_RESPONSE", "INVALID_EMPTY_SERIES", context);
      const type = series.meta.type[0];
      if (!type.startsWith(period)) throw error("PERIOD_MISMATCH", "FIELD_PERIOD_MISMATCH", context);
      if (populatedFields.has(type)) throw error("CONFLICTING_OBSERVATIONS", "EMPTY_AND_POPULATED_SERIES", context);
      emptyFields.add(type);
      continue;
    }
    if (!Array.isArray(series.timestamp)) throw error("MALFORMED_RESPONSE", "MISSING_TIMESTAMP_ARRAY", context);
    const keys = Object.keys(series).filter(key => key !== "meta" && key !== "timestamp");
    if (keys.length !== 1 || !Array.isArray(series[keys[0]])) throw error("MALFORMED_RESPONSE", "INVALID_OBSERVATION_FIELD", { ...context, dataKeyCount: keys.length });
    const sourceField = keys[0];
    if (!/^(annual|quarterly|trailing)[A-Z][A-Za-z0-9]*$/.test(sourceField)) throw error("MALFORMED_RESPONSE", "INVALID_FIELD_IDENTIFIER", context);
    if (!sourceField.startsWith(period)) throw error("PERIOD_MISMATCH", "FIELD_PERIOD_MISMATCH", context);
    if (!Array.isArray(series.meta.type) || series.meta.type.length !== 1 || series.meta.type[0] !== sourceField) throw error("MALFORMED_RESPONSE", "METADATA_TYPE_MISMATCH", context);
    if (series.timestamp.length !== series[sourceField].length) throw error("MALFORMED_RESPONSE", "ARRAY_LENGTH_MISMATCH", { ...context, timestampCount: series.timestamp.length, observationCount: series[sourceField].length });
    if (emptyFields.has(sourceField)) throw error("CONFLICTING_OBSERVATIONS", "EMPTY_AND_POPULATED_SERIES", context);
    populatedFields.add(sourceField);
    for (let i = 0; i < series.timestamp.length; i++) {
      const item = series[sourceField][i];
      if (!item || typeof item !== "object" || Array.isArray(item)) throw error("MALFORMED_RESPONSE", "MISSING_OBSERVATION", { ...context, observationIndex: i });
      const value = item.reportedValue?.raw;
      if (typeof value !== "number" || !Number.isFinite(value)) throw error("MALFORMED_RESPONSE", "INVALID_NUMERIC_VALUE", { ...context, observationIndex: i });
      if (item.periodType !== expectedPeriod) throw error("CONFLICTING_OBSERVATIONS", "OBSERVATION_PERIOD_MISMATCH", { ...context, observationIndex: i });
      const timestamp = series.timestamp[i];
      if (!Number.isSafeInteger(timestamp)) throw error("MALFORMED_RESPONSE", "INVALID_TIMESTAMP", { ...context, observationIndex: i });
      const date = new Date(timestamp * 1000);
      if (!Number.isFinite(date.getTime()) || typeof item.asOfDate !== "string" || item.asOfDate !== date.toISOString().slice(0, 10)) throw error("MALFORMED_RESPONSE", "REPORTING_DATE_MISMATCH", { ...context, observationIndex: i });
      const key = `${timestamp}:${sourceField}`;
      const original = { meta: series.meta, item };
      if (values.has(key) && !isDeepStrictEqual(values.get(key), original)) throw error("CONFLICTING_OBSERVATIONS", "DUPLICATE_CONFLICT", { ...context, observationIndex: i });
      values.set(key, original);
      const field = supported.get(sourceField);
      if (field) {
        if (!rows.has(timestamp)) rows.set(timestamp, { TYPE: "ALL", date, periodType: expectedPeriod });
        rows.get(timestamp)[field] = value;
      }
    }
  }
  return [...rows.values()];
};
