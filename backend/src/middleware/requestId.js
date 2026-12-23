import crypto from "node:crypto";
import { runWithRequestContext } from "../utils/requestContext.js";

const VALID_REQUEST_ID_RE = /^[A-Za-z0-9._-]{8,64}$/;

export const isValidRequestId = (value) =>
  typeof value === "string" && VALID_REQUEST_ID_RE.test(value);

export const resolveRequestId = (req) => {
  const incoming =
    typeof req?.get === "function"
      ? req.get("x-request-id")
      : req?.headers?.["x-request-id"];

  if (isValidRequestId(incoming)) {
    return incoming;
  }

  return crypto.randomUUID();
};

export const requestIdMiddleware = (req, res, next) => {
  const requestId = resolveRequestId(req);
  if (req && typeof req === "object") {
    req.requestId = requestId;
  }
  if (res && typeof res.setHeader === "function") {
    res.setHeader("X-Request-Id", requestId);
  }

  return runWithRequestContext({ requestId }, () => next());
};
