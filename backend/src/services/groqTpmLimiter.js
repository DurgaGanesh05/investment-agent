import { AppError } from "../utils/appError.js";

export const DEFAULT_GROQ_TPM_LIMIT = 8000;
export const DEFAULT_GROQ_TPM_WINDOW_MS = 60000;

const isPositiveInteger = (value) =>
  typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value > 0;

const isNonNegativeInteger = (value) =>
  typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value >= 0;

const calculateRetryAfterMs = ({ activeEntries, usedTokens, requestedTokens, tpmLimit, windowMs, currentTime }) => {
  if (requestedTokens > tpmLimit) {
    return null;
  }

  const deficit = usedTokens + requestedTokens - tpmLimit;
  if (deficit <= 0) {
    return 0;
  }

  const sortedByExpiry = [...activeEntries].sort((a, b) => a.timestamp - b.timestamp);
  let freed = 0;

  for (const entry of sortedByExpiry) {
    freed += entry.tokens;
    if (freed >= deficit) {
      const expiresAt = entry.timestamp + windowMs;
      return Math.max(1, expiresAt - currentTime);
    }
  }

  return windowMs;
};

export const createGroqTpmCapacityError = (inspection, { preflight = false } = {}) => {
  const error = new AppError(
    preflight
      ? "AI service capacity is temporarily insufficient for even the minimum research request. Try again later; the complete request may need more capacity."
      : "AI service token-per-minute capacity is temporarily exhausted. Please try again shortly.",
    429, "GROQ_TPM_CAPACITY_EXCEEDED"
  );
  error.retryAfterMs = inspection.retryAfterMs;
  error.retryAfterSeconds = inspection.retryAfterSeconds;
  error.availableTokens = inspection.availableTokens;
  error.requestedTokens = inspection.requestedTokens;
  error.tpmLimit = inspection.tpmLimit;
  error.capacityPhase = "initial_generation";
  error.capacityPreflight = preflight === true;
  return error;
};

/**
 * Creates an in-memory rolling-window TPM limiter for a single Node.js process.
 * Pruning, capacity checks, and reservation inserts execute synchronously
 * without intervening awaits so concurrent callers cannot over-commit capacity.
 */
export const createGroqTpmLimiter = ({
  tpmLimit = DEFAULT_GROQ_TPM_LIMIT,
  windowMs = DEFAULT_GROQ_TPM_WINDOW_MS,
  now = Date.now
} = {}) => {
  if (!isPositiveInteger(tpmLimit)) {
    throw new AppError(
      "Invalid Groq TPM limiter configuration: tpmLimit must be a positive integer.",
      500,
      "INVALID_TPM_LIMITER_CONFIG"
    );
  }

  if (!isPositiveInteger(windowMs)) {
    throw new AppError(
      "Invalid Groq TPM limiter configuration: windowMs must be a positive integer.",
      500,
      "INVALID_TPM_LIMITER_CONFIG"
    );
  }

  if (typeof now !== "function") {
    throw new AppError(
      "Invalid Groq TPM limiter configuration: now must be a function.",
      500,
      "INVALID_TPM_LIMITER_CONFIG"
    );
  }

  const reservations = new Map();
  let nextSequence = 0;

  const getValidNow = () => {
    const currentTime = now();
    if (typeof currentTime !== "number" || !Number.isFinite(currentTime)) {
      throw new AppError(
        "Invalid Groq TPM limiter clock output: timestamp must be a finite number.",
        500,
        "INVALID_TPM_LIMITER_CONFIG"
      );
    }
    return currentTime;
  };

  const pruneExpired = (currentTime) => {
    for (const [id, entry] of reservations) {
      if (currentTime - entry.timestamp >= windowMs) {
        reservations.delete(id);
      }
    }
  };

  const inspectCapacity = ({ tokens } = {}) => {
    if (!isPositiveInteger(tokens)) {
      throw new AppError(
        "Invalid Groq TPM reservation token count: must be a positive integer.",
        500,
        "INVALID_TPM_RESERVATION_TOKENS"
      );
    }

    const currentTime = getValidNow();
    pruneExpired(currentTime);

    let usedTokens = 0;
    for (const entry of reservations.values()) {
      usedTokens += entry.tokens;
    }

    const availableTokens = Math.max(0, tpmLimit - usedTokens);
    const canReserve = usedTokens + tokens <= tpmLimit;
    const retryAfterMs = canReserve ? 0 : calculateRetryAfterMs({
        activeEntries: reservations.values(),
        usedTokens,
        requestedTokens: tokens,
        tpmLimit,
        windowMs,
        currentTime
      });
    return { canReserve, timestamp: currentTime, requestedTokens: tokens, usedTokens, availableTokens, tpmLimit,
      activeReservations: reservations.size, retryAfterMs, retryAfterSeconds: retryAfterMs === null ? null : Math.ceil(retryAfterMs / 1000) };
  };

  const reserveTokens = ({ tokens } = {}) => {
    // Inspection and insertion are synchronous; no other request can interleave.
    const inspection = inspectCapacity({ tokens });
    if (!inspection.canReserve) throw createGroqTpmCapacityError(inspection);

    nextSequence += 1;
    const id = `groq_tpm_${nextSequence}`;
    reservations.set(id, {
      id,
      timestamp: inspection.timestamp,
      tokens
    });

    return {
      id,
      timestamp: inspection.timestamp,
      tokens,
      usedTokens: inspection.usedTokens + tokens,
      remainingTokens: tpmLimit - (inspection.usedTokens + tokens)
    };
  };

  const reconcileTokens = (reservationId, actualTokens) => {
    if (!isNonNegativeInteger(actualTokens)) {
      throw new AppError(
        "Invalid Groq TPM reconciliation token count: must be a non-negative integer.",
        500,
        "INVALID_TPM_RECONCILIATION_TOKENS"
      );
    }

    if (typeof reservationId !== "string" || !reservationId) {
      return false;
    }

    const currentTime = getValidNow();
    pruneExpired(currentTime);

    const existing = reservations.get(reservationId);
    if (!existing) {
      return false;
    }

    existing.tokens = actualTokens;
    return true;
  };

  const releaseTokens = (reservationId) => {
    if (typeof reservationId !== "string" || !reservationId) {
      return false;
    }
    return reservations.delete(reservationId);
  };

  const getState = () => {
    const currentTime = getValidNow();
    pruneExpired(currentTime);

    let usedTokens = 0;
    for (const entry of reservations.values()) {
      usedTokens += entry.tokens;
    }

    return {
      tpmLimit,
      windowMs,
      usedTokens,
      availableTokens: Math.max(0, tpmLimit - usedTokens),
      activeReservations: reservations.size
    };
  };

  const reset = () => {
    reservations.clear();
  };

  return {
    tpmLimit,
    windowMs,
    reserveTokens,
    inspectCapacity,
    reconcileTokens,
    releaseTokens,
    getState,
    reset
  };
};

let defaultGroqTpmLimiter = createGroqTpmLimiter();

export const getDefaultGroqTpmLimiter = () => defaultGroqTpmLimiter;

export const resetDefaultGroqTpmLimiter = () => {
  defaultGroqTpmLimiter.reset();
};

export const reserveTokens = (params) => defaultGroqTpmLimiter.reserveTokens(params);
export const reconcileTokens = (reservationId, actualTokens) =>
  defaultGroqTpmLimiter.reconcileTokens(reservationId, actualTokens);
export const releaseTokens = (reservationId) => defaultGroqTpmLimiter.releaseTokens(reservationId);
