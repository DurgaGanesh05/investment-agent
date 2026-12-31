import test from "node:test";
import assert from "node:assert/strict";
import { getResearchErrorMessage, INVALID_RESEARCH_RESPONSE_MESSAGE } from "../src/utils/researchErrorMessage.js";

test("local capacity message gives a qualified manual retry time", () => {
  const message = getResearchErrorMessage({ response: { status: 429, data: { code: "GROQ_TPM_CAPACITY_EXCEEDED", retryAfterSeconds: 23 } } });
  assert.match(message, /manually in about 23 seconds/);
  assert.match(message, /may still be limited/);
});

test("missing and malformed local retry times safely fall back", () => {
  for (const value of [undefined, null, 0, -1, 1.5, Infinity, "20", 86401]) {
    assert.match(getResearchErrorMessage({ response: { data: { code: "GROQ_TPM_CAPACITY_EXCEEDED", retryAfterSeconds: value } } }), /manually later/);
  }
});

test("upstream and other errors retain existing messages and are not treated as local TPM", () => {
  for (const code of ["RATE_LIMIT_EXCEEDED", "API_RATE_LIMIT_EXCEEDED", "FINANCIAL_PROVIDER_ERROR"]) {
    assert.equal(getResearchErrorMessage({ response: { status: 429, data: { code, message: "Provider busy", retryAfterSeconds: 20 } } }), "Provider busy");
  }
  assert.match(getResearchErrorMessage({ message: INVALID_RESEARCH_RESPONSE_MESSAGE }), /invalid or incomplete/);
  assert.match(getResearchErrorMessage({ code: "ECONNABORTED" }), /Unable to reach/);
});
