import { resolveCompanyWithProviderData } from "./companyResolutionService.js";
import { getVerifiedIdentitySnapshot, verifiedIdentityKey } from "../financialDataService.js";
import { AppError } from "../../utils/appError.js";
import { withIndianApiConfiguration } from "../providers/indianApiConfiguration.js";

// Cold financial endpoint calls can arrive outside the research context's
// in-flight boundary. Share only the same exact input and configuration.
const inFlight = new Map();
const MAX_INFLIGHT = 64;

const resolveBound = async (input, options = {}) => {
  if (Object.keys(options).length !== 0) {
    return { ...(await resolveCompanyWithProviderData(input, options)), identityKey: null, financialSnapshot: null };
  }
  const identityKey = verifiedIdentityKey(input);
  if (!identityKey) return { ...(await resolveCompanyWithProviderData(input, options)), identityKey: null, financialSnapshot: null };
  const cached = getVerifiedIdentitySnapshot(input);
  if (cached) return { resolution: cached.resolution, verifiedStock: null, financialSnapshot: cached.financialData, identityKey };
  let promise = inFlight.get(identityKey);
  if (!promise) {
    promise = resolveCompanyWithProviderData(input, options);
    if (inFlight.size < MAX_INFLIGHT) {
      inFlight.set(identityKey, promise);
      promise.finally(() => { if (inFlight.get(identityKey) === promise) inFlight.delete(identityKey); }).catch(() => {});
    }
  }
  const result = await promise;
  if (identityKey !== verifiedIdentityKey(input)) {
    throw new AppError("Financial provider configuration changed during acquisition.", 502, "FINANCIAL_PROVIDER_UNAVAILABLE");
  }
  return { resolution: structuredClone(result.resolution), verifiedStock: result.verifiedStock, financialSnapshot: null, identityKey };
};

export const resolveWithFinancialReuse = (input, options = {}) => withIndianApiConfiguration(() => resolveBound(input, options));
