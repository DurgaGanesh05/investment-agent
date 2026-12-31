import dotenv from "dotenv";

dotenv.config();

const DEFAULT_FINANCIAL_CACHE_TTL_MS = 3600000;
const DEFAULT_EXTERNAL_RESEARCH_NEWS_MAX_AGE_DAYS = 90;
const DEFAULT_EXTERNAL_RESEARCH_FINANCE_MAX_AGE_DAYS = 365;
const DEFAULT_EXTERNAL_RESEARCH_MIN_RELEVANCE_SCORE = 0.35;

const parsePositiveIntWithDefault = (rawValue, defaultValue) => {
  const parsed = Number.parseInt(rawValue ?? String(defaultValue), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : defaultValue;
};

const parseUnitScoreWithDefault = (rawValue, defaultValue) => {
  const parsed = Number.parseFloat(rawValue ?? String(defaultValue));
  return Number.isFinite(parsed) && parsed > 0 && parsed <= 1 ? parsed : defaultValue;
};

const port = Number.parseInt(process.env.PORT ?? "3000", 10);

if (Number.isNaN(port) || port <= 0) {
  throw new Error("Invalid PORT environment variable. It must be a positive number.");
}

export const parseTrustProxy = (rawValue) => {
  if (rawValue === undefined || rawValue === null) {
    return false;
  }

  if (typeof rawValue !== "string") {
    throw new Error("Invalid TRUST_PROXY environment variable. Expected 'false', '0', or an integer from 1 to 5.");
  }

  const normalized = rawValue.trim().toLowerCase();
  if (normalized === "false" || normalized === "0") {
    return false;
  }

  if (/^[1-5]$/.test(normalized)) {
    return Number.parseInt(normalized, 10);
  }

  throw new Error("Invalid TRUST_PROXY environment variable. Expected 'false', '0', or an integer from 1 to 5.");
};

const trustProxy = parseTrustProxy(process.env.TRUST_PROXY);

export const parseGlobalUsageLimits = (source) => {
  const limit = (name, fallback, minimum = 1) => {
    const raw = source[name];
    if (raw === undefined) return fallback;
    if (typeof raw !== "string" || !/^[1-9]\d{0,4}$/.test(raw) || Number(raw) < minimum) {
      throw new Error(`Invalid ${name}. Expected a decimal integer from ${minimum} to 99999.`);
    }
    return Number(raw);
  };
  return {
    researchMinute: limit("GLOBAL_RESEARCH_PER_MINUTE", 1),
    researchDay: limit("GLOBAL_RESEARCH_PER_DAY", 20),
    financialDay: limit("GLOBAL_FINANCIAL_UNITS_PER_DAY", 100, 4)
  };
};

const financialCacheTtlMs = parsePositiveIntWithDefault(
  process.env.FINANCIAL_CACHE_TTL_MS,
  DEFAULT_FINANCIAL_CACHE_TTL_MS
);
const externalResearchNewsMaxAgeDays = parsePositiveIntWithDefault(
  process.env.EXTERNAL_RESEARCH_NEWS_MAX_AGE_DAYS,
  DEFAULT_EXTERNAL_RESEARCH_NEWS_MAX_AGE_DAYS
);
const externalResearchFinanceMaxAgeDays = parsePositiveIntWithDefault(
  process.env.EXTERNAL_RESEARCH_FINANCE_MAX_AGE_DAYS,
  DEFAULT_EXTERNAL_RESEARCH_FINANCE_MAX_AGE_DAYS
);
const externalResearchMinRelevanceScore = parseUnitScoreWithDefault(
  process.env.EXTERNAL_RESEARCH_MIN_RELEVANCE_SCORE,
  DEFAULT_EXTERNAL_RESEARCH_MIN_RELEVANCE_SCORE
);

export const validateProductionConfiguration = (configuration) => {
  if (configuration?.nodeEnv !== "production") {
    return;
  }

  const missing = ["GROQ_API_KEY", "INDIANAPI_API_KEY"].filter(
    (key) => typeof configuration[key] !== "string" || !configuration[key].trim()
  );
  if (missing.length > 0) {
    throw new Error(`Missing required production configuration: ${missing.join(", ")}.`);
  }
};

const configuration = {
  nodeEnv: process.env.NODE_ENV ?? "development",
  port,
  trustProxy,
  globalUsageLimits: parseGlobalUsageLimits(process.env),
  groqApiKey: process.env.GROQ_API_KEY ?? "",
  groqModel: process.env.GROQ_MODEL ?? "openai/gpt-oss-120b",
  indianApiApiKey: process.env.INDIANAPI_API_KEY ?? "",
  indianApiBaseUrl: (process.env.INDIANAPI_BASE_URL ?? "https://stock.indianapi.in").replace(/\/+$/, ""),
  tavilyApiKey: process.env.TAVILY_API_KEY ?? "",
  yahooSupplementaryEnabled: process.env.YAHOO_SUPPLEMENTARY_ENABLED === "true",
  financialCacheTtlMs,
  externalResearchNewsMaxAgeDays,
  externalResearchFinanceMaxAgeDays,
  externalResearchMinRelevanceScore
};

validateProductionConfiguration({
  ...configuration,
  GROQ_API_KEY: configuration.groqApiKey,
  INDIANAPI_API_KEY: configuration.indianApiApiKey
});

export const env = configuration;

// Optional. Missing or invalid settings leave ordinary Groq behavior intact.
export function cloudflareCorrectionConfig(source = process.env) {
  if (source.CLOUDFLARE_CORRECTION_MODE !== "exclusive-single-instance") return null;
  const account = source.CLOUDFLARE_ACCOUNT_ID;
  const token = source.CLOUDFLARE_API_TOKEN;
  const database = source.CLOUDFLARE_D1_DATABASE_ID;
  const databaseToken = source.CLOUDFLARE_D1_API_TOKEN;
  const validToken = value => /^[A-Za-z0-9_-]{20,512}$/.test(value ?? "");
  if (!/^[a-f0-9]{32}$/i.test(account ?? "") ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(database ?? "") ||
      !validToken(token) || !validToken(databaseToken) || token === databaseToken) return null;
  return { account, token, database, databaseToken };
}
