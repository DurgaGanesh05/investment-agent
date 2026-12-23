import { AppError } from "../utils/appError.js";

export const RESEARCH_RATE_LIMIT_MAX = 10;
export const FINANCIAL_DATA_RATE_LIMIT_MAX = 60;
export const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;

const isPositiveInteger = (value) =>
  typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value > 0;

const resolveClientIp = (req) => {
  if (typeof req?.ip === "string" && req.ip.trim()) {
    return req.ip.trim();
  }
  if (typeof req?.socket?.remoteAddress === "string" && req.socket.remoteAddress.trim()) {
    return req.socket.remoteAddress.trim();
  }
  return "unknown";
};

/**
 * Creates a zero-dependency in-memory sliding-window per-IP rate limiter middleware.
 * Active buckets are maintained in LRU order via Map re-insertion so expired
 * inactive IP buckets can be pruned opportunistically from the front in O(expired).
 */
export const createRateLimiter = ({
  maxRequests,
  windowMs = DEFAULT_RATE_LIMIT_WINDOW_MS,
  now = Date.now,
  message = "Too many requests. Please try again shortly.",
  errorCode = "API_RATE_LIMIT_EXCEEDED"
} = {}) => {
  if (!isPositiveInteger(maxRequests)) {
    throw new AppError(
      "Invalid rate limiter configuration: maxRequests must be a positive integer.",
      500,
      "INVALID_RATE_LIMITER_CONFIG"
    );
  }
  if (!isPositiveInteger(windowMs)) {
    throw new AppError(
      "Invalid rate limiter configuration: windowMs must be a positive integer.",
      500,
      "INVALID_RATE_LIMITER_CONFIG"
    );
  }
  if (typeof now !== "function") {
    throw new AppError(
      "Invalid rate limiter configuration: now must be a function.",
      500,
      "INVALID_RATE_LIMITER_CONFIG"
    );
  }

  const buckets = new Map();

  const pruneInactiveBuckets = (currentTime) => {
    for (const [ip, bucket] of buckets) {
      if (currentTime - bucket.lastSeen >= windowMs) {
        buckets.delete(ip);
      } else {
        break;
      }
    }
  };

  const middleware = (req, _res, next) => {
    const currentTime = now();
    pruneInactiveBuckets(currentTime);

    const clientIp = resolveClientIp(req);
    let bucket = buckets.get(clientIp);

    if (bucket) {
      while (bucket.timestamps.length > 0 && currentTime - bucket.timestamps[0] >= windowMs) {
        bucket.timestamps.shift();
      }
    } else {
      bucket = { timestamps: [], lastSeen: currentTime };
    }

    if (bucket.timestamps.length >= maxRequests) {
      const oldestTimestamp = bucket.timestamps[0];
      const retryAfterMs = Math.max(1, oldestTimestamp + windowMs - currentTime);
      const retryAfterSeconds = Math.ceil(retryAfterMs / 1000);

      const error = new AppError(message, 429, errorCode);
      error.retryAfterSeconds = retryAfterSeconds;
      error.retryAfterMs = retryAfterMs;
      return next(error);
    }

    bucket.timestamps.push(currentTime);
    bucket.lastSeen = currentTime;
    buckets.delete(clientIp);
    buckets.set(clientIp, bucket);

    return next();
  };

  middleware.getBucketCount = () => {
    pruneInactiveBuckets(now());
    return buckets.size;
  };

  middleware.reset = () => {
    buckets.clear();
  };

  return middleware;
};

export const researchRateLimiter = createRateLimiter({
  maxRequests: RESEARCH_RATE_LIMIT_MAX,
  windowMs: DEFAULT_RATE_LIMIT_WINDOW_MS
});

export const financialRateLimiter = createRateLimiter({
  maxRequests: FINANCIAL_DATA_RATE_LIMIT_MAX,
  windowMs: DEFAULT_RATE_LIMIT_WINDOW_MS
});
