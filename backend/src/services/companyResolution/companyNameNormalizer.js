import { AppError } from "../../utils/appError.js";

const LEGAL_SUFFIXES = [
  ["public", "limited", "company"],
  ["and", "company"],
  ["and", "co"],
  ["company"],
  ["co"],
  ["incorporated"],
  ["inc"],
  ["corporation"],
  ["corp"],
  ["limited"],
  ["ltd"],
  ["limited", "liability", "company"],
  ["llc"],
  ["plc"],
  ["sa"],
  ["se"],
  ["nv"]
].sort((left, right) => right.length - left.length);

const normalizeInputText = (value) => value
  .normalize("NFKC")
  .trim()
  .toLowerCase()
  .replace(/[’‘]/g, "'");

const toTokens = (value, ampersandReplacement) => value
  .replace(/&/g, ampersandReplacement)
  .replace(/[^\p{L}\p{N}]+/gu, " ")
  .trim()
  .split(/\s+/)
  .filter(Boolean);

const stripTerminalLegalSuffix = (tokens) => {
  let current = tokens;
  let stripped = true;
  while (stripped) {
    stripped = false;
    for (const suffix of LEGAL_SUFFIXES) {
      if (current.length <= suffix.length) continue;
      const start = current.length - suffix.length;
      if (suffix.every((part, index) => current[start + index] === part)) {
        current = current.slice(0, start);
        stripped = true;
        break;
      }
    }
  }
  return current;
};

const addKey = (keys, kind, tokens) => {
  if (!tokens.length) return;

  const value = kind.includes("compact") ? tokens.join("") : tokens.join(" ");
  if (!value || keys.some((key) => key.value === value)) return;
  keys.push({ kind, value });
};

/**
 * Produces deterministic keys for company-name lookup.
 *
 * The original input is retained for diagnostics. Legal suffix removal is
 * only an alternate key; meaningful tokens such as class, series, ADR, and
 * geographic qualifiers remain part of every generated key.
 */
export const normalizeCompanyName = (companyInput) => {
  if (typeof companyInput !== "string") {
    throw new AppError("Company input must be a string.", 400, "INVALID_COMPANY_INPUT");
  }

  const normalizedText = normalizeInputText(companyInput);
  if (!normalizedText) {
    throw new AppError("Company input cannot be empty.", 400, "INVALID_COMPANY_INPUT");
  }

  if (/[\u0000-\u001F\u007F-\u009F]/.test(normalizedText)) {
    throw new AppError("Company input contains invalid control characters.", 400, "INVALID_COMPANY_INPUT");
  }

  const separatorTokens = toTokens(normalizedText, " ");
  const wordTokens = toTokens(normalizedText, " and ");
  const legalSeparatorTokens = stripTerminalLegalSuffix(separatorTokens);
  const legalWordTokens = stripTerminalLegalSuffix(wordTokens);
  const keys = [];

  addKey(keys, "token", separatorTokens);
  addKey(keys, "word-token", wordTokens);
  addKey(keys, "compact", separatorTokens);
  addKey(keys, "word-compact", wordTokens);
  addKey(keys, "legal-suffix-token", legalSeparatorTokens);
  addKey(keys, "legal-suffix-word-token", legalWordTokens);
  addKey(keys, "legal-suffix-compact", legalSeparatorTokens);
  addKey(keys, "legal-suffix-word-compact", legalWordTokens);

  return {
    originalInput: companyInput,
    normalizedText,
    tokenKey: separatorTokens.join(" "),
    compactKey: separatorTokens.join(""),
    legalSuffixKey: legalSeparatorTokens.join(""),
    keys
  };
};

export const normalizeTickerInput = (value) => {
  if (typeof value !== "string") return null;

  const cleaned = value.trim();
  if (!cleaned || /\s|[\u0000-\u001F\u007F-\u009F]/.test(cleaned)) return null;

  const upper = cleaned.toUpperCase();
  const normalized = /^([A-Z0-9]{1,5})-([A-Z0-9]{1,2})$/.test(upper)
    ? upper.replace("-", ".")
    : upper;

  return /^[A-Z0-9]{1,10}(?:-[A-Z0-9]{1,10})?(?:\.[A-Z0-9]{1,5})?$/.test(normalized)
    ? normalized
    : null;
};

const SUFFIX_EQUIVALENCE = new Map([
  ["inc", "incorporated"],
  ["incorporated", "inc"],
  ["corp", "corporation"],
  ["corporation", "corp"],
  ["ltd", "limited"],
  ["limited", "ltd"],
  ["co", "company"],
  ["company", "co"],
  ["plc", "plc"],
  ["sa", "sa"],
  ["se", "se"],
  ["nv", "nv"],
  ["llc", "llc"],
  ["and co", "co"],
  ["co", "and co"],
  ["and company", "company"],
  ["company", "and company"]
]);

const normalizeSuffix = (suffix) => {
  const n = suffix.toLowerCase().replace(/\./g, "").trim();
  if (n === "and co") return "co";
  if (n === "and company") return "company";
  return n;
};

const suffixesEquivalent = (s1, s2) => {
  const n1 = normalizeSuffix(s1);
  const n2 = normalizeSuffix(s2);
  if (n1 === n2) return true;
  return SUFFIX_EQUIVALENCE.get(n1) === n2 || SUFFIX_EQUIVALENCE.get(n2) === n1;
};

export const sameCompanyName = (left, right) => {
  try {
    if (!left || !right) return false;

    const leftNorm = normalizeCompanyName(left);
    const rightNorm = normalizeCompanyName(right);

    const leftCanonical = leftNorm.keys.find((k) => k.kind === "legal-suffix-token")?.value;
    const rightCanonical = rightNorm.keys.find((k) => k.kind === "legal-suffix-token")?.value;

    const leftKey = leftCanonical ?? leftNorm.keys.find((k) => k.kind === "token")?.value;
    const rightKey = rightCanonical ?? rightNorm.keys.find((k) => k.kind === "token")?.value;

    if (!leftKey || !rightKey) return false;
    return leftKey === rightKey;
  } catch {
    return false;
  }
};

export const verifyCompanyNameIdentity = (candidateName, profileName) => {
  try {
    if (!candidateName || !profileName) return false;

    const candNorm = normalizeCompanyName(candidateName);
    const profNorm = normalizeCompanyName(profileName);

    const candCanonical = candNorm.keys.find((k) => k.kind === "legal-suffix-token")?.value;
    const profCanonical = profNorm.keys.find((k) => k.kind === "legal-suffix-token")?.value;

    const candFull = candNorm.keys.find((k) => k.kind === "token")?.value;
    const profFull = profNorm.keys.find((k) => k.kind === "token")?.value;

    if (!candFull || !profFull) return false;

    if (!candCanonical || !profCanonical) {
      return candFull === profFull;
    }

    const candHasSuffix = candFull !== candCanonical;
    const profHasSuffix = profFull !== profCanonical;

    if (candHasSuffix && profHasSuffix) {
      const candSuffix = candFull.slice(candCanonical.length).trim();
      const profSuffix = profFull.slice(profCanonical.length).trim();

      if (!suffixesEquivalent(candSuffix, profSuffix)) {
        return false;
      }

      return candCanonical === profCanonical;
    }

    return candCanonical === profCanonical;
  } catch {
    return false;
  }
};
