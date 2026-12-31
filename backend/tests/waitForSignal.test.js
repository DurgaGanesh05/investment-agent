import test from "node:test";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { setImmediate as nextTurn } from "node:timers/promises";
import { waitForSignal } from "../src/utils/requestDeadline.js";

const listeners = signal => getEventListeners(signal, "abort").length;

// Let node:test observe any abandoned rejection in this file's isolated process.
for (const timing of ["already rejected", "later rejected", "fulfilled"]) {
  test(`pre-aborted wait preserves its reason with ${timing} work`, async () => {
    const reason = new Error("cancel");
    const signal = AbortSignal.abort(reason);
    const work = Promise.withResolvers();
    if (timing === "already rejected") work.reject(new Error("early failure"));
    await assert.rejects(waitForSignal(work.promise, signal), error => error === reason);
    await nextTurn();
    if (timing === "later rejected") work.reject(new Error("late failure"));
    if (timing === "fulfilled") work.resolve(42);
    await nextTurn();
    assert.equal(listeners(signal), 0);
  });
}

test("null abort reason falls back to timeout without changing independent error handling", async () => {
  const failure = new Error("work failure");
  const work = Promise.reject(failure);
  const independent = assert.rejects(work, error => error === failure);
  await assert.rejects(waitForSignal(work, AbortSignal.abort(null)), { code: "REQUEST_TIMEOUT", statusCode: 504 });
  await independent;
});

test("values and thenables retain their active and absent signal behavior", async () => {
  let calls = 0;
  const lazy = { then(resolve) { calls++; resolve(42); } };
  await assert.rejects(waitForSignal(lazy, AbortSignal.abort()), { name: "AbortError" });
  assert.equal(calls, 0);
  for (const signal of [undefined, new AbortController().signal]) {
    assert.equal(await waitForSignal(0, signal), 0);
    assert.equal(await waitForSignal(lazy, signal), 42);
    const failure = new Error("failed");
    await assert.rejects(waitForSignal(Promise.reject(failure), signal), error => error === failure);
  }
  assert.equal(calls, 2);
});

for (const outcome of ["resolve", "reject"]) {
  test(`concurrent waits isolate cancellation and clean up on late ${outcome}`, async () => {
    const work = Promise.withResolvers();
    const first = new AbortController();
    const second = new AbortController();
    const cancelled = waitForSignal(work.promise, first.signal);
    const active = waitForSignal(work.promise, second.signal);
    assert.equal(listeners(first.signal), 1);
    assert.equal(listeners(second.signal), 1);
    first.abort(new Error("disconnect"));
    await assert.rejects(cancelled, error => error === first.signal.reason);
    assert.equal(listeners(first.signal), 0);
    assert.equal(listeners(second.signal), 1);
    const result = outcome === "resolve" ? 42 : new Error("provider error");
    work[outcome](result);
    if (outcome === "resolve") assert.equal(await active, result);
    else await assert.rejects(active, error => error === result);
    await nextTurn();
    assert.equal(listeners(second.signal), 0);
    second.abort();
    await assert.rejects(cancelled, error => error === first.signal.reason);
  });
}
