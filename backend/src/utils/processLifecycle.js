import { logger } from "./logger.js";

export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000;

// A disconnected HTTP client can leave independent billing work in flight.
// Register before invoking work, including reentrant cancellation paths.
let accountingCount = 0;
let accountingDrain;
export async function trackAccounting(work) {
  if (accountingCount++ === 0) accountingDrain = Promise.withResolvers();
  try {
    return await work();
  } finally {
    if (--accountingCount === 0) {
      accountingDrain.resolve();
      accountingDrain = undefined;
    }
  }
}

const extractSafeErrorMeta = (error) => {
  if (error instanceof Error) {
    return {
      errorName: typeof error.name === "string" && error.name ? error.name : "Error",
      ...(typeof error.code === "string" && error.code ? { errorCode: error.code } : {})
    };
  }
  if (error && typeof error === "object") {
    return {
      errorName: typeof error.name === "string" && error.name ? error.name : "NonErrorObject",
      ...(typeof error.code === "string" && error.code ? { errorCode: error.code } : {})
    };
  }
  return {
    errorName: "NonErrorRejection"
  };
};

const safeLifecycleLog = (log, level, event, meta) => {
  try {
    log[level](event, meta);
  } catch {
    // Logging failures must never block shutdown or termination.
  }
};

export const createProcessLifecycle = ({
  server,
  proc = process,
  log = logger,
  shutdownTimeoutMs = DEFAULT_SHUTDOWN_TIMEOUT_MS,
  exit = (code) => proc.exit(code),
  setTimer = setTimeout,
  clearTimer = clearTimeout
} = {}) => {
  let isListening = Boolean(server?.listening);
  let phase = "idle"; // "idle" | "draining" | "force_closing" | "terminated"
  let targetExitCode = 0;
  let shutdownTimer = null;
  let closeCalled = false;
  let attached = false;

  const clearShutdownTimer = () => {
    if (shutdownTimer !== null) {
      clearTimer(shutdownTimer);
      shutdownTimer = null;
    }
  };

  const forceCloseConnections = () => {
    try {
      if (typeof server?.closeAllConnections === "function") {
        server.closeAllConnections();
      }
    } catch {
      // Force-close failures must never prevent termination.
    }
  };

  const closeIdleConnections = () => {
    try {
      if (typeof server?.closeIdleConnections === "function") {
        server.closeIdleConnections();
      }
    } catch {
      // Ignore idle-close errors; bounded timeout guarantees termination.
    }
  };

  const finalize = (code) => {
    if (phase === "terminated") {
      return;
    }
    phase = "terminated";
    clearShutdownTimer();
    exit(code);
  };

  const initiateGracefulShutdown = ({ reason, signal = null, exitCode = 0 }) => {
    if (phase === "terminated" || phase === "force_closing") {
      return;
    }

    if (phase === "draining") {
      if (signal) {
        safeLifecycleLog(log, "warn", "shutdown_already_in_progress", {
          reason,
          signal
        });
        phase = "force_closing";
        forceCloseConnections();
        finalize(1);
      } else {
        targetExitCode = 1;
      }
      return;
    }

    phase = "draining";
    targetExitCode = exitCode;

    safeLifecycleLog(log, "info", "shutdown_initiated", {
      reason,
      ...(signal ? { signal } : {}),
      timeoutMs: shutdownTimeoutMs
    });

    shutdownTimer = setTimer(() => {
      if (phase !== "draining") {
        return;
      }
      phase = "force_closing";
      safeLifecycleLog(log, "error", "shutdown_timeout", {
        reason,
        ...(signal ? { signal } : {}),
        timeoutMs: shutdownTimeoutMs
      });
      forceCloseConnections();
      finalize(1);
    }, shutdownTimeoutMs);

    if (shutdownTimer && typeof shutdownTimer.unref === "function") {
      shutdownTimer.unref();
    }

    const finishDrain = () => {
      if (phase !== "draining") return;
      if (accountingDrain) {
        // Keep the original deadline alive even if the last socket is gone.
        shutdownTimer?.ref?.();
        accountingDrain.promise.then(finishDrain);
        return;
      }
      safeLifecycleLog(log, "info", "shutdown_completed", {
        reason,
        ...(signal ? { signal } : {})
      });
      finalize(targetExitCode);
    };

    if (typeof server?.close === "function" && !closeCalled) {
      closeCalled = true;
      try {
        server.close((closeErr) => {
          if (phase !== "draining") {
            return;
          }
          if (closeErr) {
            safeLifecycleLog(log, "error", "shutdown_cleanup_failed", {
              reason,
              ...extractSafeErrorMeta(closeErr)
            });
            phase = "force_closing";
            forceCloseConnections();
            finalize(1);
            return;
          }
          finishDrain();
        });
        closeIdleConnections();
      } catch (syncCloseErr) {
        if (phase === "draining") {
          safeLifecycleLog(log, "error", "shutdown_cleanup_failed", {
            reason,
            ...extractSafeErrorMeta(syncCloseErr)
          });
          phase = "force_closing";
          forceCloseConnections();
          finalize(1);
        }
      }
    } else {
      finishDrain();
    }
  };

  const onSigterm = () => {
    initiateGracefulShutdown({ reason: "signal", signal: "SIGTERM", exitCode: 0 });
  };

  const onSigint = () => {
    initiateGracefulShutdown({ reason: "signal", signal: "SIGINT", exitCode: 0 });
  };

  const onUnhandledRejection = (rejectionReason) => {
    if (phase === "terminated" || phase === "force_closing") {
      return;
    }
    if (phase === "draining") {
      targetExitCode = 1;
      return;
    }

    safeLifecycleLog(log, "error", "unhandled_rejection", {
      reason: "unhandled_rejection",
      ...extractSafeErrorMeta(rejectionReason)
    });
    initiateGracefulShutdown({ reason: "unhandled_rejection", exitCode: 1 });
  };

  const onUncaughtException = (error) => {
    if (phase === "terminated" || phase === "force_closing") {
      return;
    }
    phase = "force_closing";

    safeLifecycleLog(log, "error", "uncaught_exception", {
      reason: "uncaught_exception",
      ...extractSafeErrorMeta(error)
    });

    if (typeof server?.close === "function" && !closeCalled) {
      closeCalled = true;
      try {
        server.close(() => {});
      } catch {
        // Ignore close errors during fatal uncaughtException shutdown.
      }
    }

    forceCloseConnections();
    finalize(1);
  };

  const onListening = () => {
    isListening = true;
  };

  const onServerError = (error) => {
    if (!isListening) {
      if (phase === "terminated" || phase === "force_closing") {
        return;
      }
      phase = "force_closing";
      safeLifecycleLog(log, "error", "server_start_failed", {
        reason: "server_start_failed",
        ...extractSafeErrorMeta(error)
      });
      finalize(1);
      return;
    }

    safeLifecycleLog(log, "error", "server_error", {
      reason: "server_error",
      ...extractSafeErrorMeta(error)
    });
  };

  const attach = () => {
    if (attached) {
      return;
    }
    attached = true;
    proc.on("SIGTERM", onSigterm);
    proc.on("SIGINT", onSigint);
    proc.on("unhandledRejection", onUnhandledRejection);
    proc.on("uncaughtException", onUncaughtException);
    if (server && typeof server.on === "function") {
      server.on("listening", onListening);
      server.on("error", onServerError);
    }
  };

  const detach = () => {
    if (!attached) {
      return;
    }
    attached = false;
    clearShutdownTimer();
    const removeProc = typeof proc.off === "function" ? proc.off.bind(proc) : proc.removeListener?.bind(proc);
    if (removeProc) {
      removeProc("SIGTERM", onSigterm);
      removeProc("SIGINT", onSigint);
      removeProc("unhandledRejection", onUnhandledRejection);
      removeProc("uncaughtException", onUncaughtException);
    }
    if (server) {
      const removeSrv =
        typeof server.off === "function" ? server.off.bind(server) : server.removeListener?.bind(server);
      if (removeSrv) {
        removeSrv("listening", onListening);
        removeSrv("error", onServerError);
      }
    }
  };

  return {
    attach,
    detach,
    getState: () => ({ phase, isListening, closeCalled, targetExitCode })
  };
};

export const attachProcessLifecycle = (options) => {
  const lifecycle = createProcessLifecycle(options);
  lifecycle.attach();
  return lifecycle;
};
