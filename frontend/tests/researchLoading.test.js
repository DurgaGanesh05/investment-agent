import test from "node:test";
import assert from "node:assert/strict";
import { watchElapsed } from "../src/components/research/waitClock.js";
import { pipeline } from "../src/components/research/pipeline.js";

test("waiting uses monotonic time across delayed callbacks, backgrounding and repeated exits", t => {
  const page = new EventTarget();
  globalThis.document = page;
  t.after(() => { delete globalThis.document; });
  let now = 250;
  t.mock.method(performance, "now", () => now);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (let i = 0; i < 10; i++) {
    const values = [];
    const stop = watchElapsed(now, value => values.push(value));
    now += 14750;
    t.mock.timers.tick(1000);
    assert.deepEqual(values, [0, 14]);
    now += 250;
    t.mock.timers.tick(250);
    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    now += 43000;
    t.mock.timers.tick(43000);
    assert.deepEqual(values, [0, 14, 15]);
    page.hidden = false;
    page.dispatchEvent(new Event("visibilitychange"));
    stop();
    page.dispatchEvent(new Event("visibilitychange"));
    t.mock.timers.tick(2000);
    assert.deepEqual(values, [0, 14, 15, 58]);
  }
});

test("shared methodology contains only explanatory titles and descriptions", () => {
  assert.deepEqual(pipeline.map(([title]) => title), [
    "Identify the company", "Gather the evidence", "Build the analysis",
    "Check the claims", "Deliver the report"
  ]);
  for (const entry of pipeline) {
    assert.equal(entry.length, 2);
    assert(entry.every(value => typeof value === "string" && value.length > 0));
  }
});
