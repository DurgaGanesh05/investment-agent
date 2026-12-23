import { logger } from "../utils/logger.js";
import { getRequestId } from "../utils/requestContext.js";

const resolveSafePath = (req) => {
  const path = typeof req?.path === "string" ? req.path : "";
  if (path === "/health" || path === "/research") return path;
  if (path.startsWith("/financial-data/")) return "/financial-data/:ticker";
  return "unmatched";
};

export const createHttpLogger = ({ log = logger } = {}) => {
  return (req, res, next) => {
    const startedAtNs = process.hrtime.bigint();
    const capturedRequestId =
      getRequestId() ?? (typeof req?.requestId === "string" ? req.requestId : null);
    let logged = false;

    const onFinish = () => {
      if (logged) {
        return;
      }
      logged = true;

      const elapsedNs = process.hrtime.bigint() - startedAtNs;
      const durationMs = Math.max(0, Math.round((Number(elapsedNs) / 1_000_000) * 100) / 100);
      const candidateMethod = typeof req?.method === "string" ? req.method.toUpperCase() : "";
      const method = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"].includes(candidateMethod) ? candidateMethod : "UNKNOWN";
      const path = resolveSafePath(req);
      const statusCode = Number.isInteger(res?.statusCode) ? res.statusCode : 0;

      if (method === "GET" && path === "/health" && statusCode === 200) {
        return;
      }

      const requestId = getRequestId() ?? capturedRequestId;
      const meta = {
        ...(requestId ? { requestId } : {}),
        method,
        path,
        statusCode,
        durationMs
      };

      if (statusCode >= 500) {
        log.error("http_request", meta);
      } else if (statusCode >= 400) {
        log.warn("http_request", meta);
      } else {
        log.info("http_request", meta);
      }
    };

    if (res && typeof res.on === "function") {
      res.on("finish", onFinish);
    }

    return next();
  };
};

export const httpLoggerMiddleware = createHttpLogger();
