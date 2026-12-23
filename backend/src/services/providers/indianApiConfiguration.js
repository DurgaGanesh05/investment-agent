import { createHmac, randomBytes } from "node:crypto";
import { env } from "../../config/env.js";
import { AppError } from "../../utils/appError.js";
import { AsyncLocalStorage } from "node:async_hooks";

const secret = randomBytes(32);
const acquisitionConfiguration = new AsyncLocalStorage();
// Private, process-local identity; never emitted in diagnostics or responses.
export const indianApiConfigurationKey = () => createHmac("sha256", secret)
  .update(JSON.stringify([env.indianApiBaseUrl, env.indianApiApiKey, env.financialCacheTtlMs]))
  .digest("hex");

export const assertIndianApiConfiguration = (captured) => {
  if (captured !== indianApiConfigurationKey()) {
    throw new AppError("Financial provider configuration changed during acquisition.", 502, "FINANCIAL_PROVIDER_UNAVAILABLE");
  }
};

// Each multi-step resolution keeps its original provider binding, including
// across awaits and retries, even if another request uses a new configuration.
export const withIndianApiConfiguration = (work) => acquisitionConfiguration.run(indianApiConfigurationKey(), work);
export const assertActiveIndianApiConfiguration = () => {
  const captured = acquisitionConfiguration.getStore();
  if (captured !== undefined) assertIndianApiConfiguration(captured);
};
