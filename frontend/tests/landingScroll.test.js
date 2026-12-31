import test from "node:test";
import assert from "node:assert/strict";
import { mountLandingScroll } from "../src/motion/landingScroll.js";

test("landing scroll shares one ticker and releases only its own resources on reset", t => {
  const attributes = new Map();
  const classes = new Set();
  const root = { classList: { add: name => classes.add(name), remove: name => classes.delete(name) } };
  globalThis.document = { documentElement: {
    getAttribute: key => attributes.get(key) ?? null,
    setAttribute: (key, value) => attributes.set(key, value),
    removeAttribute: key => attributes.delete(key)
  } };
  let resize;
  globalThis.ResizeObserver = class {
    constructor(callback) { resize = callback; }
    observe(target) { assert.equal(target, root); }
    disconnect() { resize = null; }
  };
  t.after(() => { delete globalThis.document; delete globalThis.ResizeObserver; });
  const unrelated = () => {};
  const callbacks = new Set([unrelated]);
  const ticker = { add: fn => callbacks.add(fn), remove: fn => callbacks.delete(fn) };
  const events = [];
  const triggers = { update: () => events.push("update"), refresh: () => events.push("refresh") };
  class Scroll {
    constructor(options) {
      assert.equal(options.autoStart, false);
      this.options = options;
      attributes.set("data-scroll-orientation", "vertical");
    }
    start() { this.options.initCustomTicker(this.options.scrollCallback); }
    resize() { events.push("resize"); }
    destroy() { this.options.destroyCustomTicker(this.options.scrollCallback); }
  }
  const scrollRef = { current: null };
  for (let i = 0; i < 2; i++) {
    const dispose = mountLandingScroll(root, ticker, triggers, scrollRef, Scroll);
    assert(scrollRef.current instanceof Scroll);
    assert.equal(callbacks.size, 2);
    assert(classes.has("smooth-landing"));
    callbacks.forEach(fn => fn());
    resize();
    assert.deepEqual(events.splice(0), ["update", "resize", "refresh"]);
    dispose();
    assert.equal(scrollRef.current, null);
    assert.deepEqual([...callbacks], [unrelated]);
    assert.equal(resize, null);
    assert.equal(classes.size, 0);
    assert.equal(attributes.size, 0);
  }
});
