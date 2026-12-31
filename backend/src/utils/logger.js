import { env } from "../config/env.js";
import { getRequestId } from "./requestContext.js";

const LOG_LEVEL_PRIORITY = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40
};

const FORBIDDEN_METADATA_KEYS = new Set([
  "headers",
  "authorization",
  "cookie",
  "cookies",
  "body",
  "prompt",
  "prompts",
  "messages",
  "financialdata",
  "externalresearch",
  "response",
  "request",
  "config",
  "env",
  "apikey",
  "groqapikey",
  "indianapiapikey",
  "tavilyapikey",
  "password",
  "secret",
  "token"
]);

const SAFE_TOKEN_METRIC_KEYS = new Set([
  "promptTokens",
  "completionTokens",
  "totalTokens",
  "reasoningTokens",
  "cachedTokens",
  "estimatedTokens",
  "estimatedInputTokens",
  "reservedTokens",
  "maxRequestTokens",
  "maxCompletionTokens",
  "tpmLimit",
  "usedTokens",
  "availableTokens"
]);

const MAX_LOG_STRING_LENGTH = 500;

export const neutralizeLogInjection = (value) => {
  if (typeof value !== "string") {
    return "";
  }
  return value.replace(/[\r\n\u2028\u2029]+/g, " ").trim();
};

export const redactSecrets = (text) => {
  if (typeof text !== "string") {
    return "";
  }

  let clean = text;

  // Redact even when fallback configuration is disabled or incomplete.
  // Replace longer values first in case one credential prefixes another.
  const secrets = [env.groqApiKey, env.indianApiApiKey, env.tavilyApiKey,
    process.env.CLOUDFLARE_API_TOKEN, process.env.CLOUDFLARE_D1_API_TOKEN]
    .filter(value => typeof value === "string" && value.length > 0)
    .sort((a, b) => b.length - a.length);
  for (const secret of secrets) {
    clean = clean.replaceAll(secret, "[REDACTED]");
  }

  clean = clean.replace(/gsk_[A-Za-z0-9_-]+/g, "[REDACTED]");
  clean = clean.replace(/tvly-[A-Za-z0-9_-]+/g, "[REDACTED]");
  clean = clean.replace(/apikey=[^&\s"']+/gi, "apikey=[REDACTED]");
  // Quoted authorization values (supports spaces inside quoted credentials, e.g. Authorization: "Basic dXNlcjpwYXNz")
  clean = clean.replace(/(authorization\s*[:=]\s*)(["'])(?:\\.|(?!\2).)*\2/gi, "$1$2[REDACTED]$2");
  // Unquoted authorization header/assignment with optional scheme (Bearer, Basic, Token, ApiKey, Api-Key)
  clean = clean.replace(
    /(authorization\s*[:=]\s*(?:(?:Bearer|Basic|Token|Api-?Key)\s+)?)[^\s"',;]+/gi,
    "$1[REDACTED]"
  );
  // Standalone auth scheme + credential anywhere in text
  clean = clean.replace(/\b(Bearer|Basic|Token|Api-?Key)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [REDACTED]");
  clean = clean.replace(/((?:x-api-key|api_?key)\s*[:=]\s*["']?)[^\s&"',;}]+(["']?)/gi, "$1[REDACTED]$2");

  return clean;
};

const sanitizeString = (value) => {
  const clean = neutralizeLogInjection(redactSecrets(value));
  if (clean.length > MAX_LOG_STRING_LENGTH) {
    return `${clean.slice(0, MAX_LOG_STRING_LENGTH)}...[TRUNCATED]`;
  }
  return clean;
};

const isSensitiveKeyName = (key) => {
  const lower = key.toLowerCase();
  if (FORBIDDEN_METADATA_KEYS.has(lower)) {
    return true;
  }
  if (SAFE_TOKEN_METRIC_KEYS.has(key)) {
    return false;
  }
  return /secret|password|apikey|api_key|auth|bearer|cookie|token/i.test(lower);
};

const sanitizeMetadataValue = (value) => {
  if (value === null || value === undefined) {
    return value ?? null;
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    return sanitizeString(value);
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => {
      if (item === null || item === undefined) return null;
      if (typeof item === "boolean") return item;
      if (typeof item === "number") return Number.isFinite(item) ? item : null;
      if (typeof item === "string") return sanitizeString(item);
      return "[OMITTED]";
    });
  }
  return "[OMITTED]";
};

const sanitizeMetadata = (meta) => {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) {
    return {};
  }

  const output = {};
  for (const [key, rawValue] of Object.entries(meta)) {
    if (key === "requestId" || key === "timestamp" || key === "level" || key === "event") {
      continue;
    }
    if (isSensitiveKeyName(key) || redactSecrets(key) !== key) {
      continue;
    }
    if (rawValue === undefined) {
      continue;
    }
    output[key] = sanitizeMetadataValue(rawValue);
  }
  return output;
};

export const createLogger = ({
  level = LOG_LEVEL_PRIORITY[process.env.LOG_LEVEL] ? process.env.LOG_LEVEL : "info",
  stdout = process.stdout,
  stderr = process.stderr
} = {}) => {
  let minPriority = LOG_LEVEL_PRIORITY[level] ?? LOG_LEVEL_PRIORITY.info;

  const emit = (entryLevel, event, meta = {}) => {
    const priority = LOG_LEVEL_PRIORITY[entryLevel] ?? LOG_LEVEL_PRIORITY.info;
    if (priority < minPriority) {
      return null;
    }

    const requestId =
      typeof meta?.requestId === "string" && meta.requestId
        ? meta.requestId
        : getRequestId();
    const resolvedRequestId = requestId && sanitizeString(requestId);

    const entry = {
      timestamp: new Date().toISOString(),
      level: entryLevel,
      event: sanitizeString(typeof event === "string" && event ? event : "unknown_event"),
      ...(resolvedRequestId ? { requestId: resolvedRequestId } : {}),
      ...sanitizeMetadata(meta)
    };

    let serialized;
    try {
      serialized = JSON.stringify(entry);
    } catch {
      serialized = JSON.stringify({
        timestamp: new Date().toISOString(),
        level: entryLevel,
        event: "log_serialization_fallback",
        ...(resolvedRequestId ? { requestId: resolvedRequestId } : {})
      });
    }

    const stream = entryLevel === "error" || entryLevel === "warn" ? stderr : stdout;
    if (stream && typeof stream.write === "function") {
      stream.write(`${serialized}\n`);
    }

    return entry;
  };

  return {
    debug: (event, meta) => emit("debug", event, meta),
    info: (event, meta) => emit("info", event, meta),
    warn: (event, meta) => emit("warn", event, meta),
    error: (event, meta) => emit("error", event, meta),
    setLevel: (nextLevel) => {
      if (LOG_LEVEL_PRIORITY[nextLevel] !== undefined) {
        minPriority = LOG_LEVEL_PRIORITY[nextLevel];
      }
    },
    getLevel: () =>
      Object.keys(LOG_LEVEL_PRIORITY).find((k) => LOG_LEVEL_PRIORITY[k] === minPriority) ?? "info"
  };
};

export const logger = createLogger();
