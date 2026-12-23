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

// Peer observations are published only by the deterministic comparison endpoint.
const PEER_CLAIM = /\b(?:peers?|competitors?|industry[ -](?:average|median|benchmark)s?|competes? (?:with|against)|peer[ -]group)\b/iu;
const INVESTMENT_ACTION_CLAIMS = [
  /\b(?:recommend(?:s|ed)?|should|advise(?:s|d)?\s+investors?\s+to)\s+(?:to\s+)?(?:buy(?:ing)?|sell(?:ing)?|hold(?:ing)?|invest(?:ing)?|avoid(?:ing)?)\s+(?:(?:the|its|this)\s+)?(?:stock|shares?|equity|company|in\s+the\s+company)\b/iu,
  /\b(?:strong\s+)?(?:buy|sell|hold|invest|avoid)\s+(?:rating|recommendation)\b|\b(?:the\s+)?(?:stock|shares?)\s+(?:is|are)\s+a\s+(?:strong\s+)?(?:buy|sell|hold)\b/iu
];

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

function* inspectClause(clause) {
  if (INVESTMENT_ACTION_CLAIMS.some(pattern => pattern.test(clause))) yield "UNSUPPORTED_INVESTMENT_ACTION";
  if (PEER_CLAIM.test(clause)) yield "UNSUPPORTED_PEER_CLAIM";
  if (VALUATION_CLASSIFICATION.test(clause.replace(VALUATION_LIMITATION, " "))) yield "UNSUPPORTED_VALUATION_CLASSIFICATION";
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

export function* iterateNarrativeRejections(report, fields) {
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
    for (const clause of clauses) {
      for (const category of inspectClause(clause)) yield { valid: false, category, path };
    }
  }
}

export const validateFinancialNarratives = (report) => {
  const selection = selectModelNarratives(report);
  if (!selection.valid) return { valid: false, category: selection.category, path: null };
  return iterateNarrativeRejections(report, selection.fields).next().value ?? { valid: true, category: null, path: null };
};
