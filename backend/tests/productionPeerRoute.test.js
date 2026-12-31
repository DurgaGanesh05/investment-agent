import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";

// This test file runs in its own process. Set configuration before importing the app.
test("production omits peer comparison before IP and global admission or provider access", async t => {
  Object.assign(process.env, {
    NODE_ENV: "production",
    CORS_ORIGIN: "https://offline.invalid",
    GROQ_API_KEY: "offline-test",
    INDIANAPI_API_KEY: "offline-test",
    GLOBAL_FINANCIAL_UNITS_PER_DAY: "4"
  });
  const loopback = globalThis.fetch;
  const provider = t.mock.method(globalThis, "fetch", async () => Response.json([]));
  const { default: app } = await import("../src/app.js");
  const { cloudflareCorrectionConfig } = await import("../src/config/env.js");
  const { financialRateLimiter } = await import("../src/middleware/rateLimiter.js");
  assert.equal(cloudflareCorrectionConfig(), null);

  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, "listening");
  const request = async (path, body) => {
    const response = await loopback(`http://127.0.0.1:${server.address().port}${path}`, {
      method: body ? "POST" : "GET",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error"
    });
    await response.text();
    return response.status;
  };

  const comparison = { company: "RELIANCE.NS", peers: ["INFY.NS"] };
  const statuses = [await request("/peer-comparison", comparison), await request("/peer-comparison/", {})];
  assert.deepEqual(statuses, [404, 404]);
  assert.equal(provider.mock.callCount(), 0);
  assert.equal(financialRateLimiter.getBucketCount(), 0);
  assert.equal(await request("/research", {}), 400);

  // Four real retrieval admissions must still fit. The fifth must hit the shared limit.
  for (let i = 0; i < 4; i++) {
    assert.notEqual(await request("/financial-data/RELIANCE.NS"), 429);
  }
  assert.ok(provider.mock.callCount() > 0);
  assert.equal(await request("/financial-data/RELIANCE.NS"), 429);
  assert.equal(await request("/peer-comparison", comparison), 404);
});
