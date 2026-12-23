import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { validateProductionConfiguration } from "../src/config/env.js";
import { getCorsOptions } from "../src/config/cors.js";

const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const runConfigImport = (modulePath, overrides) =>
  spawnSync(process.execPath, ["--input-type=module", "-e", `import "${modulePath}";`], {
    cwd: backendDir,
    env: { ...process.env, ...overrides },
    encoding: "utf8"
  });

const outputOf = (result) => `${result.stdout ?? ""}${result.stderr ?? ""}`;

test("Group 4a: validateProductionConfiguration enforces GROQ_API_KEY and INDIANAPI_API_KEY in production without exposing secrets", () => {
  const groqSecret = "groq-production-test-secret";
  const indianApiSecret = "indianapi-production-test-secret";

  const missingGroq = runConfigImport("./src/config/env.js", {
    NODE_ENV: "production",
    GROQ_API_KEY: "",
    INDIANAPI_API_KEY: indianApiSecret
  });
  assert.notEqual(missingGroq.status, 0);
  assert.ok(outputOf(missingGroq).includes("GROQ_API_KEY"));
  assert.equal(outputOf(missingGroq).includes(indianApiSecret), false);

  const missingIndianApi = runConfigImport("./src/config/env.js", {
    NODE_ENV: "production",
    GROQ_API_KEY: groqSecret,
    INDIANAPI_API_KEY: ""
  });
  assert.notEqual(missingIndianApi.status, 0);
  assert.ok(outputOf(missingIndianApi).includes("INDIANAPI_API_KEY"));
  assert.equal(outputOf(missingIndianApi).includes(groqSecret), false);

  const configured = runConfigImport("./src/config/env.js", {
    NODE_ENV: "production",
    GROQ_API_KEY: groqSecret,
    INDIANAPI_API_KEY: indianApiSecret,
    TAVILY_API_KEY: ""
  });
  assert.equal(configured.status, 0);
  assert.equal(outputOf(configured).includes(groqSecret), false);
  assert.equal(outputOf(configured).includes(indianApiSecret), false);

  assert.doesNotThrow(() =>
    validateProductionConfiguration({
      nodeEnv: "development",
      GROQ_API_KEY: "",
      INDIANAPI_API_KEY: ""
    })
  );
});

test("Group 4b: getCorsOptions enforces CORS_ORIGIN in production and preserves development behavior", () => {
  const missingCors = runConfigImport("./src/config/cors.js", {
    NODE_ENV: "production",
    CORS_ORIGIN: ""
  });
  assert.notEqual(missingCors.status, 0);
  assert.ok(outputOf(missingCors).includes("CORS_ORIGIN"));

  const configuredCors = getCorsOptions({
    nodeEnv: "production",
    corsOrigin: "https://app.example, https://admin.example"
  });
  assert.deepEqual(configuredCors.origin, ["https://app.example", "https://admin.example"]);
  assert.equal(configuredCors.origin.includes("https://other.example"), false);

  assert.equal(getCorsOptions({ nodeEnv: "development", corsOrigin: null }).origin, "*");
  assert.deepEqual(getCorsOptions({ nodeEnv: "development", corsOrigin: "" }).origin, []);
});

test("Group 4c: .env.example documents optional TAVILY_API_KEY without fake secrets", () => {
  const example = readFileSync(path.join(backendDir, ".env.example"), "utf8");
  assert.ok(example.includes("TAVILY_API_KEY="));
  assert.ok(example.includes("Optional: leave blank"));
  assert.equal(example.includes("your_tavily_api_key_here"), false);
});
