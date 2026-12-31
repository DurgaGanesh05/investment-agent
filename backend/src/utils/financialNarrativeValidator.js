import { normalizeTickerInput, sameCompanyName } from "../services/companyResolution/companyNameNormalizer.js";
import { suppliedObservationAvailable, supportsStatementBasis } from "./researchIntegrity.js";
import { CombinedAnalysisSchema, FundamentalAssessmentSchema, FinalResearchOutputSchema } from "../schemas/researchSchemas.js";

// Keep this inventory synchronized with the analysis and final schemas; unknown schema keys
// fail closed until explicitly classified here.
export const NARRATIVE_SCALARS = Object.freeze(["overview", "industry", "investmentThesis", "bullCase", "bearCase", "reasoning"]);
export const NARRATIVE_ARRAYS = Object.freeze(["strengths", "risks", "keyCatalysts", "keyConcerns"]);
export const ASSESSMENT_FIELDS = Object.freeze(["businessQuality", "competitiveAdvantage", "financialHealth"]);
const MAX_TEXT = 20000;
const MAX_ITEMS = 128;
const MAX_FIELDS = 128;
const MAX_TOTAL_TEXT = 100000;

const sameKeys = (actual, expected) => {
  const keys = Object.keys(actual).sort();
  const wanted = [...expected].sort();
  return keys.length === wanted.length && keys.every((key, index) => key === wanted[index]);
};

export const selectModelNarratives = (report) => {
  if (!sameKeys(CombinedAnalysisSchema.shape, [...NARRATIVE_SCALARS, ...NARRATIVE_ARRAYS, "fundamentalAssessment", "recommendation", "confidence"]) ||
      !sameKeys(FinalResearchOutputSchema.shape, [...NARRATIVE_SCALARS, ...NARRATIVE_ARRAYS, "fundamentalAssessment", "recommendation", "confidence", "company", "ticker", "financialData", "financialMetrics"]) ||
      !sameKeys(FundamentalAssessmentSchema.shape, ASSESSMENT_FIELDS)) {
    return { valid: false, category: "SCHEMA_INVENTORY_MISMATCH", fields: [] };
  }
  if (!report || typeof report !== "object" || Array.isArray(report)) return { valid: false, category: "MALFORMED_NARRATIVE", fields: [] };
  const fields = [];
  let total = 0;
  let limitExceeded = false;
  const add = (path, value) => {
    if (typeof value !== "string") return false;
    total += value.length;
    if (value.length > MAX_TEXT || total > MAX_TOTAL_TEXT || fields.length >= MAX_FIELDS) { limitExceeded = true; return false; }
    if (!value.trim()) return false;
    fields.push({ path });
    return true;
  };
  const invalid = () => ({ valid: false, category: limitExceeded ? "NARRATIVE_LIMIT_EXCEEDED" : "MALFORMED_NARRATIVE", fields: [] });
  for (const key of NARRATIVE_SCALARS) if (!add(key, report[key])) return invalid();
  for (const key of NARRATIVE_ARRAYS) {
    const items = report[key];
    if (!Array.isArray(items) || !items.length || items.length > MAX_ITEMS) return { valid: false, category: "MALFORMED_NARRATIVE", fields: [] };
    for (let i = 0; i < items.length; i++) if (!add(`${key}[${i}]`, items[i])) return invalid();
  }
  const assessment = report.fundamentalAssessment;
  if (!assessment || typeof assessment !== "object" || Array.isArray(assessment)) return { valid: false, category: "MALFORMED_NARRATIVE", fields: [] };
  for (const key of ASSESSMENT_FIELDS) if (!add(`fundamentalAssessment.${key}`, assessment[key])) return invalid();
  return { valid: true, category: null, fields };
};

// NFKC folds full-width digits/punctuation; Unicode property escapes retain
// other numeral scripts. No numeric conversion or arithmetic is performed.
const FINANCIAL = /\b(?:revenue|sales|turnover|income|profits?|earnings?|eps|assets?|liabilit(?:y|ies)|debts?|borrowings?|equity|cash(?:\s+flows?)?|expenses?|expenditure|capex|opex|margins?|valuation|valued|share\s+price|stock\s+price|market\s+cap(?:italization)?|dividends?|yields?|ratios?|interest|nii|nim|npa|ppop|car|ebitda|ebit|roe|roa|p\s*\/\s*e|book\s+value|balance\s+sheet|capital|costs?|fees?|tax(?:es)?|loss(?:es)?|loans?|deposits?|financial|fiscal\s+performance)\b/iu;
const MONEY = /(?:[$₹€£¥]|\b(?:inr|usd|eur|gbp|jpy|rupees?|dollars?|euros?|pounds?|rs\.?)(?=\s|\d|$))/iu;
// Ordered categories: dates, scaled quantities, multiplicatives, period ordinals,
// digits, cardinal/scale words, fractions and quantitative verbs. No conversion
// to Number is required; a full scale token keeps local count exceptions local.
const QUANTITY = /(?:\p{N}{4}[-/]\p{N}{1,2}[-/]\p{N}{1,2}|\b(?:\p{N}[\p{N},.]*|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:hundred|thousand|lakh|lac|crore|million|billion|trillion)s?\b|\b(?:\p{N}+|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|hundred|several|many|multiple)[\s-]{0,3}fold\b|\b(?:first|second|third|fourth)[\s-]+quarter\b|\p{N}[\p{N},.\u066b\u066c_\u202f\u00a0]*(?:[eE][+-]?\p{N}+)?|\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundreds?|thousands?|lakhs?|lacs?|crores?|millions?|billions?|trillions?|tens|dozens?|twice|thrice|half|halves|thirds?|quarters?|fifths?|sixths?|sevenths?|eighths?|ninths?|tenths?|double|doubled|triple|tripled|quadruple|quadrupled|halved)\b)/giu;
const EXPLICIT_FINANCIAL = /(?:[$₹€£¥]|\b(?:inr|usd|eur|gbp|jpy|rupees?|dollars?|euros?|pounds?|crores?|lakhs?|lacs?)\b|%|\bpercentage\s+points?\b)/iu;
const COUNT_AFTER = /^\s*(?:business\s+)?(?:divisions?|segments?|product\s+categories|categories|products?|branches|employees|staff|customers|workers|factories|facilities|locations|stores|offices)\b/iu;
const COUNT_BEFORE = /\b(?:operates?|has|had|employs?|served|serves?|includes?|comprises?|opened|launched|reached|contains?)\s*$/iu;
const DATE_BEFORE = /(?:\b(?:founded|established|incorporated|published|dated|announced|completed|approved|improved|expanded|grew|declined|increased|decreased|fell|rose|launched)\s+(?:in|on)\s*|\b(?:fiscal\s+year|financial\s+year|fy)\s*|\bsince\s*|^\s*in\s*)$/iu;
const IDENTIFIER_BEFORE = /\b(?:product|model|version|regulation|rule|section|act|identifier|id|iso)\s*[-:#]?\s*(?:[a-z]{1,5})?$/iu;
const PERIOD_BEFORE = /(?:\b(?:for|during|in|of|this|last|next)\s+(?:the\s+)?|^\s*the\s+)$/iu;
// Remove only this explicit limitation phrase before looking for conclusions;
// a separate assertion in the same clause must still be checked.
const VALUATION_LIMITATION = /\b(?:the\s+)?(?:company|stock|shares?|equity)\s+cannot\s+be\s+classified\s+as\s+(?:under[ -]?valued|over[ -]?valued|fairly[ -]+valued)(?:\s+or\s+(?:under[ -]?valued|over[ -]?valued|fairly[ -]+valued))?\b/giu;
const VALUATION_CLASSIFICATION = /\b(?:under[ -]?valued|over[ -]?valued|fairly[ -]+valued|underpriced|overpriced|(?:stock|shares?|equity|valuation|it|but|yet)\s+(?:is|are|seems?|appears?|looks?)\s+(?:(?:significantly|very|quite|relatively|particularly)\s+)?(?:cheap|expensive|(?:a\s+)?bargain)|(?:trading|trades?)\s+at\s+(?:a\s+)?(?:discount|premium)\s+to\s+(?:intrinsic|fair)\s+value|(?:trades?|trading|is|are|lies?|sits?)\s+(?:below|above)\s+(?:its\s+)?(?:intrinsic|fair)\s+value|exceeds?\s+(?:its\s+)?(?:intrinsic|fair)\s+value)\b/iu;

// Exceptions describe a complete clause and apply only to the comparison check.
// Never strip a qualification from a mixed claim or skip the other validators.
const COMPARISON_LIMITS = [
  /^a compatible benchmark is unavailable$/iu,
  /^(?:the )?(?:peer(?: group)? (?:evidence|data|results?|comparisons?)|(?:industry|sector) (?:benchmarks?|averages?|medians?)|comparative (?:information|data|evidence)|benchmarks?) (?:is|are) unavailable$/iu,
  /^(?:peer comparisons?|relative (?:financial )?performance) cannot be established$/iu,
  /^(?:the )?available data (?:does|do) not establish relative (?:financial )?performance$/iu,
  /^outperformance relative to other (?:banks|lenders|companies) is unverified$/iu
];
const COMPETITION_RISKS = [
  /^(?:competitors|rivals) (?:may|could) (?:increase|intensify|raise) (?:pricing pressure|funding costs|customer (?:acquisition|retention) costs)$/iu,
  /^(?:competitors|rivals) (?:may|could) (?:hurt|affect|complicate) customer (?:acquisition|retention)$/iu,
  /^if (?:peers|competitors|rivals) cut fees, (?:customer )?retention (?:may|could) suffer$/iu
];
const COMPARISON_SIGNALS = [
  /\b(?:peers?|competitors?|rivals?|benchmarks?|(?:industry|sector|market) (?:averages?|medians?|norms?|standards?))\b/iu,
  /\b(?:other|competing|comparable|similar) (?:[a-z]+ ){0,2}(?:banks?|lenders?|institutions?|compan(?:y|ies)|firms?|issuers?|players?)\b/iu,
  /\b(?:compet(?:es?|ed|ing) (?:directly )?(?:with|against)|in competition with)\b/iu,
  /\b(?:(?:out|under) ?perform(?:s|ed|ing|ance)?|relative (?:financial )?(?:performance|strength|valuation)|(?:financially )?(?:superior|inferior) to)\b/iu,
  /\b(?:rank(?:s|ed|ing)? (?:among|as|above|below|first|last|second|third|highest|lowest|top|bottom|number|#?\d+(?:st|nd|rd|th)?)|(?:top|highest|lowest) ranked|best in class)\b/iu,
  /\b(?:(?:market|sector|industry) lead(?:er|ers|ing|ership)|leads? (?:the )?(?:market|industry|sector)|leading (?:market )?position|(?:leading|top|best|largest|strongest) (?:[a-z]+ ){0,2}(?:bank|lender|company|firm|player|institution)s?)\b/iu,
  /\b(?:(?:superior|inferior) (?:financial )?(?:performance|strength|profitability|margins?|returns?|valuation)|(?:bank|company|issuer|firm|lender|it) (?:is|remains|appears) (?:clearly )?(?:superior|inferior))\b/iu,
  /\b(?:than|against|relative to|compared (?:with|to)|ahead of|premium to|discount to) (?:the )?(?:market|industry|sector|competition)\b/iu
];

const hasPeerClaim = (clause) => {
  const text = clause.replace(/[\s-]+/gu, " ").trim();
  if (COMPARISON_LIMITS.some(rule => rule.test(text)) || COMPETITION_RISKS.some(rule => rule.test(text))) return false;
  // A lending product is not a comparison group. Inspect the rest of the clause.
  const comparison = text.replace(/\bpeer to peer lending\b/giu, "lending")
    .replace(/[,:()[\]“”"‘’]+/gu, " ").replace(/ +/g, " ");
  return COMPARISON_SIGNALS.some(rule => rule.test(comparison));
};
const INVESTMENT_ACTION_CLAIMS = [
  // Model narratives cannot supply an implicit rating either. Neutral is a
  // stance, not a synonym for insufficient evidence. Keep ordinary uses of
  // "hold" and qualitative bull/bear scenarios outside these rating contexts.
  /\b(?:neutral|buy|sell|hold)[\s-]+(?:(?:investment|equity|stock)[\s-]+)?(?:stance|rating|recommendation|position)\b/iu,
  /\b(?:(?:investment|equity|stock)\s+)?(?:stance|rating|recommendation)\s+(?:is|remains?|would\s+be)\s+(?:a\s+)?(?:neutral|buy|sell|hold)\b/iu,
  /\b(?:remain|stay|are|is)\s+neutral\s+(?:on|towards?)\s+(?:(?:the|this)\s+)?(?:stock|shares?|equity|company)\b/iu,
  /\b(?:recommend(?:s|ed)?|should|advise(?:s|d)?\s+investors?\s+to)\s+(?:to\s+)?(?:buy(?:ing)?|sell(?:ing)?|hold(?:ing)?|invest(?:ing)?|avoid(?:ing)?)\s+(?:(?:the|its|this)\s+)?(?:stock|shares?|equity|company|in\s+the\s+company)\b/iu,
  /\b(?:strong\s+)?(?:buy|sell|hold|invest|avoid)\s+(?:rating|recommendation)\b|\b(?:the\s+)?(?:stock|shares?)\s+(?:is|are)\s+a\s+(?:strong\s+)?(?:buy|sell|hold)\b/iu
];

// Explicit assurances about financial outcomes only. An attributed contract,
// an evidence limitation or a possible outcome is not itself an assurance.
const FINANCIAL_ASSURANCES = [
  /^(?:the |this )?(?:investment|stock|company|issuer|bank) (?:guarantees|will guarantee) (?:positive |profitable |investment )?(?:returns?|profits?|profitability|financial safety)\b/,
  /^(?:the |this )?(?:investment|stock|company|issuer|bank) (?:cannot|can never|will never) (?:experience|suffer|incur) (?:any )?(?:financial )?losses?\b/,
  /^(?:the |this )?(?:investment|stock) is (?:completely |entirely )?(?:risk free|financially safe|guaranteed to (?:profit|deliver positive returns))\b/,
  /^(?:the )?(?:profitability|earnings|profits?|net income) (?:will (?:definitely|certainly|inevitably)|is guaranteed to|are guaranteed to) (?:rise|grow|increase|improve|fall|decline)\b/,
  /^(?:the )?(?:financial risks?|credit risks?|liquidity risks?) (?:cannot|can never|will never) (?:materiali[sz]e|occur)\b/,
  /^(?:the )?(?:funding costs|deposit competition) (?:can never|will never|cannot) (?:pressure|hurt|reduce|raise|increase) (?:profitability|funding costs|margins)\b/,
  /^(?:positive |investment )?(?:returns|profits) are guaranteed\b/
];

const hasFinancialAssurance = clause => clause.toLowerCase().replace(/[\s-]+/g, " ")
  .split(/,? (?:but|yet|and|however),? /)
  .some(part => FINANCIAL_ASSURANCES.some(pattern => pattern.test(part.trim())));

// These governance topics have no verified structured inputs. Recognize
// common assertions while leaving generic risk discussion available.
const GOVERNANCE_CLAIMS = [
  /\b(?:promoters?|institutional investors?)\s+(?:(?:reportedly|allegedly|currently)\s+)?(?:owns?|holds?|controls?|pledg\w+)\b/iu,
  /\b(?:promoters?['’]?\s+(?:shareholdings?|holdings?|ownership|stakes?|pledging)|institutional ownership|ownership concentration)\s+(?:is|was|remains?|stands?|increas\w+|decreas\w+)\b/iu,
  /\b(?:unpledged|pledged)\s+(?:promoter\s+)?shares\b|\b(?:no|zero)\s+promoter\s+pledg\w*\b/iu,
  /\b(?:independent directors?|majority[- ]independent board|board\s+(?:is|was|remains?)\s+(?:fully\s+)?independent|board\s+(?:consists of|is composed of|comprises))\b/iu,
  /\b(?:ceo|chief executive|chairperson|director)\s+(?:(?:has|was|reportedly)\s+)?(?:resign\w+|appoint\w+|step(?:s|ped)?\s+down)\b/iu,
  /\b(?:auditors?\s+(?:is|was|are|were|issu\w+|qualif\w+|resign\w+|flag\w+|sign\w+|confirm\w+)|(?:unqualified|qualified|clean|adverse)\s+audit(?:\s+(?:opinion|report))?|audit\s+opinion\s+(?:is|was)\s+(?:unqualified|qualified|adverse|clean))\b/iu,
  /\b(?:no|undisclosed|improper|abusive)\s+related[- ]party\s+transactions?\b|\brelated[- ]party\s+transactions?\s+(?:were|are|was|is|benefit\w*|divert\w*|involv\w*)\b/iu,
  /\b(?:committed|engaged in|concealed|cleared of)\s+(?:accounting\s+|financial\s+)?(?:fraud|misconduct)\b|\b(?:sebi|rbi|the regulator)\s+(?:found|ruled|determined|confirmed)\b/iu,
  /\b(?:good|strong|excellent|poor|weak|sound|clean)\s+(?:corporate\s+)?governance\b|\b(?:governance|disclosures?)\s+(?:is|are|was|were|remains?)\s+(?:strong|weak|sound|poor|transparent|inadequate)\b/iu
];

export const hasUnsupportedGovernanceClaim = narratives => narratives.some(text =>
  text.normalize("NFKC").replace(/[\u2010-\u2015\u2212]/gu, "-")
    .split(/(?:[;!?\n]|\.(?!\p{N}))/u)
    .some(clause => GOVERNANCE_CLAIMS.some(pattern => pattern.test(clause)))
);

// Only join broken comparison phrases within this field. Keep quantity context
// and all other validators on the original clause boundaries.
const continuesComparison = (previous, current) =>
  (/\bcompet(?:es?|ed|ing)$/iu.test(previous) && /^(?:with|against)\b/iu.test(current)) ||
  (/\b(?:industry|sector|market)$/iu.test(previous) && /^(?:median|average|standard|norm)s?\b/iu.test(current)) ||
  (/\b(?:other|competing)$/iu.test(previous) && /^(?:banks?|lenders?|institutions?|companies|firms?)\b/iu.test(current));

function* inspectClause(clause, splitComparison) {
  if (INVESTMENT_ACTION_CLAIMS.some(pattern => pattern.test(clause))) yield "UNSUPPORTED_INVESTMENT_ACTION";
  if (hasPeerClaim(clause) || splitComparison) yield "UNSUPPORTED_PEER_CLAIM";
  if (VALUATION_CLASSIFICATION.test(clause.replace(VALUATION_LIMITATION, " "))) yield "UNSUPPORTED_VALUATION_CLASSIFICATION";
  if (hasFinancialAssurance(clause)) yield "UNSUPPORTED_FINANCIAL_GUARANTEE";
  const financial = FINANCIAL.test(clause);
  const monetary = MONEY.test(clause);
  for (const match of clause.matchAll(QUANTITY)) {
    const before = clause.slice(Math.max(0, match.index - 50), match.index);
    const after = clause.slice(match.index + match[0].length, match.index + match[0].length + 60);
    // Local exemptions never exempt another quantity in the same clause.
    const localCount = !FINANCIAL.test(before) && COUNT_BEFORE.test(before) && COUNT_AFTER.test(after);
    const localDate = DATE_BEFORE.test(before) && /^\p{N}{4}(?:[-/]\p{N}{1,2}[-/]\p{N}{1,2})?$/u.test(match[0]) &&
      (!/\bon\s*$/iu.test(before) || /[-/]/u.test(match[0])) && !EXPLICIT_FINANCIAL.test(after.slice(0, 12));
    const localId = !FINANCIAL.test(before) && IDENTIFIER_BEFORE.test(before) && !EXPLICIT_FINANCIAL.test(after.slice(0, 12));
    const localQuarter = /^(?:(?:first|second|third|fourth)[\s-]+)?quarter$/iu.test(match[0]) && PERIOD_BEFORE.test(before);
    if (localCount || localDate || localId || localQuarter) continue;
    yield financial || monetary || EXPLICIT_FINANCIAL.test(clause) ? "FINANCIAL_NUMBER" : "AMBIGUOUS_NUMBER";
  }
}

export const readModelNarrative = (report, path) =>
  path.replace(/\[(\d+)\]/g, ".$1").split(".").reduce((value, key) => value[key], report);

// Exact subjects only. In particular, "operating income" is not the bank
// metric and "cash" alone cannot identify a statement field.
const availabilityFields = new Map(Object.entries({
  "revenue": "revenue", "net income": "netIncome", "net profit": "netIncome",
  "gross profit": "grossProfit", "operating income": "operatingIncome", "eps": "eps",
  "interest income": "interestIncomeBank", "net interest income": "netInterestIncome",
  "non interest income": "nonInterestIncomeBank", "noninterest income": "nonInterestIncomeBank",
  "non interest expense": "nonInterestExpenseBank", "noninterest expense": "nonInterestExpenseBank",
  "total assets": "totalAssets", "current assets": "totalCurrentAssets",
  "total liabilities": "totalLiabilities", "current liabilities": "totalCurrentLiabilities",
  "total debt": "totalDebt", "shareholders' equity": "totalShareholderEquity", "cash and equivalents": "cashAndEquivalents",
  "cash and cash equivalents": "cashAndEquivalents", "operating cash flow": "operatingCashFlow",
  "free cash flow": "freeCashFlow", "capital expenditures": "capitalExpenditures",
  "current ratio": "currentRatio", "working capital": "workingCapital",
  "net profit margin": "netProfitMargin", "gross profit margin": "grossProfitMargin",
  "operating profit margin": "operatingProfitMargin", "debt to equity ratio": "debtToEquityRatio",
  "return on assets": "returnOnAssets", "banking operating income": "bankingOperatingIncome",
  "bank operating income": "bankingOperatingIncome", "net interest income share": "niiShare",
  "non interest income share": "nonInterestIncomeShare"
}));

const dataset = "(?:the )?(?:supplied|provided) (?:(?:bank|banking|financial|annual|historical|current) ){0,3}(?:data|dataset|metrics|statements|report)";
const inventory = new RegExp("^" + dataset + " (includes?|contains?|provides?|excludes?|does not include|do not include|lacks?) (?:a |an |the )?(no )?([a-z' ]{2,64})$");
const availability = new RegExp("^(no )?(?:the )?([a-z' ]{2,64}) (?:is|are) (available|provided|supplied|missing|absent|unavailable|not available|not provided|not supplied)(?: (?:in|from) " + dataset + ")?$");

const contradictsAvailability = (text, options) => {
  const dated = text.match(/ (?:in|for) (?:fiscal year |financial year |fy ?)((?:19|20)\d{2})$/);
  const statement = dated ? text.slice(0, dated.index) : text;
  const supplied = inventory.exec(statement);
  const status = supplied ? null : availability.exec(statement);
  if (!supplied && !status) {
    // A gap in the evidence cannot establish an absence of business activity.
    return /^(?:the )?(?:company|bank|issuer) (?:has|generates|generated) no operating cash flow$/.test(statement) &&
      suppliedObservationAvailable(options, "operatingCashFlow", dated ? "annual" : "current", dated?.[1]) !== true;
  }
  const subject = supplied ? supplied[3] : status[2];
  const qualifier = subject.match(/^(verified|usable) /)?.[1];
  const label = subject.slice(qualifier ? qualifier.length + 1 : 0).replace(/ (?:data|observations?|figures?)$/, "");
  // Resolve "current ratio" and "current assets" before interpreting a time qualifier.
  const field = availabilityFields.get(label) ?? availabilityFields.get(label.replace(/^(?:annual|historical|current) /, ""));
  if (!field) return false;
  const negative = supplied ? /^(?:exclude|lack|do)/.test(supplied[1]) : /^(?:missing|absent|unavailable|not )/.test(status[3]);
  const no = supplied ? supplied[2] : status[1];
  if (no && negative) return false;
  const scopes = statement.replace(/\bcurrent (?:ratio|assets|liabilities)\b/g, "").match(/\b(current|annual|historical)\b/g) ?? [];
  if (scopes.includes("current") && (dated || scopes.some(scope => scope !== "current"))) return true;
  const available = suppliedObservationAvailable(options, field, scopes[0], dated?.[1], qualifier);
  const claimedAvailable = !negative && !no;
  // An indeterminate lookup substantiates neither polarity of a definite claim.
  return available !== claimedAvailable;
};

const hasAvailabilityConflict = (clause, options) => {
  const text = clause.toLowerCase().replace(/[\s-]+/g, " ").replace(/’/g, "'").trim();
  return text.split(/,? (?:but|yet|however),? |,? and (?!cash equivalents\b|equivalents\b)/)
    .some(part => contradictsAvailability(part, options));
};

const basisSubjects = new Map([
  ["income statement", "incomeStatement"], ["balance sheet", "balanceSheet"],
  ["cash flow statement", "cashFlowStatement"], ["reporting basis", "all"],
  ["statements", "all"], ["statement", "all"], ["financial statements", "all"],
  ["revenue", "incomeStatement"], ["net income", "incomeStatement"], ["eps", "incomeStatement"],
  ["total assets", "balanceSheet"], ["total liabilities", "balanceSheet"],
  ["operating cash flow", "cashFlowStatement"], ["free cash flow", "cashFlowStatement"],
  ["interest income", "incomeStatement"], ["net interest income", "incomeStatement"],
  ["non interest income", "incomeStatement"], ["non interest expense", "incomeStatement"],
  ["net profit", "incomeStatement"], ["gross profit", "incomeStatement"],
  ["current assets", "balanceSheet"], ["current liabilities", "balanceSheet"]
]);

const contradictsBasis = (text, data) => {
  if (!/\b(?:standalone|consolidated|basis)\b/.test(text)) return false;
  const dated = text.match(/\b(?:for |in )?(?:fiscal year |financial year |fy ?)((?:19|20)\d{2})\b/);
  const claim = dated ? text.replace(dated[0], "").replace(/^,/, "").trim().replace(/ +/g, " ") : text;
  const year = dated?.[1];
  const scope = /\bcurrent\b/.test(claim) ? "current" : "annual";
  if (/^(?:the )?(?:supplied |current |annual )?(?:income statement|income) and (?:the )?balance sheet (?:observations )?share (?:a common|the same|a) (?:reporting )?basis$/.test(claim)) {
    return !["CONSOLIDATED", "STANDALONE"].some(basis =>
      supportsStatementBasis(data, "common", scope, year, basis));
  }
  const match = claim.match(/^(?:(?:all|every) )?(?:the )?(?:same |supplied |provided )?(?:current |annual |historical )?([a-z ]{3,36}) (?:is|are|was|were) (?:reported |prepared )?(?:on a |on an |on the )?(consolidated|standalone)(?: basis)?$/);
  if (!match) return false;
  const subject = basisSubjects.get(match[1]);
  return Boolean(subject && !supportsStatementBasis(data, subject, scope, year,
    match[2].toUpperCase(), availabilityFields.get(match[1])));
};

// Definitions describe the existing calculator, never a numerical comparison
// between observations. Do not derive net interest income from provider fields.
const bankTerms = new Map([...availabilityFields].filter(([, field]) => [
  "interestIncomeBank", "netInterestIncome", "nonInterestIncomeBank", "nonInterestExpenseBank",
  "bankingOperatingIncome", "netIncome", "niiShare", "nonInterestIncomeShare"
].includes(field)));
bankTerms.set("total interest income", "interestIncomeBank");
bankTerms.set("interest expense", "totalInterestExpense");
bankTerms.set("total interest expense", "totalInterestExpense");
bankTerms.set("nii", "netInterestIncome");
bankTerms.set("nii share", "niiShare");
const operatingComponents = new Set(["netInterestIncome", "nonInterestIncomeBank"]);
const shareNumerators = new Map([["niiShare", "netInterestIncome"], ["nonInterestIncomeShare", "nonInterestIncomeBank"]]);

const contradictsBankDefinition = text => {
  if (/^(?:the )?(?:banking )?(?:current ratio|working capital|(?:net|gross|operating) profit margin|debt to equity ratio) (?:is applicable to|applies to) (?:this bank|the bank|banks)$/.test(text)) return true;
  const divisor = text.match(/^(?:the )?denominator (?:of|for) (?:the )?([a-z ]{2,36}) is ([a-z ]{2,36})$/);
  if (divisor) return shareNumerators.has(bankTerms.get(divisor[1])) && bankTerms.has(divisor[2]) &&
    bankTerms.get(divisor[2]) !== "bankingOperatingIncome";
  const relation = text.match(/^(?:the )?([a-z ]{2,36}) (is defined as|is the same as|is equal to|equals|is|includes|excludes|uses) (.{1,96})$/);
  if (!relation) return false;
  const [, name, verb, expression] = relation;
  const field = bankTerms.get(name);
  if (!field) return false;
  const other = bankTerms.get(expression);
  if (verb === "includes" || verb === "excludes") {
    return field === "bankingOperatingIncome" && other !== undefined &&
      (verb === "includes") !== operatingComponents.has(other);
  }
  if (verb === "uses") {
    const denominator = expression.match(/^([a-z ]+) as (?:its|the) denominator$/);
    return Boolean(shareNumerators.has(field) && denominator && bankTerms.has(denominator[1]) &&
      bankTerms.get(denominator[1]) !== "bankingOperatingIncome");
  }
  if (other) return field !== other;
  const formula = expression.replace(/^the sum of ([a-z ]+) and ([a-z ]+)$/, "$1 plus $2").match(/^([a-z ]+?) (plus|minus|divided by|\+|\/) ([a-z ]+)$/);
  if (!formula) return false;
  const left = bankTerms.get(formula[1]);
  const right = bankTerms.get(formula[3]);
  if (!left || !right) return false;
  if (field === "bankingOperatingIncome") {
    return !["plus", "+"].includes(formula[2]) || left === right ||
      !operatingComponents.has(left) || !operatingComponents.has(right);
  }
  return shareNumerators.has(field) && (!["divided by", "/"].includes(formula[2]) ||
    left !== shareNumerators.get(field) || right !== "bankingOperatingIncome");
};

const contradictsIssuer = (text, { financialData, resolution }) => {
  const provider = financialData.metadata?.providerIdentity;
  const company = financialData.company;
  const ticker = normalizeTickerInput(company?.ticker);
  if (provider?.verified !== true || !ticker || normalizeTickerInput(provider.ticker) !== ticker) return false;
  const listing = text.match(/^(?:the )?(?:(?:researched )?(?:issuer|company)'s )?(?:(nse|bse) )?(?:ticker|ticker symbol|stock symbol)(?: is|:) ([a-z0-9-]{1,21}(?:\.(?:ns|bo))?)$/i);
  if (listing) {
    const claimed = normalizeTickerInput(listing[2]);
    if (!claimed || /^(?:UNKNOWN|UNVERIFIED|UNAVAILABLE|MISSING|UNCLEAR|UNCONFIRMED)$/.test(claimed)) return false;
    const exchange = ticker.endsWith(".NS") ? "NSE" : ticker.endsWith(".BO") ? "BSE" : company.exchange;
    return Boolean(listing[1] && exchange && listing[1].toUpperCase() !== exchange) ||
      (claimed.includes(".") ? claimed !== ticker : claimed !== ticker.split(".")[0]);
  }
  const assignment = text.match(/^(?:the )?(?:(?:researched |subject )?(?:issuer|company) is|(?:supplied |provided )?financial (?:data|observations|statements) (?:belong to|belongs to|are for|is for)) (.{2,100})$/i);
  if (!assignment) return false;
  const name = assignment[1];
  // Only explicit full-name assignments. A short name or descriptive phrase
  // alone cannot distinguish an alias from a different issuer.
  if (!/^(?:[a-z0-9&'-]+ ){1,8}(?:limited|ltd|industries|bank|corporation|inc)$/i.test(name) ||
      /\b(?:a|an|the|our|this|that|another|not|of|by|for|like|with|as|and|or|its|under|from|than|to|is|may|could)\b/i.test(name)) return false;
  const names = [company.name, provider.companyName];
  if (resolution?.verified === true && normalizeTickerInput(resolution.ticker) === ticker) {
    names.push(resolution.canonicalName);
    if (["verified-alias", "listing-alias"].includes(resolution.matchType)) names.push(resolution.matchKey);
  }
  return !names.some(canonical => sameCompanyName(name, canonical));
};

function* contextRejections(text, options) {
  // Preserve ticker suffixes here without changing existing quantity or peer boundaries.
  const clauses = text.toLowerCase().replace(/’/g, "'").split(/[;!?\n]|\.(?!(?:ns|bo)\b|\d)|,? (?:but|yet|however),? |,? and (?=(?:the )?(?:supplied|current|annual|issuer|ticker|company|banking operating income|net interest income) [a-z ]{0,32}(?:is|are|equals) )/);
  for (const clause of clauses) {
    const trimmed = clause.trim().replace(/\s+/g, " ");
    if (!trimmed || trimmed.length > 220) continue;
    if (contradictsIssuer(trimmed, options)) yield "ISSUER_IDENTITY_MISMATCH";
    const financial = trimmed.replace(/ = /g, " equals ").replace(/ - /g, " minus ").replace(/[\s-]+/g, " ");
    if (contradictsBasis(financial, options.financialData)) yield "UNSUPPORTED_STATEMENT_BASIS";
    if (options.financialData.company?.issuerType === "BANK" && contradictsBankDefinition(financial)) yield "UNSUPPORTED_BANKING_DEFINITION";
  }
}

export function* iterateNarrativeRejections(report, fields, options) {
  for (const { path } of fields) {
    const text = readModelNarrative(report, path);
    if (text.length > MAX_TEXT) {
      yield { valid: false, category: "NARRATIVE_LIMIT_EXCEEDED", path };
      return;
    }
    const normalized = text.normalize("NFKC").replace(/[\u2010-\u2015\u2212]/gu, "-");
    // Newlines and sentence punctuation bound context; decimal punctuation is
    // retained. Semicolons separate independent assertions.
    const clauses = normalized.split(/(?:[;!?\n]|\.(?!\p{N}))/u);
    let previous = "";
    for (const clause of clauses) {
      const current = clause.trim();
      if (!current) continue;
      for (const category of inspectClause(clause, continuesComparison(previous, current))) yield { valid: false, category, path };
      if (options?.financialData && hasAvailabilityConflict(current, options)) {
        yield { valid: false, category: "UNSUPPORTED_FINANCIAL_AVAILABILITY", path };
      }
      previous = current;
    }
    if (options?.financialData) {
      for (const category of contextRejections(normalized, options)) yield { valid: false, category, path };
    }
  }
}

export const validateFinancialNarratives = (report, options) => {
  const selection = selectModelNarratives(report);
  if (!selection.valid) return { valid: false, category: selection.category, path: null };
  return iterateNarrativeRejections(report, selection.fields, options).next().value ?? { valid: true, category: null, path: null };
};
