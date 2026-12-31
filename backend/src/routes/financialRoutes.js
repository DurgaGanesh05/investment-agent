import { diagnostic } from "../utils/diagnostics.js";
import { Router } from "express";
import { env } from "../config/env.js";
import { globalUsage } from "../middleware/globalUsageLimiter.js";
import { AppError } from "../utils/appError.js";
import { assertCompleteFinancialData, getFinancialData, rememberVerifiedIdentity, verifiedIdentityKey } from "../services/financialDataService.js";
import { toPublicCompanyResolution } from "../services/companyResolution/companyResolutionService.js";
import { resolveWithFinancialReuse } from "../services/companyResolution/verifiedResolutionReuse.js";
import { financialRateLimiter } from "../middleware/rateLimiter.js";
import { createRequestDeadline, waitForSignal, RESEARCH_REQUEST_TIMEOUT_MS } from "../utils/requestDeadline.js";

import { createPeerComparisonHandler } from "../controllers/peerComparisonController.js";

const financialRouter = Router();

export const createFinancialHandler = (timeoutMs = RESEARCH_REQUEST_TIMEOUT_MS, dependencies = {}) => async (req, res, next) => {
  const deadline = createRequestDeadline(timeoutMs);
  const onDisconnect = () => { if (!res.writableFinished) deadline.disconnect(); };
  res.on?.("close", onDisconnect);
  try {
    const { ticker } = req.params;
    deadline.assertActive();
    const { resolution, verifiedStock, financialSnapshot, identityKey } = await waitForSignal((dependencies.resolve ?? resolveWithFinancialReuse)(ticker), deadline.signal);
    deadline.assertActive();
    const data = financialSnapshot ?? await waitForSignal((dependencies.getData ?? getFinancialData)(resolution.ticker, {
      expectedIdentity: resolution.verified || resolution.providerVerified ? resolution : undefined,
      ...(verifiedStock ? { verifiedStock } : {})
    }), deadline.signal);
    deadline.assertActive();
    if (identityKey && identityKey !== verifiedIdentityKey(ticker)) throw new AppError("Financial provider configuration changed during acquisition.", 502, "FINANCIAL_PROVIDER_UNAVAILABLE");
    if (!data?.metadata?.providerIdentity?.verified) {
      throw new AppError(
        `Financial data provider could not independently verify ticker "${resolution.ticker}".`,
        502,
        "PROVIDER_IDENTITY_UNVERIFIED"
      );
    }
    try {
      assertCompleteFinancialData(data);
      diagnostic("acquisition", { stage: "completeness", outcome: "success" });
    } catch (error) {
      diagnostic("acquisition", { stage: "completeness", outcome: "failure" });
      if (error.code === "FINANCIAL_DATA_INCOMPLETE") {
        error.ticker = resolution.ticker;
        error.missingFields = data?.metadata?.completeness?.missingFields ?? [];
      }
      throw error;
    }
    rememberVerifiedIdentity(ticker, identityKey, resolution, data);
    return res.status(200).json({
      status: "OK",
      resolution: toPublicCompanyResolution(resolution, data),
      data
    });
  } catch (error) {
    if (error?.code === "CLIENT_DISCONNECTED" || res.destroyed) return;
    return next(error);
  } finally {
    deadline.dispose();
    res.removeListener?.("close", onDisconnect);
  }
};

if (env.nodeEnv === "development" || env.nodeEnv === "test") {
  financialRouter.post("/peer-comparison", financialRateLimiter, globalUsage.comparison, createPeerComparisonHandler());
}
financialRouter.get("/financial-data/:ticker", financialRateLimiter, globalUsage.retrieval, createFinancialHandler());

export default financialRouter;
