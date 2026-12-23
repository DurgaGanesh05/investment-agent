import test from "node:test";
import assert from "node:assert/strict";

import { env } from "../src/config/env.js";
import { fetchIndianApiEndpoint } from "../src/services/providers/indianApiProvider.js";

const withMockedEnvAndFetch = async (mockFetch, fn, envOverrides = {}) => {
  const originalFetch = globalThis.fetch;
  const originalKey = env.indianApiApiKey;
  const originalBaseUrl = env.indianApiBaseUrl;

  env.indianApiApiKey = envOverrides.indianApiApiKey ?? "test-indianapi-secret-key";
  env.indianApiBaseUrl = envOverrides.indianApiBaseUrl ?? "https://stock.indianapi.in";
  globalThis.fetch = mockFetch;

  try {
    await fn();
  } finally {
    globalThis.fetch = originalFetch;
    env.indianApiApiKey = originalKey;
    env.indianApiBaseUrl = originalBaseUrl;
  }
};

test("1. Successful object response sends X-Api-Key header, trims path, and preserves informational message", async () => {
  let capturedUrl = null;
  let capturedInit = null;

  await withMockedEnvAndFetch(
    async (url, init) => {
      capturedUrl = String(url);
      capturedInit = init;
      return new Response(
        JSON.stringify({
          companyName: "Reliance Industries Limited",
          message: "No error found in latest filing summary"
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    },
    async () => {
      const data = await fetchIndianApiEndpoint("  /stock  ", { name: "Reliance", empty: "" });
      assert.equal(capturedUrl, "https://stock.indianapi.in/stock?name=Reliance");
      assert.equal(capturedInit.method, "GET");
      assert.equal(capturedInit.headers["X-Api-Key"], "test-indianapi-secret-key");
      assert.equal(data.companyName, "Reliance Industries Limited");
    }
  );
});

test("2. Successful array response is returned intact", async () => {
  await withMockedEnvAndFetch(
    async () =>
      new Response(
        JSON.stringify([{ symbol: "HDFCBANK", price: 1700 }]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      ),
    async () => {
      const data = await fetchIndianApiEndpoint("industry_search", { query: "HDFC" });
      assert.equal(Array.isArray(data), true);
      assert.equal(data.length, 1);
      assert.equal(data[0].symbol, "HDFCBANK");
    }
  );
});

test("3. Authentication failures (HTTP 401, 403, and HTTP 200 nested error payload) map to AUTH_ERROR without retries", async () => {
  for (const status of [401, 403]) {
    let calls = 0;
    await withMockedEnvAndFetch(
      async () => {
        calls += 1;
        return new Response(JSON.stringify({ message: "Unauthorized" }), { status });
      },
      async () => {
        await assert.rejects(
          () => fetchIndianApiEndpoint("stock", { name: "TCS" }),
          (err) => err.statusCode === 500 && err.code === "AUTH_ERROR"
        );
        assert.equal(calls, 1);
      }
    );
  }

  await withMockedEnvAndFetch(
    async () =>
      new Response(
        JSON.stringify({ error: { message: "Invalid API key supplied" } }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      ),
    async () => {
      await assert.rejects(
        () => fetchIndianApiEndpoint("stock", { name: "TCS" }),
        (err) => err.statusCode === 500 && err.code === "AUTH_ERROR"
      );
    }
  );
});

test("4. HTTP 402 and HTTP 200 subscription-required payloads map to 402 SUBSCRIPTION_REQUIRED", async () => {
  let calls = 0;
  await withMockedEnvAndFetch(
    async () => {
      calls += 1;
      return new Response(JSON.stringify({ message: "Plan upgrade needed" }), { status: 402 });
    },
    async () => {
      await assert.rejects(
        () => fetchIndianApiEndpoint("stock", { name: "RELIANCE" }),
        (err) => err.statusCode === 402 && err.code === "SUBSCRIPTION_REQUIRED"
      );
      assert.equal(calls, 1);
    }
  );

  await withMockedEnvAndFetch(
    async () =>
      new Response(
        JSON.stringify({ status: "error", message: "Subscription required for this endpoint" }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      ),
    async () => {
      await assert.rejects(
        () => fetchIndianApiEndpoint("stock", { name: "RELIANCE" }),
        (err) => err.statusCode === 402 && err.code === "SUBSCRIPTION_REQUIRED"
      );
    }
  );
});

test("5. HTTP 429 and HTTP 200 rate-limit payloads map to 429 RATE_LIMIT_EXCEEDED", async () => {
  let calls = 0;
  await withMockedEnvAndFetch(
    async () => {
      calls += 1;
      return new Response(JSON.stringify({ message: "Too many requests" }), { status: 429 });
    },
    async () => {
      await assert.rejects(
        () => fetchIndianApiEndpoint("stock", { name: "INFY" }),
        (err) => err.statusCode === 429 && err.code === "RATE_LIMIT_EXCEEDED"
      );
      assert.equal(calls, 1);
    }
  );

  await withMockedEnvAndFetch(
    async () =>
      new Response(
        JSON.stringify({ success: false, detail: "Rate limit exceeded for today" }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      ),
    async () => {
      await assert.rejects(
        () => fetchIndianApiEndpoint("stock", { name: "INFY" }),
        (err) => err.statusCode === 429 && err.code === "RATE_LIMIT_EXCEEDED"
      );
    }
  );
});

test("6. HTTP 5xx retries up to MAX_RETRIES and succeeds or throws 502 FINANCIAL_PROVIDER_UNAVAILABLE", async () => {
  let recoverCalls = 0;
  await withMockedEnvAndFetch(
    async () => {
      recoverCalls += 1;
      if (recoverCalls < 3) {
        return new Response("Server Error", { status: 503 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
    async () => {
      const data = await fetchIndianApiEndpoint("stock", { name: "HDFC" });
      assert.equal(recoverCalls, 3);
      assert.deepEqual(data, { ok: true });
    }
  );

  let failCalls = 0;
  await withMockedEnvAndFetch(
    async () => {
      failCalls += 1;
      return new Response("Bad Gateway", { status: 502 });
    },
    async () => {
      await assert.rejects(
        () => fetchIndianApiEndpoint("stock", { name: "HDFC" }),
        (err) => err.statusCode === 502 && err.code === "FINANCIAL_PROVIDER_UNAVAILABLE"
      );
      assert.equal(failCalls, 3);
    }
  );
});

test("7. Malformed JSON and empty response body throw 502 MALFORMED_PROVIDER_RESPONSE without retries", async () => {
  for (const body of ["{not-valid-json", "   "]) {
    let calls = 0;
    await withMockedEnvAndFetch(
      async () => {
        calls += 1;
        return new Response(body, { status: 200 });
      },
      async () => {
        await assert.rejects(
          () => fetchIndianApiEndpoint("stock", { name: "TCS" }),
          (err) => err.statusCode === 502 && err.code === "MALFORMED_PROVIDER_RESPONSE"
        );
        assert.equal(calls, 1);
      }
    );
  }
});

test("8. Request timeout waiting for response headers throws 504 FINANCIAL_PROVIDER_TIMEOUT", async () => {
  let calls = 0;
  await withMockedEnvAndFetch(
    (_url, init) =>
      new Promise((_resolve, reject) => {
        calls += 1;
        init.signal.addEventListener(
          "abort",
          () => {
            const abortErr = new Error("Aborted");
            abortErr.name = "AbortError";
            reject(abortErr);
          },
          { once: true }
        );
      }),
    async () => {
      await assert.rejects(
        () => fetchIndianApiEndpoint("stock", { name: "TCS" }, { timeoutMs: 15 }),
        (err) => err.statusCode === 504 && err.code === "FINANCIAL_PROVIDER_TIMEOUT"
      );
      assert.equal(calls, 3);
    }
  );
});

test("9. Hanging response body reading (response.text()) is aborted by timeout and throws 504 FINANCIAL_PROVIDER_TIMEOUT", async () => {
  let calls = 0;
  await withMockedEnvAndFetch(
    async () => {
      calls += 1;
      return {
        status: 200,
        ok: true,
        text: () => new Promise(() => {})
      };
    },
    async () => {
      await assert.rejects(
        () => fetchIndianApiEndpoint("stock", { name: "RELIANCE" }, { timeoutMs: 15 }),
        (err) => err.statusCode === 504 && err.code === "FINANCIAL_PROVIDER_TIMEOUT"
      );
      assert.equal(calls, 3);
    }
  );
});

test("10. Network failure throws 502 FINANCIAL_PROVIDER_ERROR and redacts API key and X-Api-Key values", async () => {
  const secret = "super-secret-indianapi-key-999";
  await withMockedEnvAndFetch(
    async () => {
      throw new Error(`Socket failed with key ${secret} and "X-Api-Key": "header-secret-123"`);
    },
    async () => {
      await assert.rejects(
        () => fetchIndianApiEndpoint("stock", { name: "TCS" }),
        (err) => {
          assert.equal(err.statusCode, 502);
          assert.equal(err.code, "FINANCIAL_PROVIDER_ERROR");
          assert.equal(err.message.includes(secret), false);
          assert.equal(err.message.includes("header-secret-123"), false);
          assert.equal(err.message.includes("[REDACTED]"), true);
          return true;
        }
      );
    },
    { indianApiApiKey: secret }
  );
});
