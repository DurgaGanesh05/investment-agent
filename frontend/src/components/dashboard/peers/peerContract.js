// Only balance-sheet measures can be displayed from this projection. Income
// boundaries do not attest annual duration or continuity of revenue definitions.
export const inventory = {
  liabilityToAssetRatio: ["Liabilities / assets", "RATIO", "balance"],
  currentRatio: ["Current ratio", "RATIO", "balance", "CORPORATE"],
  workingCapital: ["Working capital", "CURRENCY", "balance", "CORPORATE"],
  debtToEquityRatio: ["Debt / equity", "RATIO", "balance", "CORPORATE"],
  netProfitMargin: ["Net profit margin", "RATIO", "income", "CORPORATE"],
  grossProfitMargin: ["Gross profit margin", "PERCENT", "income", "CORPORATE"],
  operatingProfitMargin: ["Operating margin", "PERCENT", "income", "CORPORATE"],
  returnOnAssets: ["Return on assets", "RATIO", "income"],
  roeEndingEquity: ["Return on ending equity", "PERCENT", "income"],
  bankingOperatingIncome: ["Banking operating income", "CURRENCY", "income", "BANK"],
  niiShare: ["Net interest income share", "RATIO", "income", "BANK"],
  nonInterestIncomeShare: ["Non-interest income share", "RATIO", "income", "BANK"],
  peRatio: ["Price / earnings", "RATIO", "market"]
};
const keys = Object.keys(inventory);
const text = s => typeof s === "string" && s.trim() && s.length <= 240;
const record = o => !!o && typeof o === "object" && !Array.isArray(o);
const complete = o => record(o) && Object.keys(o).length === keys.length && keys.every(k => Object.hasOwn(o,k));
const date = s => typeof s === "string" && /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0,10) === s;
const listing = s => typeof s === "string" && /^[A-Z0-9&.-]+\.(NS|BO)$/.test(s) && s.length <= 100;
const validInput = s => typeof s === "string" && s.trim().length > 0 && s.trim().length <= 100 &&
  !/[\p{Cc}]/u.test(s.trim());

export function peerBody(report, inputs) {
  const company = report.ticker;
  if (!listing(company) || !Array.isArray(inputs) || inputs.length < 1 || inputs.length > 3 ||
      !inputs.every(validInput)) return null;
  const peers = inputs.map(s => s.trim());
  const seen = new Set([company, report.company, report.financialData.company.name].map(s => s.trim().toUpperCase()));
  for (const s of peers) {
    if (seen.has(s.toUpperCase())) return null;
    seen.add(s.toUpperCase());
  }
  return { company, peers };
}

export const failures = {
  SELF_COMPARISON: "Same issuer as the primary company",
  DUPLICATE_PEER: "Duplicate issuer",
  COMPANY_NOT_FOUND: "Company not found",
  PROVIDER_IDENTITY_MISMATCH: "Listing identity mismatch",
  PROVIDER_IDENTITY_UNVERIFIED: "Listing unverified",
  FINANCIAL_DATA_INCOMPLETE: "Incomplete financial data",
  FINANCIAL_PROVIDER_TIMEOUT: "Financial provider timed out",
  RATE_LIMIT_EXCEEDED: "Provider rate limit reached",
  UNSUPPORTED_MARKET: "Outside the supported market",
  INVALID_COMPANY_INPUT: "Invalid company identifier",
  PEER_UNAVAILABLE: "Peer unavailable",
  AMBIGUOUS_COMPANY: "Multiple listings match"
};

const exclusions = {
  SECTOR_INAPPLICABLE: "Not applicable to this issuer",
  METRIC_UNAVAILABLE: "Measure unavailable",
  COMPARABLE_QUOTE_AND_EPS_DEFINITION_UNVERIFIED: "Quote and EPS definitions unverified",
  PERIOD_UNVERIFIED: "Reporting period unverified",
  BASIS_UNVERIFIED: "Reporting basis unverified",
  UNITS_UNVERIFIED: "Units unverified",
  INPUT_PERIOD_MISMATCH: "Inputs differ from the source period",
  INVALID_DENOMINATOR: "Invalid denominator"
};
const pairReasons = {
  SECTOR_MISMATCH: "Industry or issuer mismatch",
  SECTOR_UNVERIFIED: "Industry classification unverified",
  PERIOD_MISMATCH: "Different fiscal periods",
  BASIS_MISMATCH: "Different reporting bases",
  UNITS_MISMATCH: "Different currencies or scales"
};

function observation(k, o, type) {
  const [,unit,kind,required] = inventory[k];
  if (!record(o) || o.ref !== 'financialMetrics.current.' + k || o.unit !== unit ||
      !(o.value === null || Number.isFinite(o.value)) ||
      ![null,"CONSOLIDATED","STANDALONE"].includes(o.basis) ||
      !(o.currency === null || (typeof o.currency === "string" && /^[A-Z]{3}$/.test(o.currency))) ||
      ![null,"FULL","UNKNOWN"].includes(o.scale) ||
      !(o.periodEnd === null || date(o.periodEnd)) ||
      !(o.periodStart === null || (kind !== "balance" && date(o.periodStart) && o.periodStart < o.periodEnd))) return false;
  if (required && type !== "UNKNOWN" && type !== required) return o.reason === "SECTOR_INAPPLICABLE";
  if (o.value === null) return o.reason === "METRIC_UNAVAILABLE";
  if (kind === "market") return o.reason === "COMPARABLE_QUOTE_AND_EPS_DEFINITION_UNVERIFIED";
  if (o.reason === "PERIOD_UNVERIFIED") return true;
  if (!o.periodEnd || (kind === "income" && !o.periodStart)) return false;
  if (o.reason === "BASIS_UNVERIFIED") return true;
  if (!o.basis) return false;
  if (o.reason === "UNITS_UNVERIFIED") return true;
  if (!o.currency || o.scale !== "FULL") return false;
  if (o.reason === "INPUT_PERIOD_MISMATCH") return true;
  if (o.reason === "INVALID_DENOMINATOR") return ["returnOnAssets","netProfitMargin","liabilityToAssetRatio"].includes(k);
  return o.reason === null && (!["currentRatio","debtToEquityRatio"].includes(k) || o.value >= 0);
}

function available(c) {
  const id = c.identity;
  return c.status === "AVAILABLE" && c.source === "IndianAPI" && !Object.hasOwn(c,"reason") &&
    text(c.retrievedAt) && date(c.retrievedAt.slice(0,10)) && Number.isFinite(Date.parse(c.retrievedAt)) &&
    record(id) && listing(id.ticker) && text(id.name) &&
    (!listing(c.input.toUpperCase()) || c.input.toUpperCase() === id.ticker) &&
    ["CORPORATE","BANK","UNKNOWN"].includes(id.issuerType) &&
    ["isin","industry","industrySource","issuerTypeBasis","sector","sectorSource"].every(f => id[f] == null || text(id[f])) &&
    complete(c.observations) && keys.every(k => observation(k,c.observations[k],id.issuerType));
}

function failed(p) {
  if (p.identity !== null || Object.hasOwn(p,"observations") || typeof p.reason !== "string" ||
      !Object.hasOwn(failures,p.reason)) return false;
  if (p.reason !== "AMBIGUOUS_COMPANY") return p.status === "EXCLUDED" && !Object.hasOwn(p,"candidates");
  return p.status === "AMBIGUOUS" && Array.isArray(p.candidates) && p.candidates.length <= 20 &&
    p.candidates.every(c => record(c) && (c.canonicalName === null || text(c.canonicalName)) &&
      (c.ticker === null || listing(c.ticker)) && [null,"NSE","BSE"].includes(c.exchange));
}

// Cross-check the service's reason precedence. Never upgrade an excluded row.
function expectedReason(a,b,x,y) {
  if (a.issuerType !== b.issuerType || (a.sector && b.sector && a.sector !== b.sector) ||
      (a.industry && b.industry && a.industry !== b.industry)) return "SECTOR_MISMATCH";
  const proof = 'VERIFIED_' + a.issuerType + '_INDUSTRY_AND_STATEMENTS';
  if (a.issuerType === "UNKNOWN" || a.issuerTypeBasis !== proof || b.issuerTypeBasis !== proof ||
      !a.industry || !b.industry || a.industrySource !== "INDIANAPI_STOCK_INDUSTRY" ||
      b.industrySource !== a.industrySource || ((a.sector || b.sector) &&
      (!a.sectorSource || a.sectorSource !== b.sectorSource || a.sector !== b.sector))) return "SECTOR_UNVERIFIED";
  if (x.reason || y.reason) return x.reason || y.reason;
  if (x.periodEnd !== y.periodEnd || x.periodStart !== y.periodStart) return "PERIOD_MISMATCH";
  if (x.basis !== y.basis) return "BASIS_MISMATCH";
  if (x.currency !== y.currency || x.scale !== y.scale) return "UNITS_MISMATCH";
  return null;
}

function metric(k,m,primary,peers) {
  if (!record(m) || !Array.isArray(m.comparisons) || m.comparisons.length !== peers.length) return false;
  const base = primary.observations[k];
  const members = [];
  for (const [i,p] of peers.entries()) {
    const row = m.comparisons[i];
    const reason = p.reason ?? expectedReason(primary.identity,p.identity,base,p.observations[k]);
    if (!record(row) || row.peerIndex !== i || row.reason !== reason ||
        row.status !== (reason ? "EXCLUDED" : "COMPARABLE")) return false;
    if (!reason) members.push(p.identity.ticker);
  }
  if (members.length !== m.sampleSize) return false;
  const b = m.benchmark;
  if (members.length < 2) return b === null && m.benchmarkReason === "INSUFFICIENT_COMPARABLE_PEERS";
  return record(b) && m.benchmarkReason === null && b.method === "USER_SELECTED_PEER_MEDIAN" &&
    b.source === primary.source && Number.isFinite(b.value) &&
    (!["currentRatio","debtToEquityRatio"].includes(k) || b.value >= 0) && Array.isArray(b.tickers) &&
    b.tickers.length === members.length && members.every(t => b.tickers.includes(t)) &&
    ["unit","currency","scale","basis","periodStart","periodEnd"].every(f => b[f] === base[f]);
}

export function validComparison(data, report, body) {
  if (!record(data) || data.selection !== "MANUAL" || !Array.isArray(data.limitations) ||
      data.limitations.length !== 2 || !data.limitations.includes("USER_SELECTED_SAMPLE") ||
      !data.limitations.includes("NO_VALUATION_CLASSIFICATION") || !complete(data.metrics) ||
      !record(data.primary) || data.primary.input !== body.company || !available(data.primary) ||
      !Array.isArray(data.peers) || data.peers.length !== body.peers.length) return false;
  const id = data.primary.identity;
  const original = report.financialData.company;
  const provider = report.financialData.metadata.providerIdentity;
  if (report.resolution.ticker !== id.ticker || !report.resolution.providerVerified ||
      provider.verified !== true || (provider.provider && provider.provider !== "IndianAPI") ||
      (provider.ticker && provider.ticker !== id.ticker) || (provider.companyName && provider.companyName !== id.name) ||
      id.ticker !== report.ticker || id.ticker !== original.ticker || id.name !== original.name ||
      id.issuerType !== original.issuerType || ["isin","industry","industrySource","issuerTypeBasis","sector","sectorSource"]
        .some(f => original[f] != null && original[f] !== id[f])) return false;
  const seen = [id];
  for (const [i,p] of data.peers.entries()) {
    if (!record(p) || p.input !== body.peers[i]) return false;
    if (p.status !== "AVAILABLE") {
      if (!failed(p)) return false;
      continue;
    }
    if (!available(p) || seen.some(s => s.ticker === p.identity.ticker ||
      s.name.trim().toUpperCase() === p.identity.name.trim().toUpperCase() ||
      (s.isin && s.isin === p.identity.isin))) return false;
    seen.push(p.identity);
  }
  return keys.every(k => metric(k,data.metrics[k],data.primary,data.peers));
}

// Project only permitted values into the view. No excluded numbers or sorted ticker lists.
export function presentMetrics({primary,peers,metrics}) {
  return keys.map(k => {
    const [label,,kind] = inventory[k];
    const base = primary.observations[k];
    const m = metrics[k];
    const hold = kind === "market" ? "P/E comparison is unsupported." :
      kind === "income" ? "Annual duration is unverified." +
        (k.endsWith("Margin") ? " Revenue definitions are also unverified." : "") :
      base.currency !== "INR" && m.sampleSize ? "Only normalized INR inputs are supported." : null;
    const show = !hold && m.sampleSize > 0;
    return {
      label, hold, count: show ? m.sampleSize : 0,
      base: show ? base : null, median: show ? m.benchmark?.value ?? null : null,
      rows: m.comparisons.map(({peerIndex,status,reason}) => {
        const p = peers[peerIndex];
        return { name: p.identity?.ticker ?? p.input,
          value: show && status === "COMPARABLE" ? p.observations[k].value : null,
          reason: failures[reason] ?? exclusions[reason] ?? pairReasons[reason] ?? hold };
      })
    };
  });
}
