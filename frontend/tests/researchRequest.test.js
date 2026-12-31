import test from "node:test";
import assert from "node:assert/strict";
import { createResearchRequest } from "../src/utils/researchRequest.js";
import { describeResearchError } from "../src/utils/researchErrorMessage.js";

function setup() {
  const calls = [];
  const states = [];
  const client = {
    post(path, body, { signal }) {
      const pending = Promise.withResolvers();
      calls.push({ path, body, signal, ...pending });
      return pending.promise;
    }
  };
  const request = createResearchRequest(client, state => states.push(state));
  return { calls, states, request };
}

test("only one pending POST and cancellation ignores a late response during a new request", async () => {
  const { request, calls, states } = setup();
  await request.submit("  ");
  const first = request.submit("  Example  ");
  await request.submit("Duplicate");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, "/research");
  assert.deepEqual(calls[0].body, { company: "Example" });
  request.cancel();
  assert(calls[0].signal.aborted);
  const second = request.submit("Next");
  calls[0].resolve({ data: {} });
  await first;
  await request.submit("Blocked");
  assert.equal(calls.length, 2);
  assert.deepEqual(states.map(s => s.status), ["pending", "cancelled", "pending"]);
  calls[1].reject({ code: "ECONNABORTED" });
  await second;
  assert.equal(states.at(-1).error.title, "Research timed out");
});

test("reset and unmount invalidate pending errors and abort the transport", async () => {
  for (const action of ["reset", "abort"]) {
    const { request, calls, states } = setup();
    const done = request.submit("Example");
    request[action]();
    calls[0].reject(new Error("Network Error"));
    await done;
    assert(calls[0].signal.aborted);
    assert.deepEqual(states.map(s => s.status), action === "reset" ? ["pending", "idle"] : ["pending"]);
  }
});

test("invalid reports and network failure leave the form available for manual retry", async () => {
  const { request, calls, states } = setup();
  const done = request.submit("Example");
  calls[0].resolve({ data: { company: "Example" } });
  await done;
  assert.equal(states.at(-1).error.title, "Report validation failed");
  const retry = request.submit("Another");
  calls[1].reject(new Error("Network Error"));
  await retry;
  assert.equal(states.at(-1).error.title, "Connection interrupted");
  assert.equal(calls.length, 2);
});

test("limits and ambiguity use only applicable public response fields", () => {
  const describe = (code, retryAfterSeconds) => describeResearchError({ response: { data: {
    code, retryAfterSeconds, candidates: [{ canonicalName: "Example", ticker: "EX.NS", private: "secret" }]
  } } });
  assert.equal(describe("API_RATE_LIMIT_EXCEEDED", 5).retryAfter, 5);
  assert.equal(describe("RATE_LIMIT_EXCEEDED", -1).retryAfter, null);
  assert.deepEqual(describe("RATE_LIMIT_EXCEEDED").candidates, []);
  assert.match(describe("GROQ_TPM_CAPACITY_EXCEEDED", 8).message, /8 seconds/);
  assert.match(describe("GROQ_TPM_CAPACITY_EXCEEDED").message, /manually later/);
  assert.deepEqual(describe("AMBIGUOUS_COMPANY").candidates, ["Example · EX.NS"]);
});

test("cancelling immediately invalidates an already resolved response before its continuation", async () => {
  const { request, calls, states } = setup();
  const done = request.submit("Example");
  calls[0].resolve({ data: {} });
  request.cancel();
  await done;
  assert.deepEqual(states.map(s => s.status), ["pending", "cancelled"]);
  assert.equal(calls.length, 1);
});

test("capacity rejection exits pending immediately and never schedules a retry", async () => {
  const { request, calls, states } = setup();
  const done = request.submit("Example");
  calls[0].reject({ response: { status: 429, data: {
    code: "GROQ_TPM_CAPACITY_EXCEEDED", retryAfterSeconds: 7
  } } });
  await done;
  assert.deepEqual(states.map(s => s.status), ["pending", "error"]);
  assert.equal(states[1].error.title, "Research capacity reached");
  assert.equal(calls.length, 1);
});
