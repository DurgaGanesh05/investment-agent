import { performance } from "node:perf_hooks";
import { env } from "../config/env.js";
import { AppError } from "../utils/appError.js";

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;

// One timestamp per unit makes the expiry of the last required unit directly
// addressable. Compact expired entries together, keeping storage below 2x limit.
const rollingBudget = (limit, windowMs) => {
  const times = [];
  let head = 0;
  return {
    waitMs(now, units) {
      while (head < times.length && now - times[head] >= windowMs) head++;
      if (head >= limit) {
        times.splice(0, head);
        head = 0;
      }
      const needed = times.length - head + units - limit;
      return needed > 0 ? times[head + needed - 1] + windowMs - now : 0;
    },
    charge(now, units) {
      for (let index = 0; index < units; index++) times.push(now);
    }
  };
};

export const createGlobalUsageLimiter = (limits = env.globalUsageLimits, clock = () => performance.now()) => {
  const minute = rollingBudget(limits.researchMinute, MINUTE);
  const day = rollingBudget(limits.researchDay, DAY);
  const financial = rollingBudget(limits.financialDay, DAY);

  const admit = (charges) => (_req, _res, next) => {
    const now = clock();
    // No await or external callback between inspection and committing all charges.
    const wait = Math.max(...charges.map(([budget, units]) => budget.waitMs(now, units)));
    if (wait > 0) {
      const error = new AppError("Too many requests. Please try again shortly.", 429, "API_RATE_LIMIT_EXCEEDED");
      error.retryAfterMs = Math.ceil(wait);
      error.retryAfterSeconds = Math.ceil(wait / 1000);
      return next(error);
    }
    for (const [budget, units] of charges) budget.charge(now, units);
    return next();
  };

  return {
    research: admit([[minute, 1], [day, 1], [financial, 1]]),
    retrieval: admit([[financial, 1]]),
    comparison: admit([[financial, 4]])
  };
};

export const globalUsage = createGlobalUsageLimiter();
