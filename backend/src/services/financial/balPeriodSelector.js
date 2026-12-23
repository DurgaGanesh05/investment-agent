/**
 * Shared pure BAL-period selection and duplicate-conflict policy for
 * currentRatio and workingCapital.
 *
 * Zero dependencies on other services to avoid circular imports.
 */

const isFiniteNumber = (value) => typeof value === "number" && Number.isFinite(value);

export const isValidIsoFiscalDate = (date) => {
  if (typeof date !== "string") return false;
  const match = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (m < 1 || m > 12) return false;
  const daysInMonth = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const isLeap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const maxDay = m === 2 && isLeap ? 29 : daysInMonth[m];
  return d >= 1 && d <= maxDay;
};

export const resolveBalReportingBasis = (record) => {
  if (!record || typeof record !== "object") return "UNKNOWN";
  if (
    record.reportingBasis === "CONSOLIDATED" ||
    record.reportingBasis === "STANDALONE" ||
    record.reportingBasis === "UNKNOWN"
  ) {
    return record.reportingBasis;
  }
  const balMeta = record.balanceStatement ?? record.balanceSheet ?? null;
  if (typeof balMeta?.consolidated === "boolean") {
    return balMeta.consolidated ? "CONSOLIDATED" : "STANDALONE";
  }
  if (typeof record.consolidated === "boolean") {
    return record.consolidated ? "CONSOLIDATED" : "STANDALONE";
  }
  return "UNKNOWN";
};

const normalizeCurrency = (value) => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(trimmed) ? trimmed : null;
};

export const isBalFieldMetadataVerified = (fieldMetadata, field) => {
  const meta = fieldMetadata?.[field];
  if (!meta || typeof meta !== "object") return false;
  if (
    (meta.scaleVerification !== "VERIFIED" && meta.scaleVerification !== "POLICY_VERIFIED") ||
    !meta.scale ||
    meta.scale === "UNKNOWN"
  ) {
    return false;
  }
  if (meta.unit !== "CURRENCY") return false;
  const cur = normalizeCurrency(meta.currency);
  if (!cur || !meta.currencySource || meta.currencySource === "MISSING") {
    return false;
  }
  return true;
};

export const getBalRecordDate = (record) => {
  if (!record || typeof record !== "object") return null;
  const balMeta = record.balanceStatement ?? record.balanceSheet ?? null;
  return balMeta ? balMeta.fiscalDate : record.fiscalDate;
};

export const isBalRecordStructurallyAnnual = (record) => {
  if (!record || typeof record !== "object") return false;
  if (record.periodType !== "Annual") return false;
  const balMeta = record.balanceStatement ?? record.balanceSheet ?? null;
  if (balMeta?.periodType && balMeta.periodType !== "Annual") return false;
  const balDate = getBalRecordDate(record);
  return isValidIsoFiscalDate(balDate);
};

export const isBalRecordEligible = (record) => {
  if (!isBalRecordStructurallyAnnual(record)) return false;
  if (record.balConflict === true) return false;
  if (!isFiniteNumber(record.totalCurrentAssets) || !isFiniteNumber(record.totalCurrentLiabilities)) {
    return false;
  }
  const meta = record.fieldMetadata ?? null;
  if (
    !isBalFieldMetadataVerified(meta, "totalCurrentAssets") ||
    !isBalFieldMetadataVerified(meta, "totalCurrentLiabilities")
  ) {
    return false;
  }
  const assetsMeta = meta.totalCurrentAssets;
  const liabMeta = meta.totalCurrentLiabilities;
  const assetsCur = normalizeCurrency(assetsMeta.currency);
  const liabCur = normalizeCurrency(liabMeta.currency);
  if (!assetsCur || !liabCur || assetsCur !== liabCur) return false;
  if (assetsMeta.scale !== liabMeta.scale) return false;
  return true;
};

const fieldMetaSignature = (meta) => {
  if (!meta || typeof meta !== "object") return "";
  return [
    meta.unit ?? "",
    normalizeCurrency(meta.currency) ?? "",
    meta.scale ?? "",
    meta.scaleVerification ?? "",
    meta.currencySource ?? ""
  ].join("|");
};

export const areExactBalMetricDuplicates = (left, right) => {
  if (!left || !right) return false;
  if (getBalRecordDate(left) !== getBalRecordDate(right)) return false;
  if (left.periodType !== right.periodType) return false;
  if (resolveBalReportingBasis(left) !== resolveBalReportingBasis(right)) return false;
  if (left.totalCurrentAssets !== right.totalCurrentAssets) return false;
  if (left.totalCurrentLiabilities !== right.totalCurrentLiabilities) return false;
  if (normalizeCurrency(left.currency) !== normalizeCurrency(right.currency)) return false;
  if (
    fieldMetaSignature(left.fieldMetadata?.totalCurrentAssets) !==
    fieldMetaSignature(right.fieldMetadata?.totalCurrentAssets)
  ) {
    return false;
  }
  if (
    fieldMetaSignature(left.fieldMetadata?.totalCurrentLiabilities) !==
    fieldMetaSignature(right.fieldMetadata?.totalCurrentLiabilities)
  ) {
    return false;
  }
  return true;
};

/**
 * Resolves duplicates sharing (fiscalDate, Annual, reportingBasis):
 * - Case A: Exact duplicates -> deduplicate to first.
 * - Case B: One eligible + one or more ineligible -> return eligible (no field merging).
 * - Case C: Conflicting eligible duplicates -> return fail-closed balConflict marker.
 */
export const resolveDuplicateBalRecords = (records = []) => {
  if (!Array.isArray(records) || records.length === 0) return null;
  if (records.length === 1) return records[0];

  const existingConflict = records.find((r) => r?.balConflict === true);
  if (existingConflict) return existingConflict;

  const eligible = records.filter(isBalRecordEligible);
  if (eligible.length === 0) {
    return records[0];
  }
  if (eligible.length === 1) {
    return eligible[0];
  }

  const anchor = eligible[0];
  const allExact = eligible.every((candidate) => areExactBalMetricDuplicates(anchor, candidate));
  if (allExact) {
    return anchor;
  }

  const fiscalDate = getBalRecordDate(anchor) ?? anchor.fiscalDate ?? "unknown";
  const basis = resolveBalReportingBasis(anchor);
  return {
    ...anchor,
    totalCurrentAssets: null,
    totalCurrentLiabilities: null,
    balConflict: true,
    balConflictReason: `conflicting duplicate BAL records for ${fiscalDate} (${basis})`
  };
};

const BASIS_TIERS = ["CONSOLIDATED", "STANDALONE", "UNKNOWN"];

/**
 * Selects the deterministic BAL record for a single Annual fiscalDate using
 * CONSOLIDATED -> STANDALONE -> UNKNOWN priority and duplicate-conflict rules.
 */
export const selectBestBalRecordForDate = (records = [], targetFiscalDate = null) => {
  const candidates = (Array.isArray(records) ? records : []).filter((record) => {
    if (!isBalRecordStructurallyAnnual(record)) return false;
    if (targetFiscalDate !== null && getBalRecordDate(record) !== targetFiscalDate) return false;
    return true;
  });

  if (candidates.length === 0) return null;

  for (const basis of BASIS_TIERS) {
    const tierRecords = candidates.filter((record) => resolveBalReportingBasis(record) === basis);
    if (tierRecords.length === 0) continue;
    const resolved = resolveDuplicateBalRecords(tierRecords);
    if (!resolved) continue;
    return {
      fiscalDate: getBalRecordDate(resolved),
      record: resolved,
      reportingBasis: basis,
      conflict: resolved.balConflict === true,
      conflictReason: resolved.balConflictReason ?? null
    };
  }

  return null;
};

/**
 * Selects all Annual BAL periods sorted newest-first by fiscalDate.
 */
export const selectAllBalPeriodsNewestFirst = (records = []) => {
  const dates = [
    ...new Set(
      (Array.isArray(records) ? records : [])
        .filter(isBalRecordStructurallyAnnual)
        .map((record) => getBalRecordDate(record))
    )
  ].sort((left, right) => right.localeCompare(left));

  const selected = [];
  for (const date of dates) {
    const pick = selectBestBalRecordForDate(records, date);
    if (pick) selected.push(pick);
  }
  return selected;
};

/**
 * Selects the newest Annual BAL period deterministically regardless of input order.
 */
export const selectNewestBalPeriod = (records = []) => {
  const all = selectAllBalPeriodsNewestFirst(records);
  return all[0] ?? null;
};
