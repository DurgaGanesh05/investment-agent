import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { createLogger } from "../src/utils/logger.js";
import {
  DEFAULT_SHUTDOWN_TIMEOUT_MS,
  attachProcessLifecycle,
  trackAccounting
} from "../src/utils/processLifecycle.js";

const createHarness = ({
  shutdownTimeoutMs = DEFAULT_SHUTDOWN_TIMEOUT_MS,
  listening = true,
  throwOnLog = false,
  throwOnForceClose = false,
  closeError = null
} = {}) => {
  const proc = new EventEmitter();
  const server = new EventEmitter();
  server.listening = listening;

  const outLogs = [];
  const errLogs = [];
  const baseLogger = createLogger({
    level: "info",
    stdout: { write: (s) => outLogs.push(JSON.parse(s)) },
    stderr: { write: (s) => errLogs.push(JSON.parse(s)) }
  });
  const log = throwOnLog
    ? {
        debug: () => { throw new Error("log failed"); },
        info: () => { throw new Error("log failed"); },
        warn: () => { throw new Error("log failed"); },
        error: () => { throw new Error("log failed"); }
      }
    : baseLogger;

  let closeCount = 0;
  let idleCloseCount = 0;
  let allCloseCount = 0;
  let pendingCloseCallback = null;
  const exitCodes = [];
  const timers = [];
  let nextTimerId = 1;

  server.close = (cb) => {
    closeCount += 1;
    pendingCloseCallback = cb;
  };
  server.closeIdleConnections = () => {
    idleCloseCount += 1;
  };
  server.closeAllConnections = () => {
    allCloseCount += 1;
    if (throwOnForceClose) {
      throw new Error("closeAllConnections failed");
    }
  };

  const setTimer = (fn, ms) => {
    const entry = {
      id: nextTimerId++,
      fn,
      ms,
      cleared: false,
      unrefCalled: false,
      unref() {
        this.unrefCalled = true;
      }
    };
    timers.push(entry);
    return entry;
  };

  const clearTimer = (entry) => {
    if (entry) {
      entry.cleared = true;
    }
  };

  const lifecycle = attachProcessLifecycle({
    server,
    proc,
    log,
    shutdownTimeoutMs,
    exit: (code) => exitCodes.push(code),
    setTimer,
    clearTimer
  });

  const completeDrain = () => {
    assert.ok(pendingCloseCallback, "Expected server.close callback to be registered");
    pendingCloseCallback(closeError);
  };

  const fireNextTimer = () => {
    const active = timers.find((t) => !t.cleared);
    assert.ok(active, "Expected an active shutdown timer");
    active.fn();
  };

  return {
    proc,
    server,
    lifecycle,
    outLogs,
    errLogs,
    exitCodes,
    timers,
    getCounts: () => ({ closeCount, idleCloseCount, allCloseCount }),
    completeDrain,
    fireNextTimer
  };
};

test("shutdown waits for every accounting owner, including failures, within one timer", async () => {
  const h = createHarness();
  const a = Promise.withResolvers();
  const b = Promise.withResolvers();
  const first = trackAccounting(() => a.promise);
  h.proc.emit("SIGTERM");
  const second = trackAccounting(() => b.promise);
  h.completeDrain();
  a.resolve();
  await first;
  assert.deepEqual(h.exitCodes, []);
  assert.equal(h.timers[0].cleared, false);
  b.reject(new Error("offline settlement failure"));
  await assert.rejects(second, /offline settlement failure/);
  assert.deepEqual(h.exitCodes, [0]);
  assert.equal(h.timers.length, 1);
  assert.equal(h.timers[0].cleared, true);
  h.lifecycle.detach();
});

test("1 & 3 & 4 & 5 & 6. SIGTERM initiates graceful drain, closes idle connections, and exits 0 on completion", () => {
  const h = createHarness();
  assert.equal(DEFAULT_SHUTDOWN_TIMEOUT_MS, 10_000);

  h.proc.emit("SIGTERM");

  // Active request is still draining: exit must not be called yet
  assert.deepEqual(h.getCounts(), { closeCount: 1, idleCloseCount: 1, allCloseCount: 0 });
  assert.deepEqual(h.exitCodes, []);
  assert.equal(h.timers.length, 1);
  assert.equal(h.timers[0].ms, 10_000);
  assert.equal(h.timers[0].unrefCalled, true);

  assert.equal(h.outLogs.length, 1);
  assert.equal(h.outLogs[0].level, "info");
  assert.equal(h.outLogs[0].event, "shutdown_initiated");
  assert.equal(h.outLogs[0].signal, "SIGTERM");
  assert.equal(h.outLogs[0].timeoutMs, 10_000);

  // Active requests finish -> timer cleared, shutdown_completed logged, exit 0
  h.completeDrain();
  assert.equal(h.timers[0].cleared, true);
  assert.deepEqual(h.exitCodes, [0]);
  assert.equal(h.outLogs.length, 2);
  assert.equal(h.outLogs[1].level, "info");
  assert.equal(h.outLogs[1].event, "shutdown_completed");
  assert.equal(h.outLogs[1].signal, "SIGTERM");
});

test("2. SIGINT initiates graceful shutdown and exits 0 on completion", () => {
  const h = createHarness();
  h.proc.emit("SIGINT");
  assert.equal(h.outLogs[0].event, "shutdown_initiated");
  assert.equal(h.outLogs[0].signal, "SIGINT");
  h.completeDrain();
  assert.deepEqual(h.exitCodes, [0]);
  assert.equal(h.outLogs[1].event, "shutdown_completed");
  assert.equal(h.outLogs[1].signal, "SIGINT");
});

test("7. Shutdown timeout logs shutdown_timeout, force-closes connections, and exits 1", () => {
  const h = createHarness();
  h.proc.emit("SIGTERM");
  assert.deepEqual(h.exitCodes, []);

  h.fireNextTimer();

  assert.deepEqual(h.getCounts(), { closeCount: 1, idleCloseCount: 1, allCloseCount: 1 });
  assert.deepEqual(h.exitCodes, [1]);
  assert.equal(h.errLogs.length, 1);
  assert.equal(h.errLogs[0].level, "error");
  assert.equal(h.errLogs[0].event, "shutdown_timeout");
  assert.equal(h.errLogs[0].signal, "SIGTERM");
  assert.equal(h.errLogs[0].timeoutMs, 10_000);
});

test("8. Repeated shutdown signals do not start duplicate shutdowns and force-close with exit 1", () => {
  const h = createHarness();
  h.proc.emit("SIGTERM");
  h.proc.emit("SIGINT");

  assert.deepEqual(h.getCounts(), { closeCount: 1, idleCloseCount: 1, allCloseCount: 1 });
  assert.deepEqual(h.exitCodes, [1]);
  assert.equal(h.errLogs.length, 1);
  assert.equal(h.errLogs[0].level, "warn");
  assert.equal(h.errLogs[0].event, "shutdown_already_in_progress");
  assert.equal(h.errLogs[0].signal, "SIGINT");
});

test("9 & 10 & 17. Unhandled rejection logs fatal event, drains gracefully, exits 1, and deduplicates repeat rejections", () => {
  const h = createHarness();
  const secretErr = new Error("Sensitive prompt or apiKey=gsk_secret_123");
  secretErr.code = "ERR_PROMISE_BOOM";

  h.proc.emit("unhandledRejection", secretErr);
  // Second rejection during drain must not trigger duplicate shutdown or duplicate fatal log
  h.proc.emit("unhandledRejection", new Error("Second rejection"));

  assert.deepEqual(h.getCounts(), { closeCount: 1, idleCloseCount: 1, allCloseCount: 0 });
  assert.deepEqual(h.exitCodes, []);
  assert.equal(h.errLogs.length, 1);
  assert.equal(h.errLogs[0].level, "error");
  assert.equal(h.errLogs[0].event, "unhandled_rejection");
  assert.equal(h.errLogs[0].errorName, "Error");
  assert.equal(h.errLogs[0].errorCode, "ERR_PROMISE_BOOM");
  assert.equal(JSON.stringify(h.errLogs).includes("gsk_secret_123"), false);

  // Even when drain completes cleanly, unhandledRejection must exit with code 1
  h.completeDrain();
  assert.deepEqual(h.exitCodes, [1]);
});

test("11 & 12 & 17. Uncaught exception force-closes immediately without waiting for timeout and exits 1", () => {
  const h = createHarness();
  const err = new TypeError("Bad state with secret_payload");

  h.proc.emit("uncaughtException", err);
  h.proc.emit("uncaughtException", new Error("Duplicate"));

  assert.deepEqual(h.getCounts(), { closeCount: 1, idleCloseCount: 0, allCloseCount: 1 });
  assert.equal(h.timers.length, 0);
  assert.deepEqual(h.exitCodes, [1]);
  assert.equal(h.errLogs.length, 1);
  assert.equal(h.errLogs[0].level, "error");
  assert.equal(h.errLogs[0].event, "uncaught_exception");
  assert.equal(h.errLogs[0].errorName, "TypeError");
  assert.equal(JSON.stringify(h.errLogs).includes("secret_payload"), false);
});

test("13. Startup listen failure logs server_start_failed and exits 1; runtime error after listening is distinct", () => {
  const startupH = createHarness({ listening: false });
  const bindErr = new Error("listen EADDRINUSE: address already in use :::3000");
  bindErr.code = "EADDRINUSE";

  startupH.server.emit("error", bindErr);
  assert.deepEqual(startupH.exitCodes, [1]);
  assert.equal(startupH.errLogs.length, 1);
  assert.equal(startupH.errLogs[0].level, "error");
  assert.equal(startupH.errLogs[0].event, "server_start_failed");
  assert.equal(startupH.errLogs[0].errorCode, "EADDRINUSE");

  // Runtime server error after listening does not log server_start_failed or exit
  const runtimeH = createHarness({ listening: false });
  runtimeH.server.emit("listening");
  runtimeH.server.emit("error", Object.assign(new Error("Socket reset"), { code: "ECONNRESET" }));
  assert.deepEqual(runtimeH.exitCodes, []);
  assert.equal(runtimeH.errLogs.length, 1);
  assert.equal(runtimeH.errLogs[0].event, "server_error");
});

test("14. server.close callback error logs shutdown_cleanup_failed, force-closes, and exits 1", () => {
  const closeErr = new Error("Close failed");
  closeErr.code = "ERR_SERVER_NOT_RUNNING";
  const h = createHarness({ closeError: closeErr });

  h.proc.emit("SIGTERM");
  h.completeDrain();

  assert.deepEqual(h.getCounts(), { closeCount: 1, idleCloseCount: 1, allCloseCount: 1 });
  assert.deepEqual(h.exitCodes, [1]);
  assert.equal(h.errLogs.length, 1);
  assert.equal(h.errLogs[0].event, "shutdown_cleanup_failed");
  assert.equal(h.errLogs[0].errorCode, "ERR_SERVER_NOT_RUNNING");
});

test("15 & 16. Logger failures and force-close failures never prevent termination", () => {
  const h = createHarness({ throwOnLog: true, throwOnForceClose: true });
  h.proc.emit("SIGTERM");
  h.fireNextTimer();
  assert.deepEqual(h.exitCodes, [1]);

  const h2 = createHarness({ throwOnLog: true, throwOnForceClose: true });
  h2.proc.emit("uncaughtException", new Error("boom"));
  assert.deepEqual(h2.exitCodes, [1]);
});

test("18. Timeout and close callback race executes termination exactly once", () => {
  const h = createHarness();
  h.proc.emit("SIGTERM");

  // Timeout fires first -> force closes and exits 1
  h.fireNextTimer();
  assert.deepEqual(h.exitCodes, [1]);
  assert.equal(h.errLogs.length, 1);

  // Late close callback must be ignored (no shutdown_completed, no second exit)
  h.completeDrain();
  assert.deepEqual(h.exitCodes, [1]);
  assert.equal(h.outLogs.filter((l) => l.event === "shutdown_completed").length, 0);
});

test("19 & 20. Detach removes all process and server listeners cleanly without exiting real process", () => {
  const h = createHarness();
  assert.equal(h.proc.listenerCount("SIGTERM"), 1);
  assert.equal(h.proc.listenerCount("SIGINT"), 1);
  assert.equal(h.proc.listenerCount("unhandledRejection"), 1);
  assert.equal(h.proc.listenerCount("uncaughtException"), 1);
  assert.equal(h.server.listenerCount("listening"), 1);
  assert.equal(h.server.listenerCount("error"), 1);

  h.lifecycle.detach();
  assert.equal(h.proc.listenerCount("SIGTERM"), 0);
  assert.equal(h.proc.listenerCount("SIGINT"), 0);
  assert.equal(h.proc.listenerCount("unhandledRejection"), 0);
  assert.equal(h.proc.listenerCount("uncaughtException"), 0);
  assert.equal(h.server.listenerCount("listening"), 0);
  assert.equal(h.server.listenerCount("error"), 0);
});
