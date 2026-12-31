import { performance } from "node:perf_hooks";
import { isPromise } from "node:util/types";
import { AppError } from "./appError.js";

export const RESEARCH_REQUEST_TIMEOUT_MS = 50000;
export const requestTimeoutError = () => new AppError("Research request timed out. Please try again.", 504, "REQUEST_TIMEOUT");
export const clientDisconnectedError = () => new AppError("Client disconnected.", 499, "CLIENT_DISCONNECTED");

// A workflow may expire earlier than the enclosing HTTP request.
export const workflowTimeLeft = (deadline, requestDeadline, minimumMs = 0) => {
  requestDeadline?.assertActive();
  const left = Math.floor(Math.min(
    deadline == null ? Infinity : deadline - Date.now(),
    requestDeadline?.remainingMs?.() ?? Infinity
  ));
  if (!(left > minimumMs)) throw requestTimeoutError();
  return left;
};

export const createRequestDeadline = (timeoutMs = RESEARCH_REQUEST_TIMEOUT_MS) => {
  const controller = new AbortController();
  const expiresAt = performance.now() + timeoutMs;
  const timer = setTimeout(() => controller.abort(requestTimeoutError()), timeoutMs);
  timer.unref?.();
  return {
    signal: controller.signal,
    remainingMs: () => Math.max(0, expiresAt - performance.now()),
    assertActive() {
      if (!controller.signal.aborted && performance.now() >= expiresAt) controller.abort(requestTimeoutError());
      if (controller.signal.aborted) throw controller.signal.reason;
    },
    disconnect() { if (!controller.signal.aborted) controller.abort(clientDisconnectedError()); },
    dispose() { clearTimeout(timer); }
  };
};

// Stop waiting without claiming that shared upstream work was cancelled.
export const waitForSignal = (work, signal) => {
  if (!signal) return Promise.resolve(work);
  if (signal.aborted) {
    // Observe abandoned promises without starting lazy thenables after cancellation.
    if (isPromise(work)) Promise.resolve(work).catch(() => {});
    return Promise.reject(signal.reason ?? requestTimeoutError());
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => { signal.removeEventListener("abort", onAbort); reject(signal.reason ?? requestTimeoutError()); };
    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve(work).then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
};

export const delayWithSignal = (ms, signal) => {
  if (signal?.aborted) return Promise.reject(signal.reason ?? requestTimeoutError());
  return new Promise((resolve, reject) => {
    const onAbort = () => { clearTimeout(timer); signal.removeEventListener("abort", onAbort); reject(signal.reason ?? requestTimeoutError()); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
};
